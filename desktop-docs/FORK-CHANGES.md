# 这份安装是谁做的、和上游差在哪

## 一句话

Audream 是 [Mirli](https://github.com/HamSanders/soundbox)（原名 Soundbox）的自维护分支，按 MIT 继续开发和分发，上游版权归原作者。
上游一直在动，这份安装也一直在往前改，所以**这份文件和上游的说明迟早会打架**（本页截至 0.7.2）。

## 打架时信谁

按这个顺序，从上往下：

1. **实际文件**（`app\server\dist`、`app\server\web\i18n\*.json`、`data\settings.json` 等 —— 事实）
2. **本页**（这份安装改了什么、为什么）
3. **上游的英文文档**（`API.md`、`MCP.md`、`STUDIO.md`…，描述的是上游的行为，可能落后于这份安装）
4. **网上的教程和模型的记忆**（最不可信，参考用）

如果 1 和 2 对不上，说明这份安装被人改过——去末尾那节看看有没有记录；没有，就以文件为准，并把这次发现补进去。

## 相对上游的主要改动（截至 0.7.2）

| # | 改了什么 | 落在哪 | 为什么 | 升级后 |
|---|---|---|---|---|
| 1 | **中文界面层**：几千条界面文案，运行时替换，不用重新编译 | `app\server\web\i18n\zh-CN.json`、`en-US.json`、`runtime.js` | 上游只有英文；这个分支默认中文 | **被覆盖**（升级会换掉 app\） |
| 2 | **模型来源与清单**：魔搭优先 / HF 镜像；精选 seed 清单；本地模型连接；引擎与权重在应用内下载 | `app\server\seed\custom.json` → `data\models\custom.json`；`app\server\dist\...` | 本机网络访问 HF / GitHub 不稳定；只列自己挑过的模型 | 程序被覆盖；`data\` 清单只写一次不覆盖 |
| 3 | **原生 yue2.cpp 引擎与乐谱优先**：写谱、按谱演唱、续写 | `tools\yue2-cpp`、`data\models\yue2-native`、`app\server\dist\models\yue2*` | 上游只有 audio.cpp 路径；需要可编辑乐谱与原生续写 | 程序被覆盖；权重在 data\ |
| 4 | **音频工作台扩展**：转换音色独立页（换声 / 歌声合成 / 改词）、歌声音色、音频分离面板、LoRA 挂载、MOSS 听辨 | 打包后的界面与 `app\server\dist\...`；插件与权重在 `data\` | 把本地音频制作链路做完整 | 程序被覆盖；用户数据保留 |
| 5 | **应用内更新**：查最新版、走大陆可用的镜像下载、校验 sha256 与文件大小、装前备份、可回退 | `app\server\dist\routes\update*`、设置 → 更新 | 上游靠手装；GitHub 直连在部分地区不可用 | 被覆盖 |
| 6 | **给智能体迁改动的提示词**：升级后一键复制，带版本对比链接与旧文件位置 | 更新对话框里的「让智能体帮我迁移」 | 用户改过 `app\` 里的东西，升级会丢 | 被覆盖 |
| 7 | **随包文档** | `app\docs\` | 让用户能直接把自己的智能体请进来改 | 随新版本更新 |
| 8 | **发布脚本**：算安装包哈希、生成 `latest.json`、建草稿 release 再发布 | 上游仓库的 `scripts\publish-release.mjs`（不进安装包） | 让更新器有可读的清单 | 无关 |
| 9 | **中文短描述与安装包文案** | `app\package.json`、安装程序元数据 | 装的时候看到的是中文 | 被覆盖 |

## 界面、源码与命令

- 这份安装只带**编译后的程序**（`app\server\dist` 的 JS + sourcemap、`app\server\web` 的打包产物），**不带服务端 TypeScript 源码、`tsconfig.json` 或编译器，也不带界面组件源码**。源码、完整 CHANGELOG 与构建脚本在 GitHub 仓库 `Dimfantasy/Audream`。
- 界面由这个 fork 自己的源码构建，布局与交互有大量改动，不和上游一致；安装包里只有产物。
- 对外命令与 MCP 工具名是 `audream` / `audream.*`；旧的 `X-Soundbox` 请求头仍兼容。audio.cpp、llama.cpp、ffmpeg 等是上游程序（版本由这个分支选定），yue2.cpp 原生运行时是这个分支的构建。

## 升级后自查（30 秒）

```powershell
# 1. 版本号对得上
Get-Content "<安装目录>\app\server\package.json" | Select-String '"version"'

# 2. 服务活着
curl -H "X-Audream: 1" http://127.0.0.1:17495/api/health

# 3. 你自己的模型清单还在（data\ 没被动过）
Test-Path "<安装目录>\data\models\custom.json"

# 4. 中文还在（两个文件的键数应该一样）
(Get-Content "<安装目录>\app\server\web\i18n\zh-CN.json" -Raw | Select-String '"\s*:' -AllMatches).Matches.Count
```

如果第 1 项对不上，说明装的是旧包；第 4 项差很多，说明语言层被换成了上游的英文版。

## 我自己的改动

建议每次改完在这里追加一行（时间 · 改了什么 · 落在哪 · 原件/脚本在哪）。不是规矩：不写也能改，只是半年后自己也想不起来。升级时对着 `data\versions\<时间戳>\` 就能逐条迁。

```md
- 2026-12-05 · 把「生成」改成「出炉」 · app\server\web\i18n\zh-CN.json · 原件在 data\custom\zh-CN.json
```

<!-- 在下面追加 -->
