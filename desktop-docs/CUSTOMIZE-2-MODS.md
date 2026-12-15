# 02 · 自己改造这份软件

## 先分清三种改法

| 想做的事 | 改哪里 | 难度 | 升级后 |
|---|---|---|---|
| 改文字、加语言、换术语 | `app\server\web\i18n\*.json` | 低 | 被覆盖 |
| 加自己的模型 / 预设 | `data\models\custom.json` | 低 | **不受影响**（在 data 里） |
| 改行为、加接口、改默认值 | `app\server\dist\*.js`（编译后的 JavaScript + sourcemap） | 中 | 被覆盖 |
| 改界面布局、加按钮 | 需要界面源码（不在安装包里） | 高 | — |

一句话：**能放进 `data\` 的改造最安全**，放进 `app\` 的每次升级都会被替换（03 讲怎么搬）。

## 1. 改界面文案

`app\server\web\i18n\zh-CN.json` 是一个大 JSON，键是英文原文，值是中文。

```json
{
  "Play": "播放",
  "Audio processing": "音频处理"
}
```

改完不用重启，**按 F5 刷新窗口**（或关掉重开）就生效。`en-US.json` 是英文那本，两份的键必须一样，否则启动时语言层会报结构不一致。

提示：这个文件有 4000 多条，别整体重排；用编辑器按值搜索最快。

## 2. 加自己的模型

模型清单在 `data\models\custom.json`，结构是 `{ "models": [ … ] }`。加一条再重启应用，模型页就会多出来。

最少要有的字段（照抄现有条目改最稳）：

```json
{
  "id": "my-model-v1",
  "name": "My Model",
  "vendor": "me",
  "family": "stable_audio",
  "category": "sfx",
  "hf_repo": "someone/some-gguf-repo",
  "weights_glob": "some-model-q8_0.gguf",
  "license": { "name": "Apache-2.0", "commercial": "yes", "url": "…", "note": "" },
  "max_duration_s": 120,
  "sample_rate": 44100,
  "channels": 2
}
```

- `family` 决定用哪个引擎去跑（`stable_audio`、`ace_step`、`yue2`、`index_tts` 等）。
- 只有 GGUF 单文件的模型最简单；一组文件的（比如 MiniMax Music 3）用 `weights_layout: "directory"` + `weights_required`，细节在 `docs/AUDIOCPP.md` 的 "Adding a model"。
- 权重会下到 `data\models\<family>\…`，**放在 data 里，升级不会丢**。

## 3. 改端口 / 数据位置

用环境变量，不改代码：

| 变量 | 作用 |
|---|---|
| `AUDREAM_PORT` | 服务端口，默认 17495（桌面壳） |
| `AUDREAM_DESKTOP_PORT` | 壳去连的端口 |
| `AUDREAM_DATA_DIR` | 数据目录，默认 `<安装目录>\data` |

## 4. 改服务的行为

安装包里的服务端只有编译后的 JavaScript（`app\server\dist\*.js`）与 sourcemap，**没有 TypeScript 源码、`tsconfig.json` 或编译器**。

**做法 A：直接改编译产物（适合小改）**

`app\server\dist\` 里的 `.js` 就是实际运行的代码，可读；同名 `.js.map` 还能对回源码。改完重启应用即生效。

适合：改一个默认值、加一行日志、把某个上限调大。动手前先备份整个 `app\server\dist`。

**做法 B：从源码构建（适合持续改、改逻辑）**

源码与构建脚本在 GitHub 仓库 `Dimfantasy/Audream`（按仓库 README 的 Build from source，用 Node 22 构建）。构建后把 `repo\server\dist` 覆盖到安装目录的 `app\server\dist`（若改了界面，再把对应的 `web` 构建产物覆盖进去），然后重启应用。安装目录里不能直接编译；升级仍会替换 `app\`，源码级修改同样要按 `CUSTOMIZE-3-UPGRADE.md` 迁移。

## 5. 给智能体加技能

`app\server\skills\` 下每个文件夹是一个技能，里面至少一个 `SKILL.md`（写什么时候用、怎么做），可以带 `references\`。照着 `soundbox-sfx` 复制一份改名，重启后智能体就能看到。

## 6. 界面结构改不了

安装包里只有界面的**打包产物**（`web\assets\*.js`），没有组件源码，所以「加一个按钮」「挪一个面板」这类改造做不了——那是重新构建界面的事，需要项目源码，不是安装包能提供的。

能做的界面类改造：文案（上面第 1 条）、颜色主题（设置 → 外观里的配色）、窗口大小与侧栏宽度（设置里）。

## 7. 每次改完怎么验证

1. 重启应用，窗口能打开 → 壳和服务都活着。
2. 命令行查健康：

   ```powershell
   curl -H "X-Audream: 1" http://127.0.0.1:17495/api/health
   ```

   返回 `{"ok":true,…}` 就是好的。
3. 看日志 `<安装目录>\data\audream-17495.log`，服务启动失败的原因基本都在这儿。
4. 改文案的，按 F5 看有没有变成新的；改行为的，走一遍你改到的那条路径。

下一页讲升级：**哪些改造会被覆盖、怎么搬到新版本、怎么回退**。
