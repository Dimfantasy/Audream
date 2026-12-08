//! Audream desktop shell.
//!
//! Deliberately thin. The Node server already serves the built frontend,
//! the HTTP API and the MCP server on one port, so this process starts that
//! server, waits for it, and points a webview at it. Everything the user sees
//! after the splash is the same app that runs in a browser — which means the
//! desktop build cannot drift from the web build, and there is no second copy
//! of the UI to keep in sync.
//!
//! It also does the two things a browser tab cannot: it carries its own Node
//! and server (see `scripts/desktop-stage.mjs`), and it stops what it started
//! when the window closes (a Windows job object, so even a crash is covered).

mod backend;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{Emitter, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

/// How long to wait for the backend before giving up and showing an error.
/// Generous on purpose: a first launch after a model install can be slow.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(180);

/// The launch window: big enough for the mark, the bar and one line of text,
/// and nothing more — it is transparent, so any extra space would be an
/// invisible patch that still swallows clicks.
const SPLASH_SIZE: (f64, f64) = (360.0, 250.0);

struct AppState {
    backend: Mutex<Option<backend::Backend>>,
}

/// Whether the page has taken over the close button yet.
///
/// The window has no native frame, so closing it is the page's button too. The
/// shell asks the page "quit or minimize?" and only prevents the close once the
/// page has said it is listening — otherwise a window whose UI failed to load
/// (the black-screen case) would be impossible to close at all.
struct CloseGuard(AtomicBool);

/// The page is listening for `close-requested`; the guard may now hold closes.
#[tauri::command]
fn close_guard_ready(state: tauri::State<'_, CloseGuard>) {
    backend::log_line("close guard: the page is listening for close-requested");
    state.0.store(true, Ordering::SeqCst);
}

/// What the close dialog chose: hide the window (the app keeps running) or
/// stop the whole thing, backend included.
#[tauri::command]
fn window_action(window: tauri::WebviewWindow, action: String) -> Result<(), String> {
    backend::log_line(&format!("window action: {action}"));
    match action.as_str() {
        "minimize" => window.minimize().map_err(|e| {
            backend::log_line(&format!("minimize failed: {e}"));
            e.to_string()
        }),
        "quit" => {
            window.app_handle().exit(0);
            Ok(())
        }
        other => Err(format!("unknown window action: {other}")),
    }
}

/// Only one Audream per desktop session.
///
/// Two shells mean two servers, two ports and — worse — two processes fighting
/// over the same SQLite database and the same GPU. A named mutex is the
/// Windows-shaped answer: the first process creates it, the second sees
/// `ERROR_ALREADY_EXISTS`. The handle is deliberately leaked: it has to live
/// as long as the process for the name to stay taken.
#[cfg(windows)]
fn already_running() -> bool {
    use windows::core::w;
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;

    // SAFETY: the name is a static wide string, and the returned handle is
    // leaked on purpose (see above) rather than used after free.
    let handle = unsafe { CreateMutexW(None, true, w!("Audream.Desktop.SingleInstance")) };
    let taken = match handle {
        Ok(handle) => {
            // HANDLE is a plain pointer wrapper with no Drop, so letting it go
            // out of scope keeps the name taken until the process exits.
            let _ = handle;
            unsafe { GetLastError() == ERROR_ALREADY_EXISTS }
        }
        Err(_) => false,
    };
    if taken {
        use windows::core::w;
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION, MB_OK};
        // SAFETY: plain message box, no borrowed memory outlives the call.
        unsafe {
            MessageBoxW(
                None,
                w!("Audream 已经在运行。请用任务栏里的那个窗口。"),
                w!("Audream"),
                MB_OK | MB_ICONINFORMATION,
            );
        }
    }
    taken
}

#[cfg(not(windows))]
fn already_running() -> bool {
    false
}

/// Is the backend answering on its port right now?
///
/// Exposed to the frontend so the desktop app's Activity page can show real
/// status instead of assuming "started once" still means "healthy now" — the
/// server process can die independently of this shell (OOM, a bad model
/// load, `kill` from a terminal) without us finding out any other way.
#[tauri::command]
fn backend_health() -> bool {
    backend::is_healthy(backend::port())
}

