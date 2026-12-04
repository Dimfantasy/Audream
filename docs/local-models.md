# 接入本机已有的模型（外部本地权重）

Audream 自己能下载模型。这一页讲的是另一种情况：**这个模型你已经有了**——装在另一个 audio.cpp 里、或者手工放好的 GGUF——不想再下一份，只想让 Audream 直接用它。

设置里的位置：**设置 → 常规 → 存储位置 → 本地模型**（`#/settings/general?s=local-models`）。每一条连接后边有「重连」和「断开」。

---

## 一、给智能体的通用提示词（复制这段到 DSH）

> 我在用 Audream，一个本地音频工作站（本地 HTTP 服务，默认 `http://127.0.0.1:17495`，请求带 `X-Audream: 1`）。
> 我想把我本机已经有的模型接进来，不想让 Audream 再下载一份。
>
> 请先读 Audream 的接入说明：
> - 源码目录：`<Audream 仓库>/docs/local-models.md`
> - 安装版：`<Audream 程序目录>\app\docs\local-models.md`
> 如果两个路径都不在，就先问我 Audream 装在哪。
>
> 然后按这份说明操作：
> 1. 我说清楚那个模型在哪（比如 `D:\某处\models\audiocpp`，或者具体到某个包目录）。
> 2. 用 `POST /api/models/local-links/probe {"dir":"<路径>"}` 看 Audream 认不认得出是哪个模型；认不出就换个层级（包目录 vs models 根目录）再试。
> 3. 用 `PATCH /api/settings {"local_model_dirs":{"<模型 id>":"<目录>"}}` 建立连接（**整张表替换**，要带全所有连接）。
> 4. 用 `GET /api/models` 确认那条模型状态是 `installed`、`local_dir` 指向那个目录。
> 5. 到创作页选它生成 3 秒试一下，把结果和我汇报。失败就把错误原文给我，不要自己猜。

**说明**：`local_model_dirs` 是「模型 id → 目录」的整张表，`{}` 表示全部断开；每个模型只能连一个目录。连接后 Audream **不会**下载、也**不会**删除那个目录里的任何文件。

---

## 二、这台机器上生成的专用提示词（示例，已填好真实路径）

> 我在用 Audream（`D:\Audream` 安装，数据目录 `D:\Audream\data`，模型目录 `D:\Audream\data\models\audiocpp`，服务在 `http://127.0.0.1:17495`，请求带 `X-Audream: 1`）。
> 先读 `D:\Audream\repo\docs\local-models.md`（安装版在 `D:\Audream\app\docs\local-models.md`），再按里面的步骤操作。
> 我要接的模型在：`D:\某处\models\audiocpp`（换成本机真实路径）。
> 1. `POST /api/models/local-links/probe {"dir":"…"}` 看认出哪些模型；
> 2. `PATCH /api/settings {"local_model_dirs":{…}}` 建立连接（整张表带上已有连接）；
> 3. `GET /api/models` 确认 `local_dir` 与 `installed`；
> 4. 创作页生成 3 秒验证，把结果和错误原文告诉我。

---

## 三、手工做法（不想找智能体时）

1. 设置 → 常规 → 存储位置 → 本地模型 → **添加连接**；
2. 选目录：可以选**某个包的目录**（名字要和 audio.cpp 的包目录一致，比如 `index_tts2`），也可以选**整个 models 根目录**（里面装着若干包目录）；
3. 认出模型后点「连接」。模型列表里那条会带上「本地」标记，创作页可以照常用；
4. 找不到/用不了 → 点**重连**，它会重读目录并说明原因（目录被移动、盘没挂上、文件不全）；不想用了点**断开**。

---

## 四、它到底做了什么（给排查用）

| 环节 | 位置 |
|---|---|
| 认目录 | `server/src/models/localLinks.ts` 的 `probeLocalDir()`：先看目录名、再看子目录名是否等于某个模型的 `audiocpp_target_dir`（或模型 id），再用 `isDownloaded()` 核对文件是否齐全 |
| 生效 | 设置 `local_model_dirs` → `ModelManager.setLocalLinks()` → 每个模型实例的 `weightsDir()` 直接返回那个目录（`AudioCppModel.localDir`） |
| 状态 | `ModelInfo.local_dir` / `local_error`；`installed` 表示目录里的文件对得上 |
| 不下载不删除 | `AudioCppModel.download()` 与 `ModelManager.deleteWeights()` 对着连接项直接报错，提示去「断开」 |
| 重连 | `POST /api/models/local-links/:model_id/reconnect` → 丢掉缓存实例重读，返回一句人话的原因 |

**已知边界**：只认 audio.cpp 那套包布局；非 audio.cpp 格式的权重（例如 llama.cpp 的 GGUF、YuE2 原生引擎的 BF16）不在这套连接里，接不了。
