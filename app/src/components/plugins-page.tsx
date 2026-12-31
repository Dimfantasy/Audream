/**
 * 设置 → 插件。放「不是生成模型、但要用权重」的东西：
 *   - 歌曲换声：SoulX-Singer 与 Seed-VC，各两个精度，精度之间独立下载、独立删除
 *   - 歌声合成：SoulX-Singer 的按谱唱（两个精度）
 *   - 歌声改词：YingMusic-Singer-Plus（三个精度，含未量化的 ORIG）
 *   - 分轨：四个档位（HTDemucs 4/6 stems、BS-RoFormer、Mel-Band RoFormer）
 *   - 起谱：把一段音乐听成谱（SheetSage2）
 *   - 听辨：把一段音乐写成文字（MOSS-Music 权重 + ace-caption 驱动器两条）
 *   - 音乐续写与换风格：ACE Music 专用的音乐码/音频编码器，支撑「再延长 30 秒」与「换风格重做」的 ACE Music 路线
 *   - 合轨：不需要权重，入口在作品库工具条
 *
 * 文案只回答三件事：这是什么、在哪用、要下多大——不是 README。
 * 权重下载走 /api/plugins（不是模型清单），所以不会污染创作页的模型选择器；
 * 同一份文件也正好是 audio.cpp 那个模型的权重，下了就等于装了。
 */

import { useEffect, useState } from "react";
import { DownloadIcon, FolderOpenIcon, PuzzleIcon, Trash2Icon } from "@/lib/icons";

import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";
import type { PluginStatus } from "@/lib/api";
import {
  usePluginAbort,
  usePluginDownload,
  usePluginRemove,
  usePluginReveal,
  usePlugins,
} from "@/lib/queries";

interface CardSpec {
  /** Matches the plugin id on the server, or null for a card with no weights. */
  pluginId: string | null;
  title: string;
  badge: string;
  lines: string[];
  /** 权重来源一行，例如 "1.2 GB · ModelScope · audio.cpp format"。 */
  meta?: string;
  /** 每个精度单列一行、各自下载和删除（一个模型的两份量化），而不是像
   *  CPU/CUDA 那样「二选一装一个」。 */
  perVariant?: boolean;
}

