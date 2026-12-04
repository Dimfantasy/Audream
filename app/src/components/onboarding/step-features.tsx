/**
 * Step 3 — what this app does.
 *
 * This used to be the model picks: one download per answer, queued the moment
 * Finish was pressed. That pushes gigabytes at someone before they have seen a
 * single screen of the app, and it picks for them on an answer they may not
 * have meant. The models live on the Models page instead, with their size,
 * licence and what is already on disk in view; this step only says what is in
 * the box.
 */

import { Link } from "react-router-dom";

import {
  AudioWaveformIcon,
  BotIcon,
  ClapperboardIcon,
  LayersIcon,
  MicIcon,
  MessageSquareTextIcon,
  MusicIcon,
} from "@/lib/icons";

const FEATURES = [
  {
    icon: MessageSquareTextIcon,
    title: "语音生成",
    body: "念台词、配音、多语言，一句一句出，语气和语速都能调。",
  },
  {
    icon: MicIcon,
    title: "音色克隆",
    body: "给一段参考音频，它就用那个声音说话；也能把一句话换成别人的声音。",
  },
  {
    icon: MusicIcon,
    title: "音乐生成",
    body: "整首歌：带人声或纯音乐。用 YuE2 时它还会把 ABC 乐谱一起交回来，可以读、可以改。",
  },
  {
    icon: AudioWaveformIcon,
    title: "音效生成",
    body: "环境声、动作声、设计音，按描述出，也能拿现成的一段去改。",
  },
  {
    icon: ClapperboardIcon,
    title: "工作室",
    body: "时间轴拼片、参考视频、分轨、导出成片，声音可以直接摆进画面里对点。",
  },
  {
    icon: LayersIcon,
    title: "Lora",
    body: "把成品适配器挂到音乐模型上，调一个强度，不合适的随时摘掉。",
  },
  {
    icon: BotIcon,
    title: "智能体",
    body: "接 dsh，自己做面板、参数和流程，专用引擎也能按它的接口接进来。",
  },
] as const;

export function StepFeatures() {
  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm leading-relaxed">
        这个软件在本机跑这些：模型、生成、剪辑都在你的机器上，不上传任何东西。
      </p>

      <ul className="space-y-2">
        {FEATURES.map((f) => (
          <li key={f.title} className="border-border flex items-start gap-2.5 rounded-xl border p-3">
            <f.icon className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-medium">{f.title}</p>
              <p className="text-muted-foreground mt-0.5 text-xs leading-snug">{f.body}</p>
            </div>
          </li>
        ))}
      </ul>

      <p className="text-muted-foreground text-xs leading-relaxed">
        模型不在这里下：装好后到
        <Link to="/settings/models" className="text-foreground underline underline-offset-2">
          设置 → 模型与引擎
        </Link>
        挑一个就有，第一次用到时自动下载。只想先看看界面也行，什么都可以后补。
      </p>
    </div>
  );
}
