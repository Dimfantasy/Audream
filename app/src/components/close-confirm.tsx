/**
 * What the window's close button does: quit, or just get out of the way.
 *
 * Audream keeps a server and (usually) a model resident, so "close" is not
 * self-evidently "stop everything" — the two answers are both reasonable and
 * only the person at the keyboard knows which one they meant. The choice can be
 * remembered; `设置 → 常规 → 关闭窗口时` edits the same preference.
 *
 * The shell owns the actual close (`CloseGuard` in src-tauri/src/lib.rs): it
 * prevents the close and emits `close-requested`, and this dialog answers with
 * `window_action`. Until this component has announced itself, the shell lets a
 * close through — a window whose UI never loaded has to stay closable.
 */

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  announceCloseGuard,
  isDesktop,
  onCloseRequested,
  windowAction,
} from "@/lib/desktop";

export type CloseChoice = "ask" | "minimize" | "quit";

const PREF_KEY = "audream.close";

/** The saved answer, or "ask" for the dialog. */
export function closeChoice(): CloseChoice {
  try {
    const raw = window.localStorage.getItem(PREF_KEY);
    return raw === "minimize" || raw === "quit" ? raw : "ask";
  } catch {
    return "ask";
  }
}

export function setCloseChoice(choice: CloseChoice): void {
  try {
    if (choice === "ask") window.localStorage.removeItem(PREF_KEY);
    else window.localStorage.setItem(PREF_KEY, choice);
  } catch {
    /* private window: the dialog simply asks again next time */
  }
}

export function CloseConfirm() {
  const [open, setOpen] = useState(false);
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    if (!isDesktop()) return;
    let alive = true;
    let unlisten: (() => void) | undefined;
    void (async () => {
      unlisten = await onCloseRequested(() => {
        const saved = closeChoice();
        if (saved !== "ask") {
          void windowAction(saved);
          return;
        }
        setRemember(false);
        setOpen(true);
      });
      if (!alive) {
        unlisten?.();
        return;
      }
      await announceCloseGuard().catch(() => {});
    })();
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  if (!isDesktop()) return null;

  const choose = (action: "minimize" | "quit") => {
    if (remember) setCloseChoice(action);
    setOpen(false);
    void windowAction(action);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && setOpen(false)}>
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>要退出 Audream 吗？</DialogTitle>
          <DialogDescription>
            最小化会把窗口收到任务栏，服务端继续跑，正在生成的不会中断；直接退出会连服务端一起关掉。
          </DialogDescription>
        </DialogHeader>
        <label className="text-muted-foreground flex cursor-pointer items-center gap-2 text-sm">
          <Switch checked={remember} onCheckedChange={setRemember} />
          记住我的选择（可在 设置 → 常规 → 关闭窗口时 改回来）
        </label>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            取消
          </Button>
          <Button variant="outline" onClick={() => choose("minimize")}>
            最小化
          </Button>
          <Button onClick={() => choose("quit")}>退出</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
