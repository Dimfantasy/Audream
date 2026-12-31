/**
 * 插件权重：不是音频模型、但需要下载权重才能用的东西（歌声转换 RVC、分轨 HTDemucs）。
 *
 * 为什么单独一套而不是塞进模型清单：模型清单里的一行会出现在创作页的模型选择器里，
 * 而 RVC 不能按提示词生成任何东西，混进去只会让人误选。所以插件自己管权重：
 * 落在 `<models>/<folder>/`，带体积与 sha256 校验、断点续传、暂停/取消。
 */

import { createReadStream, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { extractArchive } from "./archive.js";
import { assertDownloadable, downloadToFile, MODEL_HEADROOM_BYTES, XetBlockedError } from "./download.js";
import { ModelError } from "./errors.js";
import {
  ACEMUSIC_CONTINUE_ENCODER,
  ACEMUSIC_CONTINUE_FOLDER,
  ACEMUSIC_CONTINUE_PLUGIN_ID,
  ACEMUSIC_CONTINUE_TOKENIZER,
} from "./models/acemusicContinue.js";

export interface PluginWeight {
  url: string;
  /** 备用地址：同一份字节（校验值不变），`url` 走不通时按顺序再试。 */
  mirrors?: string[];
  /** 相对插件目录的文件名（子目录用 "/" 分隔）。 */
  filename: string;
  size_bytes: number;
  sha256: string;
}

/**
 * 同一个插件的不同构建（CPU / CUDA / Vulkan）。同一份权重在不同硬件上是同一
 * 个东西，但**打包好的程序**不是：CUDA 包带着 cudart DLL，CPU 包没有。
 */
export interface PluginVariant {
  id: string;
  /** 选择器里显示的名字："CPU"、"CUDA (NVIDIA)"。 */
  label: string;
  files: PluginWeight[];
}

/**
 * 一个下载项：要么是权重，要么是一个**程序包**。
 *
 * `runtime` 表示「这是个能跑的程序，不是权重」——下完校验后解压到
 * `<engine root>/<dir>`，解压完才算装好；文件本身留在 `<models>/<folder>/` 里，
 * 卸载时两边一起删。引擎根目录的规则见 `engines.ts`：桌面安装下就是
 * `<安装目录>/tools`，和 audiocpp、yue2-cpp 这些引擎同一个文件夹。
 */
export interface PluginSpec {
  id: string;
  /** 卡片和下载队列里显示的短名，例如「MOSS-Music 听辨权重」。 */
  label: string;
  /** `<models>/<folder>/` 下的子目录。 */
  folder: string;
  files: PluginWeight[];
  /** 有多个构建时用这个；`files` 仍是无构建选择时的默认那份。 */
  variants?: PluginVariant[];
  runtime?: {
    /** 解压到引擎根目录下的这个相对路径，例如 "hotstep"。 */
    dir: string;
    /** 解压后若在里面找到这些文件，复制到 `<engine root>/<this>` 下（相对路径）。 */
    captionDir?: string;
    /** 引擎目录里已经有这些文件，就算这个程序装好了——安装包自带的那份没有
     *  `.installed.json`，不这样认它，卡片会请人重下一份完全一样的。 */
    check?: string[];
    /** 显示用，例如 "v1.0.6"。 */
    version?: string;
  };
}

/**
 * Put the user's GitHub accelerator in front of a release link.
 *
 * Only github.com is wrapped: the accelerator is a GitHub proxy, and the model
 * mirrors (ModelScope, Hugging Face) are not GitHub — wrapping those would
 * break them. The prefix is normalised so `prefix + url` is always one link;
 * an empty prefix means the direct URL, printed as it is.
 */
export function acceleratedUrl(url: string, prefix: string): string {
  const clean = prefix.trim();
  if (!clean) return url;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
  if (host !== "github.com" && !host.endsWith(".github.com")) return url;
  const base = clean.endsWith("/") ? clean : `${clean}/`;
  return `${base}${url}`;
}

/** 一个插件的全部构建；没有 `variants` 的就是一份 "default"。 */
export function variantsOf(spec: PluginSpec): PluginVariant[] {
  return spec.variants ?? [{ id: "default", label: "Default", files: spec.files }];
}

/**
 * 这台机器该默认选哪个构建：CUDA 包给有 NVIDIA 驱动的机器，Vulkan 包给
 * 其他 GPU，剩下的用 CPU 包。猜错只是慢一点，不装错——用户随时能改。
 *
 * CUDA 有 13.x 和 12.x 两档，能不能跑看**驱动的大版本**，不是有没有 NVIDIA 卡：
 * 13.1 的包在只支持 12.4 的驱动上加载不了后端。所以这里必须按驱动的 CUDA 大版本
 * 挑，读不到驱动版本时给最老的那一档（最可能加载起来的那份）。
 */
export function recommendedVariant(
  spec: PluginSpec,
  device: string,
  cudaMajor: number | null = null,
): string {
  const all = variantsOf(spec);
  const pick = (id: string) => all.find((v) => v.id === id)?.id;
  if (/cuda/i.test(device)) {
    const cuda = all
      .map((v) => ({ id: v.id, major: Number(/cuda(\d+)/.exec(v.id)?.[1] ?? "0") }))
      .filter((v) => v.major > 0)
      .sort((a, b) => a.major - b.major);
    if (cuda.length) {
      // Unknown driver version: the oldest build, which needs the least.
      const limit = cudaMajor ?? cuda[0]!.major;
      return (cuda.filter((v) => v.major <= limit).at(-1) ?? cuda[0]!).id;
    }
  }
  if (/vulkan|rocm/i.test(device)) {
    const vulkan = pick("vulkan");
    if (vulkan) return vulkan;
  }
  return pick("cpu") ?? pick("default") ?? all[0]!.id;
}

const MODELSCOPE = "https://modelscope.cn/models/HereIsMark/audio.cpp-gguf/resolve/master";
/** SoulX-Singer 的换声权重：本人搬的魔塔镜像，字节与上游一致（下发前按 sha256 校验）。 */
const SOULX_MODELSCOPE =
  "https://modelscope.cn/models/catterda/SoulX-Singer-GGUF/resolve/master";
/** YingMusic-Singer-Plus 的三份 GGUF，本人转的，同样搬了一份到魔塔当国内源。 */
const YINGMUSIC_MODELSCOPE =
  "https://modelscope.cn/models/catterda/YingMusic-Singer-Plus-GGUF/resolve/master";
/** The score model lives in its own repo, not under HereIsMark's mirror. */
const SHEETSAGE_MODELSCOPE =
  "https://modelscope.cn/models/audio-cpp/SheetSage2-GGUF/resolve/master";
/**
 * yue2.cpp 自己的权重（各量化的主模型、VAE、MERT、音频编码器），本人搬的
 * 国内镜像，逐字节与上游一致。引擎目录 `yue2-native` 下的文件都从这儿来。
 */
const YUE2_MODELSCOPE =
  "https://modelscope.cn/models/catterda/YuE2-3B-GGUF/resolve/master";
/** ACE Music V1 Flash 的 GGUF 镜像（我们自己的转换仓）；续写用的 encoder /
 *  tokenizer 也在同一个仓的 `encoder/`、`tokenizer/` 目录里。 */
const ACEMUSIC_MODELSCOPE =
  "https://modelscope.cn/models/catterda/ACE-Music-V1-Flash-GGUF/resolve/master";
/** HOT-Step-CPP 的发布包（MIT）。三个构建在同一页，文件名里带版本。 */
const HOTSTEP_RELEASE =
  "https://github.com/scragnog/HOT-Step-CPP/releases/download/v1.6.0/";

/**
 * MOSS-Music 的国内镜像（本人搬的，见 `publish/moss-mirror`）：权重和
 * ace-caption 的 CPU 驱动器都在一个仓库里，原文件逐字节未改。
 */
const MOSS_MIRROR =
  "https://modelscope.cn/models/catterda/MOSS-Music-8B-Instruct-GGUF/resolve/master";
const MOSS_HF = "https://huggingface.co/scragnog/MOSS-Music-8B-Instruct-GGUF/resolve/main";

/** ace-caption 的 CPU 构建，只有 16 个文件：够听辨，不需要显卡。 */
const CAPTION_CPU: PluginWeight = {
  url: `${MOSS_MIRROR}/hotstep-caption-1.6.0-cpu-win64.zip`,
  filename: "hotstep-caption-1.6.0-cpu-win64.zip",
  size_bytes: 5_053_182,
  sha256: "3655b0d7efc755de68a561bd53017c28f773a8f99f5c18a09db4965953c62169",
};

/** v1.6.0 CPU build — the one the installer's own caption CLI came from. */
const HOTSTEP_CPU: PluginWeight = {
  url: HOTSTEP_RELEASE + "HOT-Step-CPP-v1.6.0-win-x64-cpu.zip",
  filename: "HOT-Step-CPP-v1.6.0-win-x64-cpu.zip",
  size_bytes: 159_879_596,
  sha256: "1543439466a4ff42e982346842a30753ffdb8790327f43a71faf783cab205a23",
};

export const PLUGINS: PluginSpec[] = [
  {
    /**
     * 歌曲音色转换：把一段唱换成另一个音色唱，旋律和调性留在原处。
     *
     * 两个模型放在两张卡上，各带两个精度。精度在这里是**各自独立的下载项**
     * ——q8 和 f16 是两份不同大小的权重，不是同一份的两种安装方式（那才是
     * cuda/cpu 那种「构建」）：装一份就够用，两份都留只是多占盘，所以删除也
     * 按精度划分，删掉 f16 不影响 q8。
     */
    id: "soulx-singer",
    label: "SoulX-Singer 换声权重",
    // 和分轨同理：下进 audio.cpp 的模型目录，所以「插件装了」等于
    // audiocpp-soulx-singer-svc 能跑，不用再下第二份。
    folder: "audiocpp/SoulX-Singer-SVC-GGUF",
    // 每一份精度都写在下面的 `variants` 里，这里没有「不分精度」的那一份，
    // 所以是空的（类型要求的默认值）。
    files: [],
    variants: [
      {
        id: "q8_0",
        label: "Q8_0",
        files: [
          {
            url: `${SOULX_MODELSCOPE}/SoulX-Singer-SVC-GGUF/soulx-singer-svc-q8_0.gguf`,
            filename: "soulx-singer-svc-q8_0.gguf",
            size_bytes: 1_593_903_776,
            sha256: "1ed47055d338ddaadd7951fd8e19057fb9c367725c91e21b1b3761515db39bbb",
          },
        ],
      },
      {
        id: "f16",
        label: "F16",
        files: [
          {
            url: `${SOULX_MODELSCOPE}/SoulX-Singer-SVC-GGUF/soulx-singer-svc-f16.gguf`,
            filename: "soulx-singer-svc-f16.gguf",
            size_bytes: 1_956_616_608,
            sha256: "8cc3a1ad94426d2d5e6907079dc45d37734c3c03475bf53b08dc3d3e6f59d11e",
          },
        ],
      },
    ],
  },
  {
    /**
     * 歌声合成（SVS）：给它一段旋律、一段参考音色和歌词，它把词唱到那段旋律
     * 上。和上面的 SVC 是两个包，各自的权重、各自装；同一段素材两条路都能走，
     * 但 SVS 要的是"没有词的旋律"，SVC 要的是"已经唱好的人声"。
     */
    id: "soulx-singer-svs",
    label: "SoulX-Singer 歌声合成权重",
    folder: "audiocpp/SoulX-Singer-GGUF",
    files: [],
    variants: [
      {
        id: "q8_0",
        label: "Q8_0",
        files: [
          {
            url: `${SOULX_MODELSCOPE}/SoulX-Singer-GGUF/soulx-singer-q8_0.gguf`,
            filename: "soulx-singer-q8_0.gguf",
            size_bytes: 1_173_681_632,
            sha256: "c146c09427f88202db37a71869cdd498e6c0e92fa2cd08065bd5c2f735eb82fd",
          },
        ],
      },
      {
        id: "f16",
        label: "F16",
        files: [
          {
            url: `${SOULX_MODELSCOPE}/SoulX-Singer-GGUF/soulx-singer-f16.gguf`,
            filename: "soulx-singer-f16.gguf",
            size_bytes: 1_536_394_464,
            sha256: "1b346c8b61b0bc2655dfb48ef8b52f58f4692d247c81230808f8addf057edc3b",
          },
        ],
      },
    ],
  },
  {
    /**
     * 歌声改词：把一段唱好的人声当旋律，用新歌词重唱一遍。三份精度都是独立
     * 下载项；ORIG 是未量化的原始权重，只有对照排错时才值得为它多占 2.4 GB。
     */
    id: "yingmusic-singer-plus",
    label: "YingMusic-Singer-Plus 改词权重",
    folder: "audiocpp/YingMusic-Singer-Plus-GGUF",
    files: [],
    variants: [
      {
        id: "q8_0",
        label: "Q8_0",
        files: [
          {
            url: `${YINGMUSIC_MODELSCOPE}/YingMusic-Singer-Plus-GGUF/yingmusic-singer-plus-q8_0.gguf`,
            filename: "yingmusic-singer-plus-q8_0.gguf",
            size_bytes: 1_566_263_648,
            sha256: "117ea469eef5c83bd6c9b043674c177ab686a388c8e8e494c1f4184e488e5fac",
          },
        ],
      },
      {
        id: "f16",
        label: "F16",
        files: [
          {
            url: `${YINGMUSIC_MODELSCOPE}/YingMusic-Singer-Plus-GGUF/yingmusic-singer-plus-f16.gguf`,
            filename: "yingmusic-singer-plus-f16.gguf",
            size_bytes: 1_868_515_552,
            sha256: "614b6d4a02013caa07f5d9a2dfb4efbe02abff889987e0b208536132030f4ce4",
          },
        ],
      },
      {
        id: "f32",
        label: "ORIG",
        files: [
          {
            url: `${YINGMUSIC_MODELSCOPE}/YingMusic-Singer-Plus-GGUF/yingmusic-singer-plus-f32.gguf`,
            filename: "yingmusic-singer-plus-f32.gguf",
            size_bytes: 2_515_155_296,
            sha256: "b17a130e47069efb3433b1b09b00291de73a11aeb073fbfa36739ee4e416fadd",
          },
        ],
      },
    ],
  },
  {
    id: "seed-vc",
    label: "Seed-VC 换声权重",
    folder: "audiocpp/SeedVC-MLX-GGUF",
    // 同上：两份精度都在 `variants` 里。
    files: [],
    variants: [
      {
        id: "q8_0",
        label: "Q8_0",
        files: [
          {
            url: `${MODELSCOPE}/SeedVC-MLX-GGUF/seed-vc-mlx-q8_0.gguf`,
            filename: "seed-vc-mlx-q8_0.gguf",
            size_bytes: 3_120_809_440,
            sha256: "17aaccb16e230a5b105187b7bccf3a67ec9899047cddac255c335c73091a88c8",
          },
        ],
      },
      {
        id: "f16",
        label: "F16",
        files: [
          {
            url: `${MODELSCOPE}/SeedVC-MLX-GGUF/seed-vc-mlx-f16.gguf`,
            filename: "seed-vc-mlx-f16.gguf",
            size_bytes: 3_629_186_752,
            sha256: "39b79042fd5560a1c642ac96cef451dbc81c08880f85e9c4b92b685add60f500",
          },
        ],
      },
    ],
  },
  {
    id: "htdemucs",
    label: "HTDemucs 四轨分轨权重",
    // 直接下到 audio.cpp 的模型目录里：这份文件既是「插件权重」，
    // 也是 audiocpp-htdemucs-sep 那个模型的权重，下一个文件两处都认。
    folder: "audiocpp/HTDemucs-GGUF",
    files: [
      {
        url: `${MODELSCOPE}/HTDemucs-GGUF/htdemucs-q8_0.gguf`,
        filename: "htdemucs-q8_0.gguf",
        size_bytes: 61_940_768,
        sha256: "b0f532ac6e5f373aeb11fa0df73253251e133832d9c8b9942dc58f50bc5b4388",
      },
    ],
  },
  {
    // YuE2 Studio 里那份 6 stems f16（54.9MB）就是同一个文件，这里给 q8 版更小。
    id: "htdemucs-6stems",
    label: "HTDemucs 六轨分轨权重",
    folder: "audiocpp/HTDemucs-6stems-GGUF",
    files: [
      {
        url: `${MODELSCOPE}/HTDemucs-6stems-GGUF/htdemucs-6stems-q8_0.gguf`,
        filename: "htdemucs-6stems-q8_0.gguf",
        size_bytes: 42_477_600,
        sha256: "71f3d65681a25c28fbf6278fee579f810312eae47d3b26eb04bcd77c77934c0d",
      },
    ],
  },
  {
    id: "bs-roformer",
    label: "BS-RoFormer 分轨权重",
    folder: "audiocpp/BS-RoFormer-ep368-GGUF",
    files: [
      {
        url: `${MODELSCOPE}/BS-RoFormer-ep368-GGUF/bs-roformer-ep368-q8_0.gguf`,
        filename: "bs-roformer-ep368-q8_0.gguf",
        size_bytes: 172_533_760,
        sha256: "c3d3fc0ebf20a21f6dec38df66f919c892efed680dd006de367ec462611200bc",
      },
    ],
  },
  {
    // 音频起谱：SheetSage2 不产出音频，所以是插件而不是模型条目——放进模型清单
    // 只会让创作页的选择器多一个选了必失败的东西。权重重在 audio.cpp 自己的
    // 目录布局下（family sheetsage2，task midi），下载完「从音频起谱」就能用。
    id: "sheetsage2",
    label: "SheetSage2 起谱权重",
    folder: "audiocpp/SheetSage2-GGUF",
    files: [
      {
        url: `${SHEETSAGE_MODELSCOPE}/sheetsage2-orig.gguf`,
        filename: "sheetsage2-orig.gguf",
        size_bytes: 2_708_224_256,
        sha256: "d858bfdf5ac7be16261ac6ee38754d6fca502149131b44a5262b4039fb72876e",
      },
    ],
  },
  {
    // yue2 家族的三份音频工具权重，放在这一条里：编码头（把录音读成语义码，
    // 「延长」一段不是本应用生成的音频要用它）、转谱头（把录音读成 ABC 谱，
    // 谱能直接当请求的 `abc`），以及两个头共用、必须同目录同量化的 MERT。
    // 分成两条只会让人以为少装了什么——它们服务的是同一条流程（听一段音频、
    // 看它的谱、接着写），而引擎是同一个进程按 --tokenizer/--transcriber 挂的。
    id: "yue2-audio",
    label: "YuE2 音频工具（转谱 + 编码器）",
    folder: "yue2-native",
    files: [
      {
        url: `${YUE2_MODELSCOPE}/yue2-mothersuperior-realaudio-tokenizer-v4-F32.gguf`,
        filename: "yue2-mothersuperior-realaudio-tokenizer-v4-F32.gguf",
        size_bytes: 171_275_040,
        sha256: "5e87c59488704ec538ec443157f65a213176e4bf8b14ba3b119148ae2099ddfd",
      },
      {
        url: `${YUE2_MODELSCOPE}/MERT-v2-FullSong-F32.gguf`,
        filename: "MERT-v2-FullSong-F32.gguf",
        size_bytes: 2_529_780_448,
        sha256: "695b247660405474fffa7bab4d019227325b8d169f96aaa96bad488033fec637",
      },
      {
        url: `${YUE2_MODELSCOPE}/SheetSage2-F32.gguf`,
        filename: "SheetSage2-F32.gguf",
        size_bytes: 228_738_176,
        sha256: "4988c01b64c2812dd71eb89a9ab1937a3385ff2ba869bf495ccb69af4ec744cd",
      },
    ],
  },
  {
    // ACE Music 的原生续写：encoder 把原曲读成 VAE latents，tokenizer 把
    // latents 读成 music codes；引擎只有带上 --encoder/--tokenizer 才有 /vae、
    // /tokenize 和源音频续写。两个文件一起下、一起删，不进模型精度包——
    // 不续写的人不需要多下这 441 MB。
    id: ACEMUSIC_CONTINUE_PLUGIN_ID,
    label: "音乐续写与换风格（ACE Music 专用）",
    folder: ACEMUSIC_CONTINUE_FOLDER,
    files: [
      {
        url: `${ACEMUSIC_MODELSCOPE}/encoder/${ACEMUSIC_CONTINUE_ENCODER.name}`,
        filename: ACEMUSIC_CONTINUE_ENCODER.name,
        size_bytes: ACEMUSIC_CONTINUE_ENCODER.bytes,
        sha256: ACEMUSIC_CONTINUE_ENCODER.sha256,
      },
      {
        url: `${ACEMUSIC_MODELSCOPE}/tokenizer/${ACEMUSIC_CONTINUE_TOKENIZER.name}`,
        filename: ACEMUSIC_CONTINUE_TOKENIZER.name,
        size_bytes: ACEMUSIC_CONTINUE_TOKENIZER.bytes,
        sha256: ACEMUSIC_CONTINUE_TOKENIZER.sha256,
      },
    ],
  },
  {
    id: "mel-band-roformer",
    label: "Mel-Band RoFormer 分轨权重",
    folder: "audiocpp/Mel-Band-RoFormer-GGUF",
    files: [
      {
        url: `${MODELSCOPE}/Mel-Band-RoFormer-GGUF/mel-band-roformer-q8_0.gguf`,
        filename: "mel-band-roformer-q8_0.gguf",
        size_bytes: 251_748_928,
        sha256: "2dd898ceb0e3812c18d6125dcd60174d35d3da22c94add76b029fbb21fc238fd",
      },
    ],
  },
  {
    // 音频理解：MOSS-Music 不是 audio.cpp 家族（0.9.6 没有音乐理解 loader），
    // 所以它和起谱一样是「插件权重 + 独立运行时」。权重由 HOT-Step 的
    // ace-caption 读（<models>/moss/），运行时在引擎目录的 hotstep-caption。
    // 走国内的魔搭镜像（HF 那份还在，作为备用地址）。
    id: "moss-music",
    label: "MOSS-Music 听辨权重",
    folder: "moss",
    files: [
      {
        url: `${MOSS_MIRROR}/moss-lm-q8_0.gguf`,
        mirrors: [`${MOSS_HF}/moss-lm-q8_0.gguf`],
        filename: "moss-lm-q8_0.gguf",
        size_bytes: 8_709_513_792,
        sha256: "482e1e82c66f819401708c82b3eaa1dd6635c68a211f03b645b0055d0b7b031b",
      },
      {
        url: `${MOSS_MIRROR}/moss-aud-f16.gguf`,
        mirrors: [`${MOSS_HF}/moss-aud-f16.gguf`],
        filename: "moss-aud-f16.gguf",
        size_bytes: 1_724_480_640,
        sha256: "014b971719a9b46586ea78ea3d15f39ac0f1932678e30c72fa63222f8aea5f79",
      },
    ],
  },
  {
    // 听辨的驱动器：单独一条，因为装不装 HOT-Step 的整套程序跟「能不能听」
    // 是两件事。安装包里带着同一份 CPU 构建，这条是给装完把 tools 清掉、
    // 或者从源码跑的人的补充路径——4.8 MB，下完解压就落在引擎目录的
    // hotstep-caption（和安装包那份同一个位置，谁先到用谁）。
    id: "hotstep-caption",
    label: "MOSS-Music 听辨驱动器（CPU）",
    folder: "hotstep-caption",
    files: [CAPTION_CPU],
    runtime: { dir: "hotstep-caption", check: ["ace-caption.exe"], version: "v1.6.0" },
  },
  {
    // HOT-Step-CPP 是整个「训练 + 听辨」程序（MIT）：MOSS 的 ace-caption 是它
    // 的一个组件，音乐模型的 LoRA 训练面板也在它里面。安装包里已经带了
    // ace-caption（引擎目录的 hotstep-caption），这里给的是**完整程序**——训练模型、
    // 或者想用官方那份 CLI 时下它。
    //
    // 三个构建按硬件分：CUDA 包带 cudart，Vulkan 给非 NVIDIA 的 GPU，CPU 谁都能跑。
    // 包里既有程序也有 CLI，解压后落在引擎目录的 `hotstep/`，只留一份。
    id: "hotstep",
    label: "HOT-Step 训练与听辨程序",
    folder: "hotstep",
    files: [HOTSTEP_CPU],
    variants: [
      {
        // 5070 Ti 这类 Blackwell 卡走 13.1；老驱动/老卡用 12.8 或 12-volta。
        id: "cuda13",
        label: "CUDA 13.1",
        files: [
          {
            url: HOTSTEP_RELEASE + "HOT-Step-CPP-v1.6.0-win-x64-cuda13.1.zip",
            filename: "HOT-Step-CPP-v1.6.0-win-x64-cuda13.1.zip",
            size_bytes: 303_553_960,
            sha256: "7073d3cc84961da3e8d4e5478442e353d250cae96e60cf24a74a56acd6b48fc1",
          },
        ],
      },
      {
        id: "cuda12",
        label: "CUDA 12.8",
        files: [
          {
            url: HOTSTEP_RELEASE + "HOT-Step-CPP-v1.6.0-win-x64-cuda12.8.zip",
            filename: "HOT-Step-CPP-v1.6.0-win-x64-cuda12.8.zip",
            size_bytes: 305_759_165,
            sha256: "295bf806ea881ae04ea267c94ed5041e883cc359304c187c2b1d45b83046f3f1",
          },
        ],
      },
      {
        id: "vulkan",
        label: "Vulkan (any GPU)",
        files: [
          {
            url: HOTSTEP_RELEASE + "HOT-Step-CPP-v1.6.0-win-x64-vulkan.zip",
            filename: "HOT-Step-CPP-v1.6.0-win-x64-vulkan.zip",
            size_bytes: 172_945_240,
            sha256: "9961472558eb63581ecf7fd689a5c187934d25bcd8c84817bbd461921a22d8f7",
          },
        ],
      },
      { id: "cpu", label: "CPU", files: [HOTSTEP_CPU] },
    ],
    runtime: { dir: "hotstep", captionDir: "hotstep-caption", version: "v1.6.0" },
  },
];

export interface PluginFileStatus {
  filename: string;
  size_bytes: number;
  bytes: number;
  installed: boolean;
}

export interface PluginVariantStatus {
  id: string;
  label: string;
  total_bytes: number;
  bytes: number;
  installed: boolean;
}

export interface PluginStatus {
  id: string;
  /** 下载队列和卡片上显示的短名。 */
  label: string;
  folder: string;
  path: string;
  /** 当前选中的那个构建的体积与进度。 */
  total_bytes: number;
  bytes: number;
  installed: boolean;
  /** downloading / installing / paused / failed 只在内存里，进程重启就没了（正常的模型下载也一样）；
   *  `paused` 是「暂停过、`.part` 还留着」，界面要说「点继续接着下」，不能跟取消混成一样。 */
  state: "idle" | "downloading" | "installing" | "paused" | "failed";
  received: number;
  error: string | null;
  files: PluginFileStatus[];
  /** 哪个构建：已经装好的那个，否则是给这台机器推荐的。 */
  variant: string;
  variants: PluginVariantStatus[];
  /** 程序包解压到哪（相对安装根目录），权重插件是 null。 */
  runtime_dir: string | null;
  version: string | null;
  /** 这个插件的链接会经过用户设的 GitHub 加速前缀（只对 github.com 生效）。 */
  accelerated: boolean;
  /** 这次下载是什么时候开始的（内存里，进程重启就没了）；没在下就是 null。 */
  started_at: string | null;
}

interface Running {
  controller: AbortController;
  cancelled: boolean;
  received: number;
  /** Bytes of the files finished before the current one. A plugin can be
   *  several files, and the progress bar is against their sum: without this,
   *  moving to the second file dropped 8.7 GB of 10.4 GB back to 0%. */
  completedBytes: number;
  /** Which build this attempt is downloading — what a retry has to reuse, and
   *  which files a cancel may delete. */
  variant: string;
  /** Stopped with pause: the files that arrived are kept, and this entry stays
   *  in `running` so the page can say "paused, continues from here" instead of
   *  looking like a fresh, 0-byte download. */
  paused: boolean;
  installing: boolean;
  error: string | null;
  startedAt: string;
}

/** 解压后在目录树里找某个文件（发布包可能把它放在一层文件夹里）。 */async function findFile(root: string, name: string): Promise<string | null> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      const nested = await findFile(path, name);
      if (nested) return nested;
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return path;
    }
  }
  return null;
}