/// (Re)start the backend, replacing anything we already own.
/// Used for both "it crashed, bring it back" and "it's stuck, restart it" —
/// both look the same from here: stop whatever we own, then start fresh.
/// Adopted servers (`owned` empty) are left alone rather than killed, same as
/// at launch — we didn't start it, so we don't get to stop it either; the
/// user should restart it themselves in that case.
#[tauri::command]
fn restart_backend(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    {
        let mut guard = state.backend.lock().unwrap();
        if let Some(mut b) = guard.take() {
            b.shutdown();
        }
    }

    let home = find_server_home(&app).ok_or_else(|| {
        "找不到 Audream 的服务端。请重新安装，或把 AUDREAM_PROJECT_ROOT 指向一个源码目录。"
            .to_string()
    })?;
    let port = backend::port();
    let started = backend::start(&home, port)?;
    *state.backend.lock().unwrap() = Some(started);

    if !backend::wait_until_healthy(port, STARTUP_TIMEOUT) {
        return Err("服务端没有在超时时间内就绪。".to_string());
    }
    Ok(())
}

/// Find the server to run: an explicit checkout, the copy installed with the
/// app, or the checkout this executable was built in — in that order.
///
/// An installer carries the built server, its dependencies and a Node of its
/// own under `$RESOURCE/app` (staged by `scripts/desktop-stage.mjs`), laid out
/// like the repo so the server finds its UI and data the same way in both.
/// A checkout has none of that bundled, which is why `bundled` is reported:
/// it decides which Node runs the server. Failing loudly with a findable
/// reason beats silently launching nothing.
fn find_server_home(app: &tauri::AppHandle) -> Option<backend::ServerHome> {
    fn has_backend(dir: &std::path::Path) -> bool {
        dir.join("server").join("package.json").is_file()
    }

    for key in ["AUDREAM_PROJECT_ROOT", "SOUNDBOX_PROJECT_ROOT"] {
        if let Ok(explicit) = std::env::var(key) {
            let p = PathBuf::from(explicit);
            if has_backend(&p) {
                return Some(backend::ServerHome { root: p, bundled: false });
            }
        }
    }

    if let Ok(resources) = app.path().resource_dir() {
        let installed = resources.join("app");
        if installed.join("server").join("dist").join("cli.js").is_file() {
            return Some(backend::ServerHome { root: installed, bundled: true });
        }
    }

    find_checkout().map(|root| backend::ServerHome { root, bundled: false })
}

/// The checkout this executable lives in, found by walking up from it (and
/// then from the working directory) to the server package — the
/// `npm run desktop` case.
fn find_checkout() -> Option<PathBuf> {
    fn has_backend(dir: &std::path::Path) -> bool {
        dir.join("server").join("package.json").is_file()
    }

    let mut starts: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        starts.push(exe);
    }
    if let Ok(cwd) = std::env::current_dir() {
        starts.push(cwd);
    }

    for start in starts {
        let mut dir = start.as_path();
        // Walk up a bounded number of levels rather than to the filesystem
        // root, so a stray `server/package.json` far above us can't be
        // mistaken for the project.
        for _ in 0..6 {
            if has_backend(dir) {
                return Some(dir.to_path_buf());
            }
            match dir.parent() {
                Some(parent) => dir = parent,
                None => break,
            }
        }
    }
    None
}

/// Opens the studio's pop-out panels as real windows.
///
/// The studio pops a panel out with `window.open("")` and renders into the
/// blank page it gets back (see `app/src/lib/popout.ts`), so the new window
/// has to stay attached to the page that opened it: same process, same
/// origin, a live `window.opener`. A webview does not do that on its own —
/// left alone, wry refuses `window.open` on macOS and Linux — so each request
/// for a blank window becomes a native window built from the opener's own
/// webview configuration, which is what keeps the two related.
///
/// Anything else (a link with `target="_blank"`) keeps the default
/// behaviour; this exists for the panels, not as a general browser.
/// Must match `POPOUT_CLOSE_TITLE` in app/src/lib/popout.ts.
const POPOUT_CLOSE_TITLE: &str = "audream:close-popout";

/// Does this URL point at the server this shell runs (or adopted)?
///
/// Only that one is "inside the app": everything else a page opens in a new
/// window is somebody's website, and belongs to the browser.
fn is_our_server(url: &Url) -> bool {
    if url.scheme() != "http" && url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let local = host == "127.0.0.1" || host == "localhost" || host == "::1";
    local && url.port_or_known_default() == Some(backend::port())
}