const CARDS: CardSpec[] = [
  {
    pluginId: "soulx-singer",
    title: "SoulX-Singer · 歌曲换声",
    badge: "需要权重",
    perVariant: true,
    lines: [
      "把一段唱好的歌换成另一个音色的唱——旋律和调性留在原处，只换声音。",
      "用法：生成或导入一首歌 → 分出干净的人声 → 转换 → 混回伴奏。入口在音色库的「转换音色」，目标选一个克隆音色（唱过的音色效果最好）。",
      "两个精度只差大小和速度，效果基本一样：Q8_0 更小更快，F16 更占显存。留一份就够，两份都留只是多占盘——删除也按精度分开。",
    ],
    meta: "魔塔 · audio.cpp 格式",
  },
  {
    pluginId: "soulx-singer-svs",
    title: "SoulX-Singer · 歌声合成",
    badge: "需要权重",
    perVariant: true,
    lines: [
      "给它一段旋律、一段参考音色和歌词，它把词唱到那段旋律上——旋律不动，唱的是你写的词。",
      "用法：音色库的「转换音色」→ 模型选 SoulX-Singer singing synthesis，左侧选一首歌并拖出要借的那段旋律，右侧选音色，下面填新歌词（中文或英文，一句里混着写也行）。",
      "和上面那张换声卡是两个包，各装各的：换声要「已经唱好的人声」，这张要「没有词的旋律」。两个精度 Q8_0 1.09 GB / F16 1.43 GB，留一份就够。",
    ],
    meta: "魔塔 · audio.cpp 格式",
  },
  {
    pluginId: "yingmusic-singer-plus",
    title: "YingMusic-Singer-Plus · 歌声改词",
    badge: "需要权重",
    perVariant: true,
    lines: [
      "给一段已经唱好的人声、新歌词和目标音色，它把新词唱到原来的旋律上——旋律不动，换的是词。",
      "用法：同一个「转换音色」页，模型选 YingMusic-Singer-Plus，左侧选要改的那条人声，右侧选音色，下面填新歌词和目标音色的原词（必填，缺了它模型会拒绝运行）。",
      "三个精度各自独立下载：Q8_0 1.46 GB / F16 1.74 GB / ORIG 2.34 GB。ORIG 是未量化的原始权重，只有对照排错时才值得多占这一份。",
    ],
    meta: "魔塔 · audio.cpp 格式",
  },
  {
    pluginId: "seed-vc",
    title: "Seed-VC · 歌曲换声",
    badge: "需要权重",
    perVariant: true,
    lines: [
      "另一条换声路线，两个模式在转换页的「音高」里选：保持旋律（唱好的素材用这个）或者贴合音域（把音高搬进目标音色的音域，说话素材用）。",
      "和 SoulX-Singer 是两条独立的路：同一段素材，Seed-VC 的语音路线会把旋律移调，所以它更擅长说话素材，SoulX 更擅长唱歌。",
      "两个精度同样是独立的下载项：Q8_0 3.12 GB / F16 3.63 GB，各自安装、各自删除。",
    ],
    meta: "魔塔 · audio.cpp 格式",
  },
  {
    pluginId: "htdemucs",
    title: "Stems · HTDemucs, 4 lanes",
    badge: "Weights needed",
    lines: [
      "把人声、鼓、贝斯和其他分开。量化版，体积是浮点版的四分之一，效果一样。",
      "装好后每条声音的菜单里多一项「拆分音轨」，分出来的轨会进作品库、和原曲挨着。",
      "装了几个分离器，那个对话框就列几个，你在里面挑一个——挑哪个决定出来哪几条轨。",
    ],
    meta: "59 MB · ModelScope · audio.cpp format",
  },
  {
    pluginId: "htdemucs-6stems",
    title: "Stems · HTDemucs, 6 lanes",
    badge: "Weights needed",
    lines: [
      "在四轨的基础上多出吉他和钢琴两轨。编曲比较满的时候用它。",
      "使用方式和四轨版一模一样：声音菜单里的「拆分音轨」，在对话框里挑这一档。",
      "两个都装也行，那个对话框让你每次挑一个。",
    ],
    meta: "40 MB · ModelScope · audio.cpp format",
  },
  {
    pluginId: "bs-roformer",
    title: "Stems · BS-RoFormer",
    badge: "Weights needed",
    lines: [
      "这里人声分离最干净的一个，代价是速度：伴奏里残留的原唱最少。",
      "翻唱之前尤其值得跑一遍——伴奏里漏出来的人声最毁效果。",
    ],
    meta: "165 MB · ModelScope · audio.cpp format",
  },
  {
    pluginId: "mel-band-roformer",
    title: "Stems · Mel-Band RoFormer",
    badge: "Weights needed",
    lines: [
      "按梅尔频带分轨：低频比 BS-RoFormer 更稳，人声细节略软一点。",
      "常做分轨就两个都留着，哪个好用看混音，互相只差一次点击。",
    ],
    meta: "240 MB · ModelScope · audio.cpp format",
  },
  {
    pluginId: "sheetsage2",
    title: "Audio to score · SheetSage2",
    badge: "Weights needed",
    lines: [
      "把一段音乐听成谱：旋律、和弦、速度、调号，能看、能试听，也能拿去继续写。",
      "在哪里用：音乐（含故事混音）的详情页——波形上方工具条里的谱子图标，高亮一段就只读那一段。",
      "跑在 audio.cpp 上，是这一页最慢的：本机大约二十秒音频要一分钟。",
      "许可 CC BY-NC 4.0：学习、改写可以，不能直接商用发行。",
    ],
    meta: "2.5 GB · ModelScope · audio.cpp format",
  },
  {
    pluginId: "yue2-audio",
    title: "Audio tools · YuE2 (score + codes)",
    badge: "Weights needed",
    lines: [
      "一段音频的两种读法都在这一个包里：读成语义码，「延长」就不只认本应用生成的声音；读成 ABC 谱，就是引擎认的参考谱。",
      "两个头共用同一份 MERT 2.4 GB，一起装 2.9 GB；拆开装反而要重复判断谁缺了谁。",
      "在哪用：谱——音乐表单谱框旁的「从音频取谱」；码——在 YuE2 上「延长」时自动读，读出来的码存着复用。",
    ],
    meta: "2.9 GB · ModelScope · yue2.cpp format",
  },
  {
    pluginId: "acemusic-continue",
    title: "音乐续写与换风格（ACE Music 专用）",
    badge: "Weights needed",
    lines: [
      "同一套权重管两件事：ACE Music 作品的「再延长 30 秒」，以及「换风格重做」时用 ACE Music 从音乐码重渲染。",
      "在哪用：歌曲详情页的「再延长 30 秒」和「换风格重做」。换风格选 ACE-Step 时用原曲音频翻唱，选 ACE Music 时用音乐码重渲染；后者保留曲子骨架，用新的风格和歌词重渲染。导入的或其他引擎的作品也能用。",
      "只给 ACE Music 引擎用（v2 / 53bc029 及以后），要下两个文件共 441 MB：VAE 编码器把原曲读成 latents，音频分词器把 latents 读成音乐码。不装时普通生成、翻唱照常。",
    ],
    meta: "441 MB · ModelScope · acemusic.cpp 专用",
  },
  {
    pluginId: "moss-music",
    title: "Understand audio · MOSS-Music",
    badge: "Weights needed",
    lines: [
      "理解音乐并转写成文字：风格、乐器、情绪、制作，或者唱的是什么词。中文问就中文答。",
      "权重走国内的魔搭镜像，8.7 GB + 1.7 GB 两个文件；地址不通时会自动换回 Hugging Face 那份。",
      "在哪里用：音乐详情页波形工具条最右边的耳朵图标。要听还得有下面的驱动器，跑起来纯 CPU，大约一秒音频要四秒。",
    ],
    meta: "10.4 GB · ModelScope · HOT-Step format",
  },
  {
    pluginId: "hotstep-caption",
    title: "MOSS listener · ace-caption (CPU)",
    badge: "Program download",
    lines: [
      "MOSS-Music 的听辨驱动器就这一个程序：4.8 MB，下完解压到引擎目录的 hotstep-caption。",
      "安装包里本来就带同一份，所以多数机器不用下这张——tools 被清掉、或者想单独修的时候才用它。",
      "要训练 LoRA 或者想用 HOT-Step 的整套界面，装下面那张完整的。",
    ],
    meta: "4.8 MB · MIT · ModelScope",
  },
  {
    pluginId: "hotstep",
    title: "Training and the MOSS listener · HOT-Step",
    badge: "Program download",
    lines: [
      "HOT-Step 整个程序（MIT）：训练 Lora 用它，MOSS 听辨要的 ace-caption 也在包里。",
      "下载会解压到引擎目录的 hotstep、顺手补上 ace-caption，也能帮你打开文件夹。",
      "训练用的模型不在这个包里，要在 HOT-Step 自己的模型管理器里下。每台机器装一次就够。",
    ],
    meta: "MIT · GitHub release v1.6.0",
  },
  {
    pluginId: null,
    title: "Mixdown",
    badge: "Built in",
    lines: [
      "不需要权重：导出时工作室本来就会把时间轴混成一个文件，声音面板也能对单条做裁剪、增益、均衡和响度。",
      "入口在作品库工具条：合轨 → 勾上要叠的声音（都从 0:00 开始）→ 得到一条新声音。",
    ],
  },
];