/**
 * 下载失败的原因，用中文说清楚，并且给出下一步。
 *
 * `downloadToFile` 抛的是英文技术句子（"fetch failed"、"stalled"、"SHA-256"），
 * 直接摆到界面上等于没说：用户既不知道是网络、是服务器、还是文件坏了，也不知道
 * 该点哪儿。这里按原因分类，并写出这台机器上的具体出口（文件夹路径）。
 *
 * 还有一种情况必须说白：Hugging Face 的大文件现在放在 Xet / CAS 存储上，
 * hf-mirror 只把请求 302 到 cas-bridge.xethub.hf.co，而那个域名在国内连不上——
 * 于是进度条停在 0%，最后只报一句 "fetch failed"。这不是网络差，是路根本不通。
 */
export function describePluginFailure(exc: unknown, spec: PluginSpec, dir: string): string {
  const raw = exc instanceof Error ? exc.message : String(exc);
  const what = spec.label;
  if (exc instanceof XetBlockedError) return `${what}：${raw}`;
  if (/xet|cas-bridge|xethub|hf\.co\b/i.test(raw)) {
    return (
      `${what}：文件放在 Hugging Face 的 Xet 存储上，镜像站只会跳转到 ` +
      `cas-bridge.xethub.hf.co，而这个地址在国内连不上，所以下载停在 0%。` +
      `换一个能访问 huggingface.co 的网络下载后放进 ${dir}，或者用设置里的加速前缀。`
    );
  }
  if (/stalled|no data for/i.test(raw)) {
    return `${what}：下载停住了——有一段时间没再收到数据（多半是网络抖动或被限速）。已下的部分保留着，点「继续」会从断点接上。`;
  }
  if (/SHA-256|corrupt/i.test(raw)) {
    return `${what}：下载到的文件校验不通过（传输中坏了），已经删掉，重新下一次。`;
  }
  if (/fetch failed|could not be reached|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|socket hang up/i.test(raw)) {
    return (
      `${what}：连不上下载服务器（网络错误）。检查网络后重试；` +
      `如果这台机器打不开 huggingface.co，可以换下载源，或者把文件放进 ${dir}。`
    );
  }
  if (/\bHTTP 4\d\d\b/.test(raw)) {
    return `${what}：下载服务器拒绝了这个请求（${raw}）。可能是链接过期，稍后重试。`;
  }
  if (exc instanceof ModelError) return raw;
  return `${what}：下载失败 —— ${raw}`;
}

