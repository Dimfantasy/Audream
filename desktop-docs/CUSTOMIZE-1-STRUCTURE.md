本页面向"拿到安装包、想自己改一改"的人，以及被请来帮忙的智能体。
**先看同目录的 `00-START-HERE.md`** —— 三条硬规矩、文档地图、给智能体的开场提示词都在那一页。下面这三份讲的是动手细节。

读完这三份就够动手了：01 讲这套程序由什么组成，02 讲哪些东西能改、改了怎么生效，03 讲升级时什么会被覆盖、怎么把改造搬到新版本。

---

# 01 · 程序结构

## 一句话

一个桌面壳 + 一个本地 Node 服务 + 一个网页界面 + 几套模型引擎。壳只负责开窗口和拉起服务，真正的活儿在服务里；界面是服务端出来的网页，所以改界面和改服务经常是同一件事。

## 装完之后的一棵树

```
<安装目录>\                     例：D:\Audream
  Audream.exe                   桌面壳（Tauri + WebView2），双击的是它
  node.exe                      运行服务的 Node 运行时（壳用它拉起服务）
  uninstall.exe                 卸载程序
  app\                          程序目录 —— 每次升级都会被整体替换
    docs\                       本套文档
    README.md  LICENSE
    server\                     本地服务（TypeScript 项目）
      dist\                     编译后的 JavaScript —— 实际运行的是它
      src\                      源码（119 个 .ts），和 dist 一一对应
      web\                      界面（Vite 打包产物）
        index.html
        assets\                 打包后的 js/css（文件名带哈希）
        i18n\                   zh-CN.json / en-US.json —— 全部界面文案
      node_modules\             依赖（63 MB）
      skills\                   智能体技能（3 个内置）
      seed\                     首次启动时给新数据的种子文件
  data\                         数据目录 —— 升级不会动这里
    audream.db                  作品库、项目、会话（SQLite）
    settings.json               设置
    sounds\                     音频文件本体（wav）
    models\                     模型权重，以及 custom.json（你自己的模型清单）
    cache\                      临时文件、预览
    artwork\  lora\  media\
    audream-17495.log           运行日志（端口号在名字里）
```

## 启动时发生什么

1. `Audream.exe` 检查 `127.0.0.1:17495` 上是否已经有服务在跑；有就直接开窗口连过去。
2. 没有就用自带的 `node.exe` 起 `app\server\dist`，参数 `--port 17495`。
3. 窗口打开 `http://127.0.0.1:17495/`，看到的就是 `app\server\web`。
4. 关窗口时会通知服务退出。

端口可以用环境变量改：`AUDREAM_DESKTOP_PORT`（壳）或 `AUDREAM_PORT`（服务）。数据目录同样：`AUDREAM_DATA_DIR`。

## 服务对外是什么

- 地址：`http://127.0.0.1:17495`
- 健康检查：`GET /api/health`
- **大部分 API 要求请求头 `X-Audream: 1`**，防止网页里的脚本乱调本地端口。用 curl 试的时候别忘：
  ```
  curl -H "X-Audream: 1" http://127.0.0.1:17495/api/sounds
  ```
- 另外还有一套 MCP 服务（给智能体直接调用），见 `docs/MCP.md`。

## 一次生成怎么走

```
界面点"生成"
  → POST /api/generate
  → 服务建一个 job（排队，GPU 一次只跑一个）
  → 引擎（audio.cpp / yue2.cpp / llama-server 等）出音频
  → 写文件到 data\sounds\<id>.wav，记录写进 data\audream.db
  → 界面订阅 SSE 拿进度，完成后把这条声音插进列表
```

换句话说：**音频文件在 `data\sounds`，元数据在 `data\audream.db`**。两个都对上，库里才能看到这一条。

## 哪些是"产物"，哪些是"源头"

| 位置 | 是什么 | 能不能改 |
|---|---|---|
| `app\server\web\assets\*.js` | 打包后的界面 | 能，但很难读，升级会被换掉 |
| `app\server\web\i18n\*.json` | 界面文案（4203 条） | **最好改**，纯 JSON |
| `app\server\dist\*.js` | 服务的编译产物 | 能改，改完重启即生效 |
| `app\server\src\*.ts` | 服务源码 | 最好改源码再编译（要装 TypeScript） |
| `data\models\custom.json` | 你自己的模型清单 | **最好改**，不用碰程序 |
| `data\*` | 你的作品和数据 | 别手改数据库；文件本身别乱动 |

下一页讲具体怎么改。
