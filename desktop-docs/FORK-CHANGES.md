# 这份安装是谁做的、和上游差在哪

## 一句话

Audream 是 [Mirli](https://github.com/HamSanders/soundbox)（原名 Soundbox）的自维护分支，按 MIT 继续开发和分发，上游版权归原作者。
上游一直在动，这份安装也一直在往前改，所以**这份文件和上游的说明迟早会打架**。

## 打架时信谁

按这个顺序，从上往下：

1. **实际文件**（`app\server\src`、`dist`、`i18n\*.json`、`settings.json` —— 事实）
2. **本页**（这份安装改了什么、为什么）
3. **上游的英文文档**（`API.md`、`MCP.md`、`STUDIO.md`…，描述的是上游的行为，可能落后于这份安装）
4. **网上的教程和模型的记忆**（最不可信，参考用）

如果 1 和 2 对不上，说明这份安装被人改过——去末尾那节看看有没有记录；没有，就以文件为准，并把这次发现补进去。

## 相对上游的改动（截至 0.6.7）

| # | 改了什么 | 落在哪 | 为什么 | 升级后 |
|---|---|---|---|---|
| 1 | **中文界面层**：4200 多条界面文案，运行时替换，不用重新编译 | `app\server\web\i18n\zh-CN.json`、`en-US.json`、`runtime.js` | 上游只有英文；这个分支默认中文 | **被覆盖**（升级会换掉 app\） |
| 2 | **应用内更新**：查最新版、走大陆可用的镜像下载、校验 sha256 与文件大小、装前备份、可回退 | `app\server\dist\routes\update*`、`app\server\src\updateCheck.ts`、设置 → 更新 | 上游靠手装；GitHub 直连在部分地区不可用 | 被覆盖 |
| 3 | **给智能体迁改动的提示词**：升级后一键复制，带版本对比链接与旧文件位置 | 更新对话框里的「让智能体帮我迁移」 | 用户改过 `app\` 里的东西，升级会丢 | 被覆盖 |
| 4 | **随包文档**：本套 `00`–`03` 与 `FORK-CHANGES.md`、`local-models.md` | `app\docs\` | 让用户能直接把自己的智能体请进来改 | 被覆盖（随新版本更新） |
| 5 | **模型清单种子**：首次启动把一份精选清单写进用户数据 | `app\server\seed\custom.json` → `data\models\custom.json` | 新装机器不用自己拼清单 | 只写一次（`data\` 里，之后不覆盖） |
| 6 | **发布脚本**：算安装包哈希、生成 `latest.json`、建草稿 release 再发布 | 上游仓库的 `scripts\publish-release.mjs`（不进安装包） | 让更新器有可读的清单 | 无关 |
| 7 | **中文短描述与安装包文案** | `app\package.json`、安装程序元数据 | 装的时候看到的是中文 | 被覆盖 |

## 没改的

- **引擎**：`audio.cpp`、`yue2.cpp`、`llama.cpp` 等按上游原样打包，版本在 `tools\` 里。
- **生成流程**：排队、显存管理、模型加载、SSE 进度都是上游逻辑。
- **界面组件**：这份安装里只有界面打包产物，没有组件源码，所以布局和交互与上游一致。
- **MCP 工具集**：`soundbox.*` 那些工具名保持不变（智能体和脚本在外面按名字调用，改了会断）。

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