/** 单个插件的权重/程序包下载：进度在内存里，界面轮询，不占 job 队列。 */
export class PluginStore {
  private running = new Map<string, Running>();

  constructor(
    private readonly modelsRoot: () => string,
    /** 引擎根目录：程序包解压到它下面的 runtime.dir（见 `engines.ts`）。 */
    private readonly enginesRoot: () => string,
    /** 这台机器的 ggml 后端（"cuda12" / "vulkan" / "cpu"），用来推荐构建。 */
    private readonly device: () => string,
    /** 用户设的 GitHub 加速前缀（设置 → 引擎），空串就是不加速。 */
    private readonly accelerator: () => string = () => "",
    private readonly specs: PluginSpec[] = PLUGINS,
    /** 驱动支持的 CUDA 大版本（13 / 12）：13.1 的包在 12.x 驱动上加载不了，
     *  所以推荐构建要看它，不能只看「有没有 NVIDIA 卡」。 */
    private readonly cudaMajor: () => number | null = () => null,
  ) {}

  spec(id: string): PluginSpec | null {
    return this.specs.find((p) => p.id === id) ?? null;
  }

  private dirFor(spec: PluginSpec): string {
    return join(this.modelsRoot(), spec.folder);
  }

  /** 插件装好后的程序目录（权重插件没有）。 */
  runtimeDir(spec: PluginSpec): string | null {
    return spec.runtime ? join(this.enginesRoot(), spec.runtime.dir) : null;
  }