fn popout_handler(
    app: tauri::AppHandle,
) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<tauri::Wry> + Send + 'static {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    move |url, features| {
        if url.as_str() != "about:blank" {
            // A link with `target="_blank"` — the About page's author and
            // repository links, a model's sources, the update feed. Left to
            // the webview these requested a second webview with no label and
            // no capability, which is a window that never showed: clicking
            // them did nothing at all. They belong to the system browser, not
            // to this app.
            //
            // A URL pointing back at our own server is the studio's business
            // and keeps the default behaviour, so an in-app page can still be
            // opened the way the webview wants to.
            if is_our_server(&url) {
                return NewWindowResponse::Allow;
            }
            match app.opener().open_url(url.as_str(), None::<&str>) {
                Ok(()) => backend::log_line(&format!("opened {url} in the browser")),
                Err(e) => backend::log_line(&format!("could not open {url} in the browser: {e}")),
            }
            return NewWindowResponse::Deny;
        }
        let label = format!("panel-{}", NEXT.fetch_add(1, Ordering::Relaxed));
        let built = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
            .window_features(features)
            // Same reason as the main window: the page owns its drops.
            .disable_drag_drop_handler()
            .title("Audream")
            // The page names itself after the panel ("Timeline · My story"),
            // and the taskbar is where you find which window is which.
            .on_document_title_changed(|window, title| {
                // The studio's way of saying "this panel went back". A script's
                // `window.close()` on a window built here only tears down the
                // webview inside it and leaves an empty native frame, so the
                // page sets this title instead and the window is closed from
                // here, frame and all. See `closePopoutWindow` in
                // app/src/lib/popout.ts.
                if title == POPOUT_CLOSE_TITLE {
                    let _ = window.close();
                    return;
                }
                let _ = window.set_title(&title);
            })
            .build();
        match built {
            Ok(window) => NewWindowResponse::Create { window },
            Err(e) => {
                backend::log_line(&format!("could not open a panel window: {e}"));
                NewWindowResponse::Deny
            }
        }
    }
}

