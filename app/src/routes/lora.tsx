/**
 * Lora — the shelf for music adapters.
 *
 * The page downloads and deletes; the composer mounts. Those are different
 * jobs and they were tangled for one round: a picker here meant the LoRA card
 * had to exist on this page as well, so "where do I turn it on" had two
 * answers. The composer's LoRA rack is the only place a render is changed, and
 * this page is the library: what is on disk, what can be fetched, and which
 * family — YuE2 or ACE-Step — each one belongs to.
 *
 * The two families are separate tabs rather than one list because their
 * mechanisms are separate: a YuE2 adapter is an argument to a running engine,
 * while an ACE-Step adapter is an option the decoder reloads a session for.
 */

import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";

import { FolderPickerDialog } from "@/components/folder-picker";
import { Notice } from "@/components/notice";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useJobStream } from "@/hooks/use-job-stream";
import type { InstalledLora, LoraCatalogEntry } from "@/lib/api";
import { formatBytes } from "@/lib/format";
import {
  ArrowLeftIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderInputIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  UploadIcon,
} from "@/lib/icons";
import {
  qk,
  useLora,
  useLoraImport,
  useLoraInstall,
  useLoraRemove,
} from "@/lib/queries";
import { cn } from "@/lib/utils";

/** Where a LoRA actually gets trained: not here. */
const HOTSTEP_URL = "https://github.com/scragnog/HOT-Step-CPP/releases";

type Family = "yue2" | "ace";

