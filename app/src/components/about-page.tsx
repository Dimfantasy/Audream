/**
 * 设置 → 关于.
 *
 * The page a person opens when they want to know what this thing *is*: what it
 * does, what makes it different, who wrote it, and what the licences say.
 *
 * Deliberately not a settings page with rows — its "content" is prose, and the
 * version/machine block is read-only facts pulled from the server rather than
 * values you can change. Everything here is text in this one file, so changing
 * what the app says about itself never means rebuilding a page.
 */

import type { ReactNode } from "react";
import { ExternalLinkIcon } from "@/lib/icons";

import { BrandMark } from "@/components/brand-mark";
import { FeedbackCard } from "@/components/feedback-card";
import { useHealth, useSettings } from "@/lib/queries";

const UPSTREAM_URL = "https://github.com/HamSanders/soundbox";
const ENGINE_URL = "https://github.com/0xShug0/audio.cpp";
const AUTHOR_URL = "https://space.bilibili.com/285841297";

export function AboutPage() {
  const { data: health } = useHealth();
  const { data: settings } = useSettings();

  return (
    <div className="space-y-8">
      <section className="border-border bg-card flex flex-wrap items-center gap-4 rounded-xl border px-4 py-5">
        <BrandMark
          className="size-14 shrink-0 drop-shadow-[0_1px_2px_rgb(60_50_30/0.22)]"
          title="Audream"
        />
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-2xl tracking-[0.04em] uppercase">Audream</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            语音、音乐与音效综合工作台。没有云、没有账号，模型和推理都在你自己的机器上。
          </p>
        </div>
        <div className="readout text-muted-foreground shrink-0 text-right text-xs">
          <p>版本 {health?.version ?? "—"}</p>
          <p>{health?.device ? `${health.device} 后端` : "—"}</p>
        </div>
      </section>

      <Section title="它能做什么">
        <Bullets
          items={[
            "语音：文字转语音、克隆音色，也能按参考片段换音色；能选的模型只列已经装好的。",
            "音乐：一句话或一段歌词生成整首歌，可带乐谱；还能翻唱、重绘片段、把短曲延长。",
            "音效：描述场景生成音效与环境声，短片段、单声道也能出。",
            "作品库与工作室：生成的音频统一进库，可试听、改名、收藏、导入本地文件、按项目归档，也能分轨、合轨、做参考视频。",
            "给智能体用：自带 HTTP API 与 MCP 服务，智能体可以直接调用它生成音频，也可以接着做二次加工。",
          ]}
        />
      </Section>

      <Section title="特点">
        <Bullets
          items={[
            "全部在本机跑：模型走 audio.cpp 与 yue2.cpp 两套引擎，音频、文本和提示词都不上传；权重、作品和数据库都在你自己的盘上，换机器拷目录即可。",
            "模型自己挑：清单只列挑过的模型，每一档都能选量化版本，下载可以暂停、可以续传。",
            "与 dsh 深度适配：工作台、参数面板与生成流程都能改；dsh 读到本软件的地址之后，可以针对某个专用引擎做私人化改造。",
            "智能体可接入：自带 HTTP API 与 MCP，智能体能直接生成，也能接着做分轨、重绘、变声、裁剪这些二次加工。",
            "按模型定制工作台：不同引擎有各自的面板（yue2 的乐谱、HOT-Step 的训练、分轨与听辨这些工具），不硬塞进同一套表单。",
            "中文界面、薄外壳：不是翻译插件，而是运行时文案层的整体中文化；桌面版只负责拉起服务与窗口，界面就是本机服务吐出的同一份页面，不会与网页版分叉。",
          ]}
        />
      </Section>

      <Section title="这台机器">
        <dl className="readout text-muted-foreground grid grid-cols-[9rem_1fr] gap-x-4 gap-y-1 text-xs">
          <dt>版本</dt>
          <dd>{health?.version ?? "—"}</dd>
          <dt>计算设备</dt>
          <dd>
            {health?.gpu_name ? `${health.gpu_name}（${health.device}）` : (health?.device ?? "—")}
          </dd>
          <dt>显存</dt>
          <dd>
            {health?.vram_total_mb ? `${Math.round(health.vram_total_mb / 1024)} GB` : "—"}
          </dd>
          <dt>数据目录</dt>
          <dd className="break-all">{settings?.data_dir ?? "—"}</dd>
          <dt>模型目录</dt>
          <dd className="break-all">{settings?.audiocpp_models_dir ?? "—"}</dd>
          <dt>本机地址</dt>
          <dd>http://127.0.0.1:{window.location.port || "17495"}</dd>
        </dl>
      </Section>

      <Section title="作者">
        <div className="text-muted-foreground space-y-2 text-sm">
          <p>
            作者 <strong className="text-foreground">cy_catme</strong>，在 B 站更新进展、写使用说明，也在那里收反馈。
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <ExternalLink href={AUTHOR_URL}>B 站 · cy_catme</ExternalLink>
            <ExternalLink href={UPSTREAM_URL}>上游仓库</ExternalLink>
            <ExternalLink href={ENGINE_URL}>audio.cpp</ExternalLink>
          </div>
        </div>
      </Section>

      <Section title="声明">
        <div className="text-muted-foreground space-y-2 text-sm">
          <p>
            本软件基于 <strong className="text-foreground">Mirli / Soundbox 0.6.4</strong>{" "}
            二次开发（原作者 HamSanders），按上游 MIT 许可分发；上游版权归原作者。
          </p>
          <p>
            推理引擎是 audio.cpp（通用运行时）与 yue2.cpp（YuE2 专用）——随包的 yue2 这份是照上游
            MIT 源码自己编的 Vulkan + CPU 版本，不是第三方的预编译包；提示词助手用 llama.cpp 的
            llama-server，封面图用 stable-diffusion.cpp，MOSS 听辨用 HOT-Step 的 ace-caption，全部本机运行。
          </p>
          <p>
            这些引擎各自遵循自己的开源许可——audio.cpp 是 Apache-2.0，yue2.cpp、llama.cpp、stable-diffusion.cpp 与 HOT-Step 是 MIT——版权归各自作者；模型权重、训练数据与生成结果遵循模型自己的许可（有的可商用、有的只许非商业），具体到某一条，在「模型与引擎 → 模型详情」里能看到。本分支新增的界面、服务端与构建脚本同样按 MIT 分发。
          </p>
          <p>
            <strong className="text-foreground">本软件不附带任何模型权重</strong>，由你自行下载。
          </p>
          <p>
            本软件完全开源：界面、服务端与构建脚本都在源码里，没有任何闭源组件；可以自己构建、修改，也可以继续分发。
          </p>
          <p>
            生成的音频如何使用、能否商用，取决于你所用模型的许可与你的使用场景，责任由使用者承担。
          </p>
        </div>
      </Section>

      <Section title="反馈">
        <FeedbackCard />
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="font-display mb-2 px-1 text-lg uppercase">{title}</h2>
      <div className="border-border bg-card rounded-xl border px-4 py-4">{children}</div>
    </section>
  );
}

function Bullets({ items }: { items: string[] }) {
  return (
    <ul className="text-muted-foreground space-y-1.5 text-sm">
      {items.map((item) => (
        <li
          key={item}
          className="before:text-signal relative pl-4 before:absolute before:left-0 before:content-['—']"
        >
          {item}
        </li>
      ))}
    </ul>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="border-border text-muted-foreground hover:text-foreground hover:border-border-strong readout inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs"
    >
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
      {children}
    </a>
  );
}