/// The window the app itself runs in, built once the backend answers.
///
/// Kept apart from the launch window on purpose: this one is the real thing —
/// opaque, 1200×820, resizable, with the page served over HTTP — while the
/// splash is small and transparent. It is created hidden and shown from its
/// first finished page load, because a window that appears before the page has
/// a frame to paint flashes the webview's default background. The splash is
/// closed in the same breath, so the hand-over is a single frame.
fn open_app_window(app: &tauri::AppHandle, url: tauri::Url) -> tauri::Result<()> {
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Audream")
        .inner_size(1200.0, 820.0)
        // The page lays out for a phone below 840 CSS px on purpose (bottom tab
        // bar, one create entry, the inline composer), and that layout is not
        // the one this desktop window is meant to show: the rail drops two of
        // the three workbenches and the page composer sits over the list. The
        // floor keeps the window in the desktop layout instead — 900 rather
        // than 840 so a 1366-wide screen at 150% scaling still fits it.
        .min_inner_size(900.0, 560.0)
        .resizable(true)
        .visible(false)
        // HTML5 drag and drop does not work on Windows otherwise: wry puts
        // its own OLE drop target on the window (and switches WebView2's
        // external drop off) to raise `tauri://drag-*` events, so a drag
        // that starts inside the page never reaches the page's own drop
        // targets. The studio drags a sound from the library pane onto a
        // lane, and the import dialog and the timeline drop files from
        // Explorer — all of it is the page's, so the page has to own it.
        // The app does not listen for `tauri://drag-*` anywhere.
        .disable_drag_drop_handler()
        .on_new_window(popout_handler(app.clone()))
        .on_page_load(|window, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            let _ = window.show();
            let _ = window.set_focus();
            if let Some(splash) = window.app_handle().get_webview_window("splash") {
                let _ = splash.close();
            }
        });

    // The app draws its own title bar (app/src/components/window-title-bar.tsx),
    // so the window has no native one. On Windows and Linux that means
    // no frame at all: `shadow` (on by default) keeps the drop shadow,
    // and on Windows 11 the rounded corners and a 1px border, and the
    // edges still resize. The bar brings its own minimize, maximize and
    // close. On macOS the frame stays and its title bar becomes a
    // transparent overlay, so the real traffic lights sit over the
    // app's bar and the app leaves room for them.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    builder.build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before anything else: a second copy has no reason to start a second
    // server against the same library.
    if already_running() {
        return;
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            backend: Mutex::new(None),
        })
        .manage(CloseGuard(AtomicBool::new(false)))
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Closing the launch window means "stop": there is no app window
                // yet, and a server nobody can see is nothing to leave behind.
                // Once the app window exists this same close is the hand-over,
                // so it must not take the process down.
                if window.label() == "splash" {
                    if window.app_handle().get_webview_window("main").is_none() {
                        api.prevent_close();
                        window.app_handle().exit(0);
                    }
                    return;
                }
                // Only the app window; a studio panel is a tool window and closes
                // the way it always did.
                if window.label() != "main" {
                    return;
                }
                let ready = window.state::<CloseGuard>().0.load(Ordering::SeqCst);
                backend::log_line(&format!("close requested (guard ready: {ready})"));
                if ready {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            backend_health,
            restart_backend,
            close_guard_ready,
            window_action
        ])
        .setup(|app| {
            // The launch window is the only thing on screen until the backend
            // answers, and it is a small transparent one: the mark and one line
            // of text, no frame and no panel behind them. The app window is
            // built later, by `open_app_window`.
            let splash = WebviewWindowBuilder::new(
                app,
                "splash",
                WebviewUrl::App("index.html".into()),
            )
            .title("Audream")
            .inner_size(SPLASH_SIZE.0, SPLASH_SIZE.1)
            .resizable(false)
            .decorations(false)
            // No frame and no shadow: a drop shadow would draw a rectangle
            // around what is meant to be an icon floating on the desktop.
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .build()?;
            let _ = splash.center();

            let handle = app.handle().clone();
            // Startup blocks on network and process spawning, so it cannot run
            // on the main thread — the splash would never paint.
            std::thread::spawn(move || {
                let notify = |stage: &str, message: &str| {
                    if stage == "error" {
                        backend::log_line(&format!("error: {message}"));
                    }
                    let _ = handle.emit("backend-status", serde_json::json!({
                        "stage": stage,
                        "message": message,
                    }));
                };

                let Some(home) = find_server_home(&handle) else {
                    notify(
                        "error",
                        "找不到 Audream 的服务端。请重新安装，或把 AUDREAM_PROJECT_ROOT 指向一个源码目录。",
                    );
                    return;
                };

                notify("starting", "正在启动服务端…");
                let port = backend::port();
                match backend::start(&home, port) {
                    Ok(handle_backend) => {
                        let state = handle.state::<AppState>();
                        *state.backend.lock().unwrap() = Some(handle_backend);
                    }
                    Err(e) => {
                        notify("error", &e);
                        return;
                    }
                }

                notify("waiting", "正在载入模型…");
                if !backend::wait_until_healthy(port, STARTUP_TIMEOUT) {
                    notify(
                        "error",
                        "Audream 没有在超时时间内启动。请查看数据目录里的日志（docs/INSTALL.md 说明了位置）。",
                    );
                    return;
                }

                notify("ready", "就绪");
                let url = match tauri::Url::parse(&backend::base_url(port)) {
                    Ok(url) => url,
                    Err(e) => {
                        notify("error", &format!("服务端地址不对：{e}"));
                        return;
                    }
                };
                // A window has to be created on the event loop's thread, so this
                // hands it over and any failure comes back as an event rather
                // than as an Err.
                let app = handle.clone();
                let queued = handle.run_on_main_thread(move || {
                    if let Err(e) = open_app_window(&app, url) {
                        backend::log_line(&format!("could not open the app window: {e}"));
                        let _ = app.emit("backend-status", serde_json::json!({
                            "stage": "error",
                            "message": format!("打不开界面：{e}"),
                        }));
                    }
                });
                if let Err(e) = queued {
                    notify("error", &format!("打不开界面：{e}"));
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start Audream");

    app.run(|handle, event| {
        // Stop the server we started. Without this the server process outlives
        // the window and keeps both the port and the GPU held, so the next
        // launch adopts a server the user thinks they closed.
        if let RunEvent::Exit = event {
            let state = handle.state::<AppState>();
            // Take the value out and drop the guard before using it: holding
            // the lock across shutdown() would keep a borrow of `state` alive
            // past the end of this block.
            let taken = state.backend.lock().unwrap().take();
            if let Some(mut b) = taken {
                b.shutdown();
            }
        }
    });
}