export function LoraPage() {
  const qc = useQueryClient();
  const { data } = useLora();
  const install = useLoraInstall();
  const remove = useLoraRemove();
  const importStudio = useLoraImport();
  const [noTraining, setNoTraining] = useState(false);
  const [family, setFamily] = useState<Family>("yue2");
  const [jobId, setJobId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerFamily, setPickerFamily] = useState<Family>("yue2");
  const { job } = useJobStream(jobId);

  useEffect(() => {
    if (!job || job.id !== jobId) return;
    if (job.status === "done") void qc.invalidateQueries({ queryKey: qk.lora });
    if (job.status === "done" || job.status === "error" || job.status === "cancelled") setJobId(null);
  }, [job, jobId, qc]);

  const running = Boolean(jobId);
  const installed = data?.installed[family] ?? [];
  const offered = (data?.catalog ?? []).filter(
    (entry) => entry.family === family && !installed.some((lora) => lora.id === entry.id),
  );

  return (
    <div className="mx-auto w-full max-w-5xl">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Lora</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            加在音乐模型上的一小层适配器：一种风格、一件乐器、一个人的声音。在这里下，在作曲面板里挂。
          </p>
        </div>
        <Button variant="outline" onClick={() => setNoTraining(true)}>
          训练 Lora
        </Button>
      </header>

      <div className="bg-muted/60 mt-5 grid grid-cols-2 gap-1 rounded-lg p-1" role="tablist">
        {(
          [
            ["yue2", "YuE2"],
            ["ace", "ACE-Step"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={family === id}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm transition-colors",
              family === id
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => setFamily(id)}
          >
            {label}
            {(data?.installed[id].length ?? 0) > 0 && (
              <span className="readout text-muted-foreground ml-1.5 text-xs">
                {data?.installed[id].length}
              </span>
            )}
          </button>
        ))}
      </div>

      {family === "yue2" && (
        <div className="mt-4 space-y-4">
          <div className="border-border/60 bg-card rounded-2xl border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium">本地载入</p>
              <span className="text-muted-foreground text-xs">
                {data?.studio.dir
                  ? `检测到 YuE2 Studio 的适配器目录（${data.studio.adapters} 个），选它就能复制进来`
                  : "选一个放着 LoRA 的文件夹：一个适配器一个子文件夹"}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {/* One button, not two: the picker opens on the folder this app
                  already found, so "import what you detected" and "import
                  something else" are the same click. */}
              <Button
                size="sm"
                disabled={running || importStudio.isPending}
                onClick={() => {
                  setPickerFamily("yue2");
                  setPickerOpen(true);
                }}
              >
                <FolderInputIcon />
                选择文件夹导入
              </Button>
            </div>
            <p className="text-muted-foreground mt-1.5 truncate font-mono text-[11px]">
              {data?.dirs.yue2}
            </p>
            {job?.message && (
              <div className="mt-2 space-y-1">
                <Progress value={Math.round((job.progress ?? 0) * 100)} />
                <p className="text-muted-foreground readout truncate text-[11px]">{job.message}</p>
              </div>
            )}
            {job?.status === "error" && (
              <p className="text-danger mt-2 line-clamp-2 text-xs">{job.error ?? "导入失败"}</p>
            )}
          </div>

          <Shelf
            installed={installed}
            offered={offered}
            busy={running || install.isPending}
            job={running ? job : null}
            removing={remove.isPending}
            onRemove={(id) => remove.mutate({ family, id })}
            onDownload={(id) =>
              install.mutate(id, { onSuccess: (ref) => setJobId(ref.job_id) })
            }
          />
          <p className="text-muted-foreground text-xs leading-relaxed">
            每个适配器只改它训练过的那半边：作曲（谱子与 token）或音色（声学）。挂上之后在作曲面板的 LoRA
            一栏里调强度。
          </p>

          <Sources
            family="yue2"
            links={data?.links ?? []}
            dir={data?.dirs.yue2}
            hint={
              <>
                自己下的：在下面这个文件夹里建一个子文件夹，放一个{" "}
                <span className="font-mono">.safetensors</span>，刷新就能选。
              </>
            }
          />
        </div>
      )}

      {family === "ace" && (
        <div className="mt-4 space-y-4">
          <Notice>
            ACE-Step 一次只能挂一个适配器，而且是在加载解码器时合进去的——所以每次带 LoRA 的生成会多花十几秒，换了适配器也只能在下次生成时生效。
          </Notice>

          <div className="border-border/60 bg-card rounded-2xl border p-4">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium">本地载入</p>
              <span className="text-muted-foreground text-xs">
                选一个放着 ACE-Step 适配器的文件夹：Hub 上整个仓库下载下来的目录，或者一堆 .safetensors 都行
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={running || importStudio.isPending}
                onClick={() => {
                  setPickerFamily("ace");
                  setPickerOpen(true);
                }}
              >
                <FolderInputIcon />
                选择文件夹
              </Button>
              <span className="text-muted-foreground font-mono text-[11px] break-all">
                {data?.dirs.ace}
              </span>
            </div>
            {pickerFamily === "ace" && job?.message && (
              <div className="mt-2 space-y-1">
                <Progress value={Math.round((job.progress ?? 0) * 100)} />
                <p className="text-muted-foreground readout truncate text-[11px]">{job.message}</p>
              </div>
            )}
            {pickerFamily === "ace" && job?.status === "error" && (
              <p className="text-danger mt-2 line-clamp-2 text-xs">{job.error ?? "导入失败"}</p>
            )}
          </div>

          <Shelf
            installed={installed}
            offered={offered}
            busy={running || install.isPending}
            job={running ? job : null}
            removing={remove.isPending}
            onRemove={(id) => remove.mutate({ family, id })}
            onDownload={(id) =>
              install.mutate(id, { onSuccess: (ref) => setJobId(ref.job_id) })
            }
          />

          <Sources
            family="ace"
            links={data?.links ?? []}
            dir={data?.dirs.ace}
            hint={
              <>
                自己下的：把仓库里那个文件夹整个选中导入就行（整理成{" "}
                <span className="font-mono">adapter_model.safetensors</span> +{" "}
                <span className="font-mono">adapter_config.json</span>）；单个文件放到下面这个文件夹的一个子文件夹里，改名成{" "}
                <span className="font-mono">adapter_model.safetensors</span> 也可以。
              </>
            }
          />
        </div>
      )}

      <FolderPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        initialPath={
          (pickerFamily === "ace" ? data?.dirs.ace : (data?.studio.dir ?? data?.dirs.yue2)) ?? ""
        }
        title={pickerFamily === "ace" ? "选一个 ACE-Step 适配器文件夹" : "选一个适配器目录"}
        description={
          pickerFamily === "ace"
            ? "Hub 上整个仓库下载下来的目录，或者任何放着 .safetensors 的文件夹。不会覆盖已有的同名项。"
            : "YuE2 Studio 的 data/adapters 目录，或者任何放 LoRA 的文件夹。不会覆盖已有的同名项。"
        }
        onSelect={(dir) =>
          importStudio.mutate(
            { from: dir, family: pickerFamily },
            { onSuccess: (ref) => setJobId(ref.job_id) },
          )
        }
      />

      <Dialog open={noTraining} onOpenChange={setNoTraining}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>这个软件不做 Lora 训练</DialogTitle>
            <DialogDescription>
              训练一次要几百步、几个小时，还要先清洗素材、打标、试听挑一轮——做成这里的一个按钮，多半只会练出一份听不出区别的适配器。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 text-sm leading-relaxed">
            <p className="text-muted-foreground">
              想自己练一个：装 HOT-Step（专门的训练器，MIT，带打标和训练），素材按它的说明准备就行。
            </p>
            <p className="text-muted-foreground">
              或者接 dsh：把你的素材和要求说清楚，让智能体按那个引擎的接口给你做一个训练页面，跑完的适配器再放回这里用。
            </p>
            <Button variant="outline" size="sm" asChild>
              <a href={HOTSTEP_URL} target="_blank" rel="noreferrer">
                下载 HOT-Step
                <ExternalLinkIcon />
              </a>
            </Button>
          </div>

          <DialogFooter>
            <Button onClick={() => setNoTraining(false)}>知道了</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Where the rest of each set lives — the links, and where hand downloads go. */
function Sources({
  family,
  links,
  dir,
  hint,
}: {
  family: Family;
  links: { family: Family; label: string; url: string; note: string }[];
  dir: string | undefined;
  hint: React.ReactNode;
}) {
  return (
    <section className="space-y-1.5">
      <h2 className="text-sm font-medium">下载源</h2>
      <ul className="text-muted-foreground space-y-1 text-xs">
        {links
          .filter((link) => link.family === family)
          .map((link) => (
            <li key={link.url}>
              <a
                className="text-foreground underline underline-offset-2"
                href={link.url}
                target="_blank"
                rel="noreferrer"
              >
                {link.label}
              </a>
              <span className="ml-1.5">{link.note}</span>
            </li>
          ))}
      </ul>
      <p className="text-muted-foreground text-xs leading-relaxed">{hint}</p>
      <p className="text-muted-foreground font-mono text-[11px] break-all">{dir ?? "…"}</p>
    </section>
  );
}

/** The two lists both tabs show: what is installed, and what can be fetched. */
function Shelf({
  installed,
  offered,
  busy,
  job,
  removing,
  onRemove,
  onDownload,
}: {
  installed: InstalledLora[];
  offered: LoraCatalogEntry[];
  busy: boolean;
  job: { message?: string | null; progress?: number | null } | null;
  removing: boolean;
  onRemove: (id: string) => void;
  onDownload: (id: string) => void;
}) {
  return (
    <>
      <section className="space-y-2">
        <h2 className="text-sm font-medium">
          已安装
          <span className="readout text-muted-foreground ml-1.5 text-xs">{installed.length}</span>
        </h2>
        {installed.length === 0 ? (
          <p className="text-muted-foreground text-xs">还没有。下面这些点一下就能下。</p>
        ) : (
          <ul className="border-border/60 divide-border/60 divide-y overflow-hidden rounded-2xl border">
            {installed.map((lora) => (
              <InstalledRow
                key={lora.id}
                lora={lora}
                busy={removing}
                onRemove={() => onRemove(lora.id)}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">
          可下载
          <span className="readout text-muted-foreground ml-1.5 text-xs">{offered.length}</span>
        </h2>
        <ul className="border-border/60 divide-border/60 divide-y overflow-hidden rounded-2xl border">
          {offered.map((entry) => (
            <OfferedRow
              key={entry.id}
              entry={entry}
              busy={busy}
              progress={
                job?.message?.includes(entry.name) ? (job?.progress ?? 0) : null
              }
              onDownload={() => onDownload(entry.id)}
            />
          ))}
        </ul>
      </section>
    </>
  );
}

/** One adapter on disk: what it is, and a way to throw it away. */
function InstalledRow({
  lora,
  busy,
  onRemove,
}: {
  lora: InstalledLora;
  busy: boolean;
  onRemove: () => void;
}) {
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">{lora.name}</p>
        <p className="text-muted-foreground truncate text-[11px]">
          {lora.author ? `${lora.author} · ` : ""}
          {formatBytes(lora.bytes)}
          {lora.family === "yue2" ? ` · ${halfName(lora.half)}` : ""}
          {lora.commercial === "no" ? " · 仅限非商业" : ""}
        </p>
        {!lora.loadable && (
          <p className="text-danger text-[11px]">引擎读不了这个文件，挂上也用不了。</p>
        )}
      </div>
      {lora.source && (
        <a
          className="text-muted-foreground hover:text-foreground shrink-0 rounded p-1"
          href={lora.source}
          target="_blank"
          rel="noreferrer"
          aria-label="打开来源页"
        >
          <ExternalLinkIcon className="size-4" />
        </a>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground shrink-0 px-2"
        disabled={busy}
        onClick={onRemove}
      >
        <Trash2Icon />
        移除
      </Button>
    </li>
  );
}

/** One adapter that is not on disk yet: what it is, and a button that fetches it. */
function OfferedRow({
  entry,
  busy,
  progress,
  onDownload,
}: {
  entry: LoraCatalogEntry;
  busy: boolean;
  progress: number | null;
  onDownload: () => void;
}) {
  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            {entry.name}
            {/* No halves on ACE-Step: its adapter merges into the decoder as a
                whole, so a 作曲 / 音色 chip there would label nothing. */}
            {entry.family === "yue2" && (
              <span className="border-border/70 text-muted-foreground rounded border px-1.5 py-0.5 text-[10px]">
                {halfName(entry.half)}
              </span>
            )}
          </p>
          <p className="text-muted-foreground mt-0.5 truncate text-[11px]">
            {entry.author ? `${entry.author} · ` : ""}
            {formatBytes(entry.file.bytes)}
            {entry.commercial === "no" ? " · 仅限非商业" : " · 可商用"}
          </p>
          <p className="text-muted-foreground mt-1 line-clamp-2 text-xs leading-relaxed">
            {entry.note}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <a
            className="text-muted-foreground hover:text-foreground rounded p-1"
            href={entry.source}
            target="_blank"
            rel="noreferrer"
            aria-label="打开来源页"
          >
            <ExternalLinkIcon className="size-4" />
          </a>
          <Button size="sm" variant="outline" disabled={busy} onClick={onDownload}>
            <DownloadIcon />
            下载
          </Button>
        </div>
      </div>
      {progress !== null && <Progress className="mt-2 h-1" value={Math.round(progress * 100)} />}
    </li>
  );
}

function halfName(half: "ar" | "nar" | "both"): string {
  if (half === "ar") return "作曲";
  if (half === "nar") return "音色";
  return "作曲 + 音色";
}

/**
 * `/lora/train` — frozen on purpose.
 *
 * Nothing links here any more (the training question is answered by a dialog on
 * the shelf, because the answer is "not in this app"), but the route stays so a
 * bookmark opens a page that says the same thing instead of a 404. It is not a
 * design to build on: the flow it sketches is not wired to anything.
 */
const STEPS = [
  { title: "准备素材", body: "二十段以上同一风格的片段，或者一段长音频。越多越像，三首也能练。" },
  { title: "选模型", body: "挑一个本机已有的音乐模型，适配器只加在它上面。" },
  { title: "设参数", body: "步数、学习率、rank。先按默认跑一遍，不对再调。" },
  { title: "开始训练", body: "跑完直接进仓库；中途可以停，停下来的不在仓库里。" },
];

export function LoraTrainingPage() {
  return (
    <div className="mx-auto w-full max-w-3xl">
      <Link
        to="/lora"
        className="text-muted-foreground hover:text-foreground -ml-1 inline-flex items-center gap-1.5 rounded px-1 text-sm"
      >
        <ArrowLeftIcon className="size-4" aria-hidden="true" />
        Lora 仓库
      </Link>

      <header className="mt-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">训练 Lora</h1>
        <p className="text-muted-foreground mt-1 text-sm">四步：素材、模型、参数、开跑。</p>
      </header>

      <Notice className="mt-4">
        训练后端还没接上。这一页先把流程和要填的东西定下来，下面的按钮都还按不动。
      </Notice>

      <ol className="mt-6 grid gap-3 sm:grid-cols-4">
        {STEPS.map((s, i) => (
          <li
            key={s.title}
            aria-current={i === 0 ? "step" : undefined}
            className={cn(
              "border-border rounded-lg border px-3 py-2.5",
              i === 0 ? "bg-card" : "bg-muted/20",
            )}
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <span
                className={cn(
                  "readout flex size-5 items-center justify-center rounded-full text-[11px]",
                  i === 0 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
                )}
              >
                {i + 1}
              </span>
              {s.title}
            </span>
          </li>
        ))}
      </ol>

      <div className="border-border bg-card mt-4 rounded-xl border p-4">
        <div className="flex items-start gap-2">
          <UploadIcon className="text-muted-foreground mt-0.5 size-4" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-sm font-medium">第 1 步 · 素材</p>
            <p className="text-muted-foreground mt-0.5 text-xs">{STEPS[0].body}</p>
          </div>
        </div>

        <div className="border-border/80 mt-3 flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center">
          <UploadIcon className="text-muted-foreground size-5" aria-hidden="true" />
          <p className="text-sm">把片段拖进来，或者选一个文件夹</p>
          <p className="text-muted-foreground text-xs">wav / flac / mp3，单个文件不超过 30 分钟</p>
          <Button variant="outline" size="sm" className="mt-1" disabled>
            选择文件夹
          </Button>
        </div>

        <div className="text-muted-foreground mt-3 flex items-center gap-1.5 text-xs">
          <SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
          素材、模型和参数都会在同一个表单里填完，不用来回跳页。
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/lora">返回仓库</Link>
        </Button>
        <Button disabled>下一步</Button>
      </div>
    </div>
  );
}
