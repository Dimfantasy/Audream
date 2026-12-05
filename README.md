<div align="center">

# Audream

**A local audio workstation: text into audiobooks, speech, music and sound effects — all generated on your own machine. No account, no credits, no upload.**

Built by a coding agent rather than by hand, on top of [Mirli](https://github.com/HamSanders/soundbox) (MIT).

[Download](https://github.com/Dimfantasy/Audream/releases/latest) · [Customise](#customising-an-install) · [Repository](#what-is-in-this-repository) · [For agents](#for-agents) · [Upstream and licence](#upstream-and-licence) · [中文说明](#中文说明)

<img src="docs/images/studio.webp" alt="The story builder: five script lines, three of them already voiced onto tracks, above a timeline holding a video track and four audio tracks, with a video preview beside it and the library on the right" width="880">

</div>

## What it is

A desktop app that runs the whole thing locally: a Tauri shell, a local Node server, a web interface, and the model engines behind it. Sound effects, music and songs, text-to-speech, voice cloning, stem separation and voice conversion all run on your GPU or CPU; weights are downloaded once and then work offline. Takes land in a library, can be arranged on a multi-track timeline with effects and exported, and agents can drive the whole thing over MCP.

Nothing leaves the machine: the library, the settings and the models live in the install directory, there is no account, and there is no telemetry.

This is a fork of Mirli (formerly Soundbox). What the fork adds: a Chinese interface, three in-app guides to customising an install, and a self-updater that goes through mainland-friendly GitHub mirrors and keeps the version it replaced.

<img src="docs/images/speech.webp" alt="The speech page: a prompt box, the voice picker and delivery and emotion controls on the left, the library of takes on the right" width="880">

*The interface is Chinese out of the box — the language is one setting, and English is there too.*

## Install

| Platform | Installer |
|---|---|
| **Windows 10 / 11 (x64)** |

- Double-click and pick a folder (this build lives in `D:\Audream`).
- The installer is **not code-signed**, so Windows asks first: More info → Run anyway.
- Model weights download on first use, a few GB, with the size and the licence shown before each one.

**Where GitHub is slow, put a mirror in front of the link.** It turns the release asset into an ordinary file download:

```
https://ghfast.top/https://github.com/Dimfantasy/Audream/releases/download/v0.6.6/Audream_0.6.6_x64-setup.exe
```

`ghfast.top` and `gh-proxy.com` both work; try whichever is faster. The in-app updater already goes through them.

## What an install looks like

```
<install dir>\
  Audream.exe        the window; start here
  node.exe           the bundled Node runtime
  uninstall.exe
  app\               the program — replaced wholesale on every upgrade
    server\          the local server (dist is what runs, src is the same code)
    web\             the interface (built assets + the i18n catalogues)
    docs\            the three customisation guides
  data\              your data — never touched by an upgrade
    audream.db       library, projects, sessions
    sounds\          the audio files
    models\          weights, plus custom.json for your own model list
    versions\        backups made before an upgrade
```

- The server listens on `127.0.0.1:17495` only. `AUDREAM_DESKTOP_PORT` / `AUDREAM_PORT` move it.
- The log is `data\audream-17495.log`.
- Backing up `data\` backs up every take.

## Updating and rolling back

**Settings → Updates** already names `Dimfantasy/Audream`; press **Check now**.

- A newer version is offered as a choice, not a popup: **let an agent migrate** (copies a prompt with the compare diff and the backup folder), **Update**, or **Cancel**.
- Downloads resume, and are checked against the sha256 and size the manifest carries.
- Before installing, the current `app\` and `Audream.exe` are copied into `data\versions\` (two kept); **Restore** puts one back.
- **A rollback restores the program only.** `data\` is never touched — but a newer build may have migrated the database, and the older one cannot read it back. Copy `data\` before rolling back if that matters.

## Customising an install

`app\docs\` carries three guides, shipped with the installer:

| Document | What it covers |
|---|---|
| `CUSTOMIZE-1-STRUCTURE.md` | what the program is made of, and what happens during one generation |
| `CUSTOMIZE-2-MODS.md` | what can be changed and how the change takes effect — interface text, model list, server behaviour |
| `CUSTOMIZE-3-UPGRADE.md` | what an upgrade overwrites, and how to carry a change onto the new version |

**Can be changed:** interface text (`app\server\web\i18n\zh-CN.json`), your own model list (`data\models\custom.json`), server behaviour (`app\server\src` and the matching `.ts`/`.js` in `dist`).

**Hard to change:** the interface components themselves — those are build output. Layout and styling mean rebuilding from source.

An upgrade replaces `app\`, so a change either gets written down or gets carried across by the agent-migration prompt.

## For agents

While the app is running there is an MCP server on the same port:

```bash
claude mcp add --transport http audream http://127.0.0.1:17495/mcp
```

Then ask for "a door slam and a coin pickup for this game", "voice these three lines as two characters", "a 20-second loading-screen loop". The HTTP API is on the same port; local calls need the `X-Audream: 1` header:

```bash
curl -H "X-Audream: 1" http://127.0.0.1:17495/api/sounds
```

## Hardware

| Hardware | What to expect |
|---|---|
| NVIDIA GPU | CUDA. A few GB of VRAM covers the default models; the bigger music models want around 10 GB |
| AMD or Intel GPU | CPU by default; try `AUDREAM_AUDIOCPP_BACKEND=vulkan` |
| No dedicated GPU | Works, slowly: seconds on a GPU become minutes on a CPU |

## Models and licences

The catalogue covers dozens of models across sound effects, music, speech, separator and voice conversion. The four that ship enabled:

| Model | What it makes | Licence | Commercial use |
|---|---|---|---|
| Stable Audio 3.0 SFX | effects, foley, ambience | Stability AI Community | ⚠️ under $1M revenue |
| Stable Audio 3.0 Small Music | instrumentals, loops | Stability AI Community | ⚠️ under $1M revenue |
| ACE-Step 1.5 Turbo | songs with lyrics; extend, cover, repaint | MIT | ✅ yes |
| MiniMax Music 3 | songs with lyrics, about 10 GB of VRAM | MiniMax-Music3 Community | ⚠️ conditional |

Any model whose licence could not be established is treated as non-commercial. This is a summary, not legal advice: read the licence before shipping what a model made.

## What is in this repository

| Path | What it is |
|---|---|
| `app/` | the interface: React, Vite, Tailwind v4 |
| `server/` | the local server, Fastify on Node 22: the HTTP API, the MCP server, the job queue, and every model runner in `src/models/` |
| `src-tauri/` | the desktop shell, a Tauri 2 window around the two above, and the installer it builds |
| `api/` | one Vercel function behind the upstream update endpoint; the fork's own updater reads `latest.json` from GitHub instead |
| `desktop-docs/` | the guides shipped inside the installer, and the list of what the fork changed |
| `docs/` | the documentation pages: architecture, the API, the MCP tools, releasing |
| `scripts/` | build, packaging, release and diagnostics, run by hand or by CI |
| `live/` | the real-time voice worker behind the Calls page: voice detection, speech to text, an LLM, streaming speech |
| `integrations/discord/` | a bot that joins a Discord voice channel as one of your characters |
| `.github/` | issue forms, the CI workflows, and the guard that closes spam issues |
| `Dockerfile*`, `docker-compose*.yml` | the upstream container path, kept from Mirli; the Windows installer does not use it |
| `AGENTS.md` | what a coding agent needs to work here: layout, commands, rules |
| `CHANGELOG.md` | one section per release, newest first |

Anything not listed is a file whose name says what it is (`LICENSE`, `SECURITY.md`, `package.json`).

## Build from source

Node 22.12 or newer. No Python, no CUDA toolkit.

```bash
npm install
npm run dev          # server on 17494, interface on 5174
```

The Windows installer:

```bash
npm run build        # interface and server into server/dist
npm run desktop:build
```

The bundle lands in `src-tauri\target\release\bundle\nsis\`.

`scripts/publish-release.mjs` publishes a release: it hashes the installer, writes the `latest.json` the updater reads, uploads both as a draft and only then publishes.

## Upstream and licence

All of this code comes from [Mirli / Soundbox](https://github.com/HamSanders/soundbox); thanks to its author for open-sourcing it. Upstream is MIT and so is this fork — see [LICENSE](LICENSE).

Model weights are not part of this project; each carries its own licence.

## 中文说明

这是一个本地运行的声音工作站：把文字变成有声书、语音、音乐与音效，全部在本机生成，不订阅、不上传、断网可用。安装包与更新都在 [Releases](https://github.com/Dimfantasy/Audream/releases/latest)，界面默认中文，装完后 `app\docs\` 里三篇文档讲怎么自己改。代码、更新源和文档一律用英文维护，只有程序本身的中文语言包和安装包内附的中文说明是中文。
