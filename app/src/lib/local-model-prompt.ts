/**
 * The prompt 设置 → 模型与引擎 → 本地模型 → 「让智能体帮我接」 puts on the
 * clipboard.
 *
 * It is a *template*, not a sentence written for this one machine: the通用
 * part is what an agent needs to know, and the values in it (data folder,
 * models folder, port) are the ones the running app actually has, so pasting
 * it into a session that can look at this machine works without editing. The
 * long-form explanation the agent is told to read lives in
 * `docs/local-models.md` (bundled with the app), and the paste names it.
 *
 * Kept as a function rather than JSX so the text has no React formatting
 * inside it — it goes into a textarea and onto the clipboard verbatim.
 */

export interface LocalModelPromptValues {
  /** Where Audream keeps its data (install root + `data`). */
  dataDir: string;
  /** The models folder in force. */
  modelsDir: string;
  /** The HTTP port the server is on. */
  port: number;
}

export function localModelPrompt(values: LocalModelPromptValues): string {
  const docPaths = [
    `源码目录的 docs/local-models.md（这台机器是 D:\\Audream\\repo\\docs\\local-models.md）`,
    `安装版程序目录下的 app\\docs\\local-models.md`,
  ].join("，或者 ");
  return [
    `我在用 Audream，一个本地音频工作站：服务在 http://127.0.0.1:${values.port}，数据目录 ${values.dataDir}，模型目录 ${values.modelsDir}，写请求带 "X-Audream: 1"。`,
    ``,
    `我想把我本机已经有的模型接进来（不想让 Audream 再下载一份）。请先读 Audream 的接入说明：${docPaths}；两个都不在就先问我装在哪。`,
    ``,
    `然后照它操作：`,
    `1. 我告诉你那个模型在哪（可能是整个 models 目录，也可能是某一个包的目录）。`,
    `2. 用 POST /api/models/local-links/probe {"dir":"<路径>"} 看 Audream 认不认得出是哪个模型；认不出就换一层目录再试，别猜。`,
    `3. 用 PATCH /api/settings {"local_model_dirs":{"<模型 id>":"<目录>"}} 建立连接。这张表是整张替换：要保留已有连接就一并带上，{} 表示全部断开。`,
    `4. 用 GET /api/models 确认那条模型 status=installed 且 local_dir 指向那个目录。`,
    `5. 到创作页选它生成 3 秒试一下，把结果告诉我；失败就把错误原文贴给我。`,
    ``,
    `注意：连接后 Audream 不会下载、也不会删除那个目录里的文件；每个模型只能连一个目录。`,
  ].join("\n");
}