  private variantOf(spec: PluginSpec, id: string | undefined): PluginVariant {
    const all = variantsOf(spec);
    if (id) {
      const found = all.find((v) => v.id === id);
      if (!found) throw new ModelError(`Unknown build "${id}" for ${spec.id}.`);
      return found;
    }
    return all.find((v) => v.id === recommendedVariant(spec, this.device(), this.cudaMajor())) ?? all[0];
  }

  /** 解压出来的那份登记着自己是哪个构建；换了构建，旧登记无效。 */
  private async installedMarker(spec: PluginSpec): Promise<string | null> {
    if (!spec.runtime) return null;
    try {
      const raw = await readFile(join(this.runtimeDir(spec)!, ".installed.json"), "utf-8");
      const parsed = JSON.parse(raw) as { variant?: string };
      return typeof parsed.variant === "string" ? parsed.variant : null;
    } catch {
      return null;
    }
  }

  /**
   * Whether the file already on disk is the one this catalog lists.
   *
   * A download someone did by hand — with their own accelerator, a browser, or
   * curl at 3 a.m. — is the same bytes as ours, so it is used as it is instead
   * of being fetched again. Only a size match is worth hashing: a 400 MB
   * archive is a second of SHA-256, and a file of the wrong size is not it.
   */
  private async isTheListedFile(path: string, file: PluginWeight): Promise<boolean> {
    try {
      const info = await stat(path);
      if (info.size !== file.size_bytes) return false;
    } catch {
      return false;
    }
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer);
    return digest.digest("hex") === file.sha256;
  }

  private async fileStatus(spec: PluginSpec, variant: PluginVariant): Promise<PluginFileStatus[]> {
    const dir = this.dirFor(spec);
    const out: PluginFileStatus[] = [];
    for (const file of variant.files) {
      let bytes = 0;
      try {
        bytes = (await stat(join(dir, file.filename))).size;
      } catch {
        bytes = 0;
      }
      out.push({
        filename: file.filename,
        size_bytes: file.size_bytes,
        bytes,
        installed: bytes === file.size_bytes,
      });
    }
    return out;
  }

  private async variantInstalled(spec: PluginSpec, variant: PluginVariant, marker: string | null): Promise<boolean> {
    // 引擎目录里已经有程序，就是装好了——不管它是解压出来的还是安装包带来的。
    const check = spec.runtime?.check;
    if (spec.runtime && check?.length) {
      const dir = join(this.enginesRoot(), spec.runtime.dir);
      if (check.every((name) => existsSync(join(dir, name)))) return true;
    }
    const files = await this.fileStatus(spec, variant);
    if (!files.every((f) => f.installed)) return false;
    if (!spec.runtime) return true;
    return marker === variant.id;
  }

  async status(): Promise<PluginStatus[]> {
    const out: PluginStatus[] = [];
    for (const spec of this.specs) {
      const dir = this.dirFor(spec);
      const all = variantsOf(spec);
      const marker = await this.installedMarker(spec);
      const variants: PluginVariantStatus[] = [];
      for (const variant of all) {
        const files = await this.fileStatus(spec, variant);
        const bytes = files.reduce((a, f) => a + f.bytes, 0);
        const total = files.reduce((a, f) => a + f.size_bytes, 0);
        variants.push({
          id: variant.id,
          label: variant.label,
          total_bytes: total,
          bytes,
          // 程序包要「下载件在 + 解压出来的正是这个构建」才算装好；只有 zip
          // 没解压，是跑不起来的。
          installed: await this.variantInstalled(spec, variant, marker),
        });
      }
      const installed = variants.find((v) => v.installed) ?? null;
      const run = this.running.get(spec.id);
      // A transfer in flight decides what this card is about: downloading f16
      // while q8 is installed has to show f16's bytes, or the progress bar
      // counts one build and the label names another.
      const chosenId = run?.variant ?? (installed ?? this.variantOf(spec, undefined)).id;
      const active = variants.find((v) => v.id === chosenId) ?? variants[0];
      const chosen = all.find((v) => v.id === active.id) ?? all[0];
      const files = await this.fileStatus(spec, chosen);
      const received = run ? run.received : active.bytes;
      out.push({
        id: spec.id,
        label: spec.label,
        folder: spec.folder,
        path: dir,
        total_bytes: active.total_bytes,
        bytes: active.bytes,
        installed: active.installed,
        state: run
          ? run.error
            ? "failed"
            : run.paused
              ? "paused"
              : run.installing
                ? "installing"
                : "downloading"
          : "idle",
        received,
        error: run?.error ?? null,
        files,
        variant: active.id,
        variants,
        runtime_dir: spec.runtime?.dir ?? null,
        version: spec.runtime?.version ?? null,
        accelerated: spec.files.some((f) => acceleratedUrl(f.url, this.accelerator()) !== f.url),
        started_at: run?.startedAt ?? null,
      });
    }
    return out;
  }

  async start(id: string, variantId?: string): Promise<void> {
    const spec = this.spec(id);
    if (!spec) throw new ModelError(`Unknown plugin ${id}.`);
    // A run that already failed is finished, not running. Treating it as
    // "already downloading" meant the Retry button answered "已经在下" while
    // nothing was downloading — and left the failure on screen forever. A
    // paused run is finished too: this attempt replaces it (the `.part` is
    // reused by the download itself).
    const previous = this.running.get(id);
    if (previous && !previous.error && !previous.paused) {
      throw new ModelError(`${spec.label}正在下载，不用重复开始。`);
    }
    this.running.delete(id);
    const variant = this.variantOf(spec, variantId);
    const dir = this.dirFor(spec);
    await mkdir(dir, { recursive: true });
    const run: Running = {
      controller: new AbortController(),
      cancelled: false,
      received: 0,
      completedBytes: 0,
      variant: variant.id,
      paused: false,
      installing: false,
      error: null,
      startedAt: new Date().toISOString(),
    };
    this.running.set(id, run);
    void (async () => {
      try {
        for (const file of variant.files) {
          const dest = join(dir, file.filename);
          await mkdir(dirname(dest), { recursive: true });
          if (await this.isTheListedFile(dest, file)) {
            // Downloaded by hand: verified, so it is the archive we would have
            // fetched. Go straight to unpacking.
            run.completedBytes += file.size_bytes;
            run.received = run.completedBytes;
            continue;
          }
          // 主地址走不通时换备用地址：同一份字节，校验值还是那个，所以换源
          // 不需要额外判断。取消/暂停不换源——那不是地址的问题。
          const failures: unknown[] = [];
          let landed = false;
          for (const candidate of [file.url, ...(file.mirrors ?? [])]) {
            const target = acceleratedUrl(candidate, this.accelerator());
            try {
              // An HF file kept in Xet storage 302s to a host that a mainland
              // network cannot reach; ask first instead of sitting at 0%.
              await assertDownloadable(
                target,
                `把文件下载好后放进 ${dir}（大小和 sha256 会对上就算装好）`,
              );
              await downloadToFile(target, dest, {
                expectedBytes: file.size_bytes,
                expectedSha256: file.sha256,
                headroomBytes: MODEL_HEADROOM_BYTES,
                signal: run.controller.signal,
                keepPartialOnAbort: () => true,
                // Ranged requests are several times faster through the GitHub
                // accelerator, and only proxied links get the option: a hub that
                // is already fast keeps the request it has always answered.
                preferRange: target !== candidate,
                onProgress: (done) => {
                  run.received = run.completedBytes + done;
                },
              });
              landed = true;
              break;
            } catch (exc) {
              if (run.controller.signal.aborted) throw exc;
              failures.push(exc);
            }
          }
          // 全都不成时报第一个地址的原因：主地址是我们挑的那条，它坏在哪最
          // 接近「怎么回事」。备用地址多半是连不上的那份，报它只会把人引到
          // 网络上去（模型库下架和网络不通是两回事）。
          if (!landed) throw failures[0];
          run.completedBytes += file.size_bytes;
          run.received = run.completedBytes;
        }
        if (spec.runtime) {
          run.installing = true;
          await this.unpack(spec, variant);
          run.installing = false;
        }
      } catch (exc) {
        const aborted = run.controller.signal.aborted;
        if (!aborted) {
          run.error = describePluginFailure(exc, spec, dir);
        }
      } finally {
        // 成功就整条移出 running；失败留着错误、暂停留着「已下多少」，都让界面看到
        if (!run.error && !run.paused) this.running.delete(id);
      }
    })();
  }

  /**
   * 把程序包解开：先解到旁边的临时目录，成功了才换上去——解压失败不能把
   * 一份能用的旧程序删掉。顺便把包里的 ace-caption（MOSS 的听辨 CLI）复制到
   * 引擎目录的 hotstep-caption，让 MOSS 用官方那份而不是安装包自带的。
   */
  private async unpack(spec: PluginSpec, variant: PluginVariant): Promise<void> {
    const runtime = spec.runtime!;
    const dir = join(this.enginesRoot(), runtime.dir);
    const archive = join(this.dirFor(spec), variant.files[0].filename);
    const staging = `${dir}.unpacking`;
    await rm(staging, { recursive: true, force: true });
    try {
      await extractArchive(archive, staging);
      // The package's engine folder is what HOT-Step itself launches (generation,
      // training). A CUDA build needs cublas there as well as beside the CLI.
      const engineCuda = await findFile(staging, "ggml-cuda.dll");
      if (engineCuda) await this.borrowCublas(dirname(engineCuda));
      if (runtime.captionDir) {
        const exe = await findFile(staging, "ace-caption.exe");
        if (exe) {
          const dest = join(this.enginesRoot(), runtime.captionDir);
          await mkdir(dest, { recursive: true });
          const kept = /^(ace-caption\.exe|ggml.*\.dll|msvcp140.*\.dll|vcruntime140.*\.dll)$/i;
          for (const entry of await readdir(dirname(exe), { withFileTypes: true })) {
            if (!entry.isFile() || !kept.test(entry.name)) continue;
            await copyFile(join(dirname(exe), entry.name), join(dest, entry.name));
          }
          // A CUDA build loads cublas at run time and the release ZIP does not
          // carry it (HOT-Step downloads it separately). The audio.cpp runtime
          // on this machine already has the same pair, so borrow it rather
          // than asking for another 490 MB. Without it ace-caption still runs,
          // on the CPU — nine times slower at listening.
          if (variant.id.startsWith("cuda")) await this.borrowCublas(dest);
        }
      }
      await rm(dir, { recursive: true, force: true });
      await rename(staging, dir);
      await writeFile(
        join(dir, ".installed.json"),
        JSON.stringify({ variant: variant.id, version: runtime.version ?? null, at: new Date().toISOString() }),
      );
    } catch (exc) {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      throw exc;
    }
  }

  /**
   * Put a CUDA runtime's cublas pair beside the caption CLI, when this machine
   * has one. Search only the runtime folders this app installs into: a random
   * cublas on PATH may be the wrong major version, and a wrong one is worse
   * than none (it fails to load and the CLI falls back anyway).
   */
  private async borrowCublas(dest: string): Promise<void> {
    const names = ["cublas64_13.dll", "cublasLt64_13.dll"];
    if (names.every((name) => existsSync(join(dest, name)))) return;
    // The audio.cpp versions live in `<engine root>/audiocpp/<version>` — the
    // same folder the engine page names, so there is one place to look.
    const root = join(this.enginesRoot(), "audiocpp");
    let dirs: string[] = [];
    try {
      dirs = (await readdir(root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(root, entry.name));
    } catch {
      return;
    }
    for (const dir of dirs) {
      if (!names.every((name) => existsSync(join(dir, name)))) continue;
      for (const name of names) await copyFile(join(dir, name), join(dest, name));
      return;
    }
  }

  /** 暂停（保留 .part，下次续传）或取消（删掉下了一半的文件）。
   *
   * 暂停把这一条留在 `running` 里并标 `paused`：不然界面只能看到「没有在下的」，
   * 已下的几 GB 和「点继续接着下」这件事就都消失了。
   *
   * 取消只删这一次尝试的那个构建的文件。以前是整个目录 rm -rf，而 hotstep
   * 的 4 个构建共用一个目录：装了 CPU 包、切去下 CUDA 包、中途取消，CPU 的
   * 安装包也跟着没了，插件页立刻变回"未安装"。
   */
  async abort(id: string, removePartial: boolean): Promise<void> {
    const run = this.running.get(id);
    if (!run) return;
    run.cancelled = true;
    run.controller.abort();
    if (!removePartial) {
      run.paused = true;
      return;
    }
    this.running.delete(id);
    const spec = this.spec(id);
    if (!spec) return;
    const all = variantsOf(spec);
    const variant = all.find((v) => v.id === run.variant) ?? all[0];
    if (variant) {
      const dir = this.dirFor(spec);
      for (const file of variant.files) {
        await rm(join(dir, file.filename), { force: true }).catch(() => {});
        await rm(join(dir, `${file.filename}.part`), { force: true }).catch(() => {});
      }
    }
    const runtime = this.runtimeDir(spec);
    if (runtime) await rm(`${runtime}.unpacking`, { recursive: true, force: true });
  }

  /**
   * 忘掉这一条记录，不动已经下好的东西；暂停过的那种连下了一半的文件一起删掉。
   *
   * 失败的记录只是「为什么没成」，删了不影响磁盘；可暂停的记录是那半截
   * `.part` 的唯一指针，只忘掉记录就会留下几 GB 谁也说不清的文件。
   */
  async abandon(id: string): Promise<boolean> {
    const run = this.running.get(id);
    if (!run) return false;
    if (run.paused) {
      await this.abort(id, true);
      return true;
    }
    if (!run.error) return false;
    this.running.delete(id);
    return true;
  }

  /** 上次那次尝试用的构建。重试/继续沿用这个，而不是退回「推荐」那一档——
   *  手选了 vulkan 失败再点重试，不该改去下 cuda。 */
  failedVariant(id: string): string | undefined {
    const run = this.running.get(id);
    return run?.error || run?.paused ? run.variant : undefined;
  }

  /**
   * 删掉已安装的权重 / 程序（两处都删：下载件和解压出来的那份）。
   *
   * 给 `variantId` 就只删那一份精度：q8 和 f16 是两个独立的下载项，不是同一
   * 个东西的两种装法，删一份不该把另一份也带走。目录只在空了之后一起删——
   * 模型目录里少一个空文件夹，比留下一个空文件夹干净。
   */
  async remove(id: string, variantId?: string): Promise<void> {
    const spec = this.spec(id);
    if (!spec) throw new ModelError(`Unknown plugin ${id}.`);
    if (variantId) {
      const variant = this.variantOf(spec, variantId);
      // 正在下这一份，就先把它停下来：删了文件却留着下载，会在几秒后
      // 把同一个文件写回来，看起来像删除没生效。
      const run = this.running.get(id);
      if (run && run.variant === variant.id) {
        run.cancelled = true;
        run.controller.abort();
        this.running.delete(id);
      }
      const dir = this.dirFor(spec);
      for (const file of variant.files) {
        await rm(join(dir, file.filename), { force: true }).catch(() => {});
        await rm(join(dir, `${file.filename}.part`), { force: true }).catch(() => {});
        await rm(join(dir, `${file.filename}.part.meta`), { force: true }).catch(() => {});
      }
      await this.rmIfEmpty(dir);
      // A program build: its unpacked copy belongs to whichever build the
      // marker names, so it only goes when that build is the one being removed.
      if (spec.runtime && (await this.installedMarker(spec)) === variant.id) {
        await rm(this.runtimeDir(spec)!, { recursive: true, force: true }).catch(() => {});
        await rm(`${this.runtimeDir(spec)!}.unpacking`, { recursive: true, force: true }).catch(
          () => {},
        );
      }
      return;
    }
    this.running.delete(id);
    await rm(this.dirFor(spec), { recursive: true, force: true });
    const runtime = this.runtimeDir(spec);
    if (runtime) {
      await rm(runtime, { recursive: true, force: true });
      await rm(`${runtime}.unpacking`, { recursive: true, force: true });
    }
  }

  /** Drop a directory once nothing is left in it. */
  private async rmIfEmpty(dir: string): Promise<void> {
    try {
      if ((await readdir(dir)).length === 0) await rm(dir, { recursive: true, force: true });
    } catch {
      // Not there, or not ours to remove: both are fine to ignore after a delete.
    }
  }
}