function PluginCardBody({ spec, status }: { spec: CardSpec; status?: PluginStatus }) {
  const download = usePluginDownload();
  const abort = usePluginAbort();
  const remove = usePluginRemove();
  const reveal = usePluginReveal();
  const [variant, setVariant] = useState<string | null>(null);
  const variants = status?.variants ?? [];
  // Follow the server's choice until the user picks one: it is installed-build
  // first, then whatever this machine can use best.
  useEffect(() => {
    setVariant((current) => current ?? status?.variant ?? null);
  }, [status?.variant]);
  const chosen = variants.find((v) => v.id === variant) ?? variants[0];
  const busy = download.isPending || abort.isPending || remove.isPending || reveal.isPending;
  const downloading = status?.state === "downloading";
  const installing = status?.state === "installing";
  const failed = status?.state === "failed";
  /** Paused by the person: the `.part` is still there, so the button says
   *  Continue rather than Download — and the row keeps its byte count. */
  const paused = status?.state === "paused";
  const total = chosen?.total_bytes ?? status?.total_bytes ?? 0;
  const received = status?.variant === chosen?.id ? (status?.received ?? 0) : (chosen?.bytes ?? 0);
  const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
  // Installed means *this build* is the one on disk: switching the picker to a
  // build that is not installed must offer Download, not hide it behind the
  // other build's success.
  const installed = chosen?.installed ?? status?.installed ?? false;

  return (
    <div className="border-border rounded-xl border px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium">{spec.title}</p>
        <span className="border-border text-muted-foreground rounded-full border px-2 py-0.5 text-[11px]">
          {installed ? "Installed" : spec.badge}
        </span>
        {spec.meta && <span className="text-muted-foreground text-[11px]">{spec.meta}</span>}
      </div>

      {spec.lines.map((line) => (
        <p key={line} className="text-muted-foreground mt-1.5 text-xs leading-relaxed">
          {line}
        </p>
      ))}

      {status?.accelerated && (
        <p className="text-muted-foreground mt-1 text-[11px]">
          正在通过「模型与引擎」里设置的 GitHub 加速下载。
        </p>
      )}

      {spec.pluginId && spec.perVariant && (
        // One line per precision, each with its own button: a model's q8 and
        // f16 are two downloads, not one install you can only have one of.
        <ul className="mt-2.5 space-y-1">
          {variants.map((option) => {
            const running = status?.variant === option.id && status.state !== "idle";
            const downloading = running && status?.state === "downloading";
            const total = option.total_bytes;
            const received = running ? (status?.received ?? 0) : option.bytes;
            const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
            return (
              <li
                key={option.id}
                className="border-border/60 flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1.5"
              >
                <span className="text-xs font-medium">{option.label}</span>
                <span className="readout text-muted-foreground text-[11px] tabular-nums">
                  {formatBytes(total)}
                </span>
                {option.installed && (
                  <span className="border-border text-muted-foreground rounded-full border px-2 py-0.5 text-[11px]">
                    已安装
                  </span>
                )}
                {downloading && (
                  <span className="readout text-muted-foreground text-[11px] tabular-nums">
                    {formatBytes(received)} / {formatBytes(total)} · {pct}%
                  </span>
                )}
                {running && status?.state === "installing" && (
                  <span className="text-muted-foreground text-[11px]">解压中…</span>
                )}
                <span className="flex-1" />
                {option.installed ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    className="gap-1.5"
                    onClick={() => remove.mutate({ id: spec.pluginId!, variant: option.id })}
                  >
                    <Trash2Icon className="size-3.5" />
                    删除这份
                  </Button>
                ) : running ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        abort.mutate({ id: spec.pluginId!, removePartial: false })
                      }
                    >
                      暂停
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => abort.mutate({ id: spec.pluginId!, removePartial: true })}
                    >
                      取消
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    className="gap-1.5"
                    disabled={busy}
                    onClick={() => download.mutate({ id: spec.pluginId!, variant: option.id })}
                  >
                    <DownloadIcon className="size-3.5" />
                    下载
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {spec.pluginId && !spec.perVariant && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {variants.length > 1 && (
            <label className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
              Build
              <select
                aria-label="Which build to install"
                className="border-input bg-background h-7 rounded-md border px-1.5 text-[11px]"
                value={chosen?.id ?? ""}
                disabled={busy || downloading || installing}
                onChange={(event) => setVariant(event.target.value)}
              >
                {variants.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label} · {formatBytes(option.total_bytes)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {downloading && (
            <span className="readout text-muted-foreground text-[11px] tabular-nums">
              {formatBytes(received)} / {formatBytes(total)} · {pct}%
            </span>
          )}
          {paused && (
            <span className="readout text-muted-foreground text-[11px] tabular-nums">
              {`已暂停 · ${formatBytes(received)} / ${formatBytes(total)}`}
            </span>
          )}
          {installing && (
            <span className="text-muted-foreground text-[11px]">Unpacking the program…</span>
          )}
          {failed && status?.error && (
            <span className="text-destructive max-w-full text-[11px] leading-relaxed">{status.error}</span>
          )}
          {installed ? (
            <>
              {/* Only a program has somewhere to go and see: weights live in
                  the models folder the settings page already names. */}
              {status?.runtime_dir && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  className="gap-1.5"
                  onClick={() => reveal.mutate(spec.pluginId!)}
                >
                  <FolderOpenIcon className="size-3.5" />
                  Open folder
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                className="gap-1.5"
                onClick={() => remove.mutate({ id: spec.pluginId! })}
              >
                <Trash2Icon className="size-3.5" />
                Delete weights
              </Button>
            </>
          ) : downloading || installing ? (
            <>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => abort.mutate({ id: spec.pluginId!, removePartial: false })}>
                Pause
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => abort.mutate({ id: spec.pluginId!, removePartial: true })}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button
                size="sm"
                className="gap-1.5"
                disabled={busy}
                onClick={() => download.mutate({ id: spec.pluginId!, variant: chosen?.id ?? null })}
              >
                <DownloadIcon className="size-3.5" />
                {failed ? "Retry" : paused ? "Continue" : "Download"}
              </Button>
              {paused && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  title="删掉已经下了一半的文件"
                  onClick={() => abort.mutate({ id: spec.pluginId!, removePartial: true })}
                >
                  取消
                </Button>
              )}
            </>
          )}
          {status && !installed && !downloading && !installing && (chosen?.bytes ?? 0) > 0 && (
            <span className="text-muted-foreground text-[11px]">
              {`${formatBytes(chosen?.bytes ?? 0)} of ${formatBytes(total)} already here`}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function PluginsPage() {
  const { data } = usePlugins();
  const byId = new Map((data?.plugins ?? []).map((p) => [p.id, p]));
  return (
    <div className="space-y-4">
      {CARDS.map((spec) => (
        <PluginCardBody
          key={spec.title}
          spec={spec}
          status={spec.pluginId ? byId.get(spec.pluginId) : undefined}
        />
      ))}

      <div className="border-border rounded-xl border border-dashed px-6 py-10 text-center">
        <PuzzleIcon className="text-muted-foreground mx-auto size-6" aria-hidden="true" />
        <p className="mt-3 text-sm font-medium">还没有装别的插件</p>
        <p className="text-muted-foreground mx-auto mt-1 max-w-md text-sm leading-relaxed">
          上面这些是工具插件，都跑在自己机器上。以后接进来的插件也会列在这一页。
        </p>
      </div>
    </div>
  );
}
