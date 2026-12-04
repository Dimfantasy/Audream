/**
 * Music LoRAs: the ones this app offers to download, and the ones that are on
 * disk because someone put them there.
 *
 * A LoRA here is one folder under `<data>/lora/<family>/<id>/` holding a
 * `model.safetensors` and a `lora.json` note. The folder is the unit because
 * that is what the yue2.cpp engine scans: `--adapters <dir>` takes every
 * subfolder holding a `.safetensors`, and a request names one by its folder
 * name. Keeping the id in the folder name is therefore not cosmetic — it is
 * the name the engine is asked for.
 *
 * The engine stacks any number of adapters, each with its own strength, and
 * merges each one into the halves of the backbone its keys name. One folder is
 * one file (the engine takes the first `.safetensors`), which is why a
 * publisher who ships the AR and the NAR half separately gets two entries here
 * — `yue2-epic-trailer-ar` and `yue2-epic-trailer-nar` — instead of one entry
 * that silently mounts only half of itself.
 *
 * Two engines, two mechanisms, one shelf:
 *
 *   yue2  native engine, `--adapters` + `adapters: [{name, scale}]` per request
 *   ace   audio.cpp session option `ace_step.lora` + `ace_step.lora_scale`
 *
 * The catalogue is the set a Chinese user can actually reach: every entry is a
 * real adapter with a stated licence (or none stated, in which case it is
 * marked non-commercial), and each publisher's larger set is offered as a link
 * rather than forty downloads.
 */

import { copyFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";

import { MAX_LORA_MOUNTS, getConfig, type LoraMountSetting } from "../config.js";
import { downloadToFile, fmtBytes } from "../download.js";
import { ModelError } from "../errors.js";
import { getLogger } from "../logging.js";

const log = getLogger("audream.lora");

export type LoraFamily = "yue2" | "ace";

export interface LoraFile {
  /** Name on disk, always `model.safetensors`. */
  name: string;
  /** The mirror first: it is what a China-side install can actually reach. */
  mirror: string;
  direct: string;
  bytes: number;
  sha256: string | null;
}

/** What the adapter was trained to change, in the words of the shelf. */
export type LoraKind = "style" | "composition" | "slider" | "instrument";

export interface LoraCatalogItem {
  id: string;
  family: LoraFamily;
  /** Shown in the picker, in Chinese: this is the name of a sound, not a repo. */
  name: string;
  note: string;
  /** Who published it — the row under the name, as the other studio shows it. */
  author: string | null;
  kind: LoraKind;
  /** `no` means the adapter may not be used for commercial work. */
  commercial: "yes" | "no";
  /** The publisher's page, where the rest of the set lives. */
  source: string;
  /** Which half of the backbone it changes. */
  half: "ar" | "nar" | "both";
  file: LoraFile;
  /** A publisher's `adapter_config.json`, fetched beside the weights. The ACE
   *  loader reads rank and alpha from it; a folder without one still loads,
   *  but the same repo ships it and the file is a kilobyte. */
  config?: LoraFile;
}

function hf(repo: string, path: string) {
  return {
    name: "model.safetensors",
    mirror: `https://hf-mirror.com/${repo}/resolve/main/${path}`,
    direct: `https://huggingface.co/${repo}/resolve/main/${path}`,
  };
}

/** The same link, kept under the name the loader expects. */
function hfNamed(repo: string, path: string, name: string) {
  return {
    name,
    mirror: `https://hf-mirror.com/${repo}/resolve/main/${path}`,
    direct: `https://huggingface.co/${repo}/resolve/main/${path}`,
  };
}

const SLIDERS = "ntc-ai/yue2-concept-sliders";
const SLIDER_PATH = "distilled-rank8-v1/native";
const RUACH = "goldhub/Ruach_Studio_LoRAs";
const BECAUSE = "becausereasons";
const MONSTER = "monsterovich/yue2-steps-from-hell";
const ATOMTAN = "atomtanstudio/lora-library";

/**
 * What the shelf offers, one row per file.
 *
 * stevensu's "instrumental-kto" adapter is deliberately absent: its tensors are
 * named `.lora_a` / `.lora_b` (lower case), which this engine's key parser does
 * not recognise, so it is skipped at scan time and never reaches a render.
 * Offering it would be a 66 MB download that cannot be used — see
 * `probeAdapter` for how the shelf keeps such a folder out of the picker when
 * one is copied in by hand.
 */
export const LORA_CATALOG: readonly LoraCatalogItem[] = [
  {
    id: "yue2-chanson-francaise",
    family: "yue2",
    name: "法国香颂",
    note: "富有表现力的嗓音、清晰的呼吸与低语。风格以 chnsn 开头，再写一句描述。",
    author: BECAUSE,
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${BECAUSE}/yue2-chnsn-chanson-francaise`,
    half: "both",
    file: {
      ...hf(`${BECAUSE}/yue2-chnsn-chanson-francaise`, "chnsn_montmartre.safetensors"),
      bytes: 117_500_808,
      sha256: "bcbf1b5aebe2947b1677f87265f0d422adf868745bec12462e39ed9897c9dc65",
    },
  },
  {
    id: "yue2-qawwali",
    family: "yue2",
    name: "卡瓦利",
    note: "现场演出的苏菲卡瓦利：领唱、男声合唱、簧风琴、塔布拉鼓。风格以 qwwl 开头。",
    author: BECAUSE,
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${BECAUSE}/yue2-qwwl-qawwali-sufi-tabla`,
    half: "both",
    file: {
      ...hf(`${BECAUSE}/yue2-qwwl-qawwali-sufi-tabla`, "qwwl_mehfil.safetensors"),
      bytes: 177_279_760,
      sha256: "28132e4b545b3c57a831179553e509408fa11d6eed96811c50f0d2629ddceb2e",
    },
  },
  {
    id: "yue2-folk-troubadour",
    family: "yue2",
    name: "民谣游吟诗人",
    note: "叙事民谣：抗议歌、赞美诗、指弹华尔兹。风格以 trbdr 开头，再描述唱法。",
    author: BECAUSE,
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${BECAUSE}/yue2-trbdr-folk-troubadour`,
    half: "both",
    file: {
      ...hf(`${BECAUSE}/yue2-trbdr-folk-troubadour`, "trbdr_broadside.safetensors"),
      bytes: 117_500_816,
      sha256: "68e3aca03e7aa7ddf8a2ee5cf46ce68c2c18fc9fe432cc60b838b9f0e9b8171f",
    },
  },
  {
    id: "yue2-bulgarian-voices",
    family: "yue2",
    name: "保加利亚之声",
    note: "无伴奏女声合唱，也能和 trap、jungle 融合。风格以 blgr 开头，语言写 Bulgarian。",
    author: BECAUSE,
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${BECAUSE}/yue2-blgr-bulgarian-voices`,
    half: "both",
    file: {
      ...hf(`${BECAUSE}/yue2-blgr-bulgarian-voices`, "blgr_rhodope.safetensors"),
      bytes: 177_279_960,
      sha256: "e6c216c5ee55683e1d75bd4f9fa6b92c67dc5960dc52706fa98f3eeab192656d",
    },
  },
  {
    id: "yue2-dreampop",
    family: "yue2",
    name: "梦幻流行",
    note: "朦胧的混响吉他与漂浮人声。关掉乐谱时效果最好。",
    author: "atomtanstudio",
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${ATOMTAN}`,
    half: "both",
    file: {
      ...hf(ATOMTAN, "yue2/dreampop/dreampop_sv_dreampop.safetensors"),
      bytes: 234_969_024,
      sha256: "617852d379c66b0407879421a353233d29cda8188cca82973a94c61b512ca03d",
    },
  },
  {
    id: "yue2-epic-trailer-ar",
    family: "yue2",
    name: "史诗预告片 · 作曲",
    note: "预告片式的电影史诗，管弦与合唱的骨架。只改作曲；想要铜管和大鼓的音色再挂下面那条。",
    author: "monsterovich",
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${MONSTER}`,
    half: "ar",
    file: {
      ...hf(MONSTER, "adapter-ar-195/lora.safetensors"),
      bytes: 34_907_280,
      sha256: "857a1639439439af1c3c8d80f7b7891752bc40ae24cdeb0aab22d2a96dc2c3dd",
    },
  },
  {
    id: "yue2-epic-trailer-nar",
    family: "yue2",
    name: "史诗预告片 · 音色",
    note: "同一个适配器的音色半边：铜管、大鼓、合唱的质感。发布者把它拆成两个文件，所以这里是两条。",
    author: "monsterovich",
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${MONSTER}`,
    half: "nar",
    file: {
      ...hf(MONSTER, "adapter-nar-194/lora.safetensors"),
      bytes: 140_046_120,
      sha256: "6fa064fc710ae057ea693fca3d1bfccc59e8903044582842af0c0197dcbdaa2d",
    },
  },
  {
    id: "yue2-instrumental",
    family: "yue2",
    name: "纯音乐（v3abc）",
    note: "把编曲往「只走乐器」推，编曲会简单一点。没有歌词的歌用它，配合乐谱模式。",
    author: "Mothersuperior",
    kind: "composition",
    commercial: "no",
    source: "https://huggingface.co/Mothersuperior/YuE2-instrumental-cot-full-loras",
    half: "ar",
    file: {
      ...hf("Mothersuperior/YuE2-instrumental-cot-full-loras", "ar_lora_inst_v3abc.bf16.safetensors"),
      bytes: 139_502_088,
      sha256: "e408fd3148b75b1165f7ddbf63db575d83bb6402a0b5f876fcb767dbcb2c5414",
    },
  },
  {
    id: "yue2-slider-acoustic-folk",
    family: "yue2",
    name: "原声民谣（滑块）",
    note: "指弹与温暖的小房间演奏。12 MB 的小滑块，强度可以当旋钮一点点推。",
    author: "ntc-ai",
    kind: "slider",
    commercial: "no",
    source: "https://huggingface.co/ntc-ai/yue2-particle-sliders",
    half: "ar",
    file: {
      ...hf("ntc-ai/yue2-particle-sliders", "distilled-rank8-v2/native/acoustic-folk_v2_distilled_rank8.safetensors"),
      bytes: 12_891_952,
      sha256: "b849721f2f76b98f558d072213783730d7c88293aea5a86dbf8a313fe285bd58",
    },
  },
  {
    id: "lo-fi",
    family: "yue2",
    name: "Lo-fi 风格",
    note: "把任何风格往 lo-fi 拽一点：高频收一点，带点磁带味。",
    author: "ntc-ai",
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${SLIDERS}`,
    half: "both",
    file: {
      ...hf(SLIDERS, `${SLIDER_PATH}/lofi_distilled_refined_rank8.safetensors`),
      bytes: 12_891_944,
      sha256: "2a71a534c8e4660bd096e3d48647bc75f933f834030d4f6b510bf6e103845774",
    },
  },
  {
    id: "female",
    family: "yue2",
    name: "女声",
    note: "把人声往女声推，歌本身不动。",
    author: "ntc-ai",
    kind: "slider",
    commercial: "no",
    source: `https://huggingface.co/${SLIDERS}`,
    half: "both",
    file: {
      ...hf(SLIDERS, `${SLIDER_PATH}/female_distilled_refined_rank8.safetensors`),
      bytes: 12_891_944,
      sha256: "befdaff95db3ec23ef18119864be21a86ec73fb469dd337d592cb51366cc9104",
    },
  },
  {
    id: "shofar",
    family: "yue2",
    name: "羊角号（Shofar）",
    note: "羊角号的主旋律：是这件乐器，不是它周围的风格。",
    author: "goldhub",
    kind: "instrument",
    commercial: "no",
    source: `https://huggingface.co/${RUACH}`,
    half: "both",
    file: {
      ...hf(RUACH, "instruments/shofar-yt-r16/shofar-yt-r16-e167.safetensors"),
      bytes: 58_779_992,
      sha256: "daf0cc3a41a8a13b0529b888fb20d202110bc188842292389d118a410ef92b67",
    },
  },
  /* --- the rest of what the hub has for YuE2, one per style ------------- */
  {
    id: "yue2-mltnt-militant-reggae",
    family: "yue2",
    name: "激进雷鬼",
    note: "激进雷鬼：steppers 的鼓、低音在胸口、toasting 式的念唱。风格以 mltnt 开头。",
    author: BECAUSE,
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${BECAUSE}/yue2-mltnt-militant-reggae`,
    half: "both",
    file: {
      ...hf(`${BECAUSE}/yue2-mltnt-militant-reggae`, "mltnt_steppers.safetensors"),
      bytes: 177_279_888,
      sha256: "63094f0bbf8dd1e1fb2654a94aaba77e7360b0bef08d2254ef4a972ea8dce10e",
    },
  },
  {
    id: "yue2-jpop-t4",
    family: "yue2",
    name: "日系流行 T4",
    note: "让声音更接近现代日本流行音乐。在风格描述中加入 jpstyle26。",
    author: "storagejuju",
    kind: "style",
    commercial: "no",
    source: "https://huggingface.co/storagejuju/yue2-jpop-t4-lora",
    half: "both",
    file: {
      ...hf("storagejuju/yue2-jpop-t4-lora", "yue2_jpop_t4.safetensors"),
      bytes: 106_474_864,
      sha256: "8cdbe15cf1968ff586d734a8ce4f8e7c823f8a8005fe1466c5aa9f442d257d57",
    },
  },
  {
    id: "yue2-industrial-ar",
    family: "yue2",
    name: "工业摇滚 · 作曲",
    note: "沉重的机械节奏与失真吉他，只管结构那半边；音色挂下面那条。",
    author: "monsterovich",
    kind: "style",
    commercial: "no",
    source: "https://huggingface.co/monsterovich/yue2-industrial-rock-lora",
    half: "ar",
    file: {
      ...hf("monsterovich/yue2-industrial-rock-lora", "adapter-ar-179/lora.safetensors"),
      bytes: 34_907_280,
      sha256: "c98da92bbec50680c545c26865bb3e51e5e3a39a6ca3324789e28aed05fdf444",
    },
  },
  {
    id: "yue2-industrial-nar",
    family: "yue2",
    name: "工业摇滚 · 音色",
    note: "同一个适配器的音色半边：失真、工业打击乐的质感。",
    author: "monsterovich",
    kind: "style",
    commercial: "no",
    source: "https://huggingface.co/monsterovich/yue2-industrial-rock-lora",
    half: "nar",
    file: {
      ...hf("monsterovich/yue2-industrial-rock-lora", "adapter-nar-179/lora.safetensors"),
      bytes: 140_046_120,
      sha256: "c5532b7cca64fd620e47ab4f63860147621be3c5d797176395cb1bfd72460fbc",
    },
  },
  {
    id: "yue2-oldschool-hiphop",
    family: "yue2",
    name: "老派嘻哈",
    note: "Boom-bap 鼓、复古采样与九十年代的 flow。关掉乐谱时效果最好。",
    author: "atomtanstudio",
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${ATOMTAN}`,
    half: "both",
    file: {
      ...hf(ATOMTAN, "yue2/oldschoolhiphop/sv_oldschoolhiphop.safetensors"),
      bytes: 234_969_032,
      sha256: "ca176909d55998d4f78426439885ff79cc96ba4daaaaea22a9936590d6e72694",
    },
  },
  {
    id: "yue2-death-metal",
    family: "yue2",
    name: "死亡金属",
    note: "低吼、双踩、失真的墙。266 MB，是本目录里最大的一条。",
    author: "pduncan",
    kind: "style",
    commercial: "no",
    source: "https://huggingface.co/pduncan/YuE2_Deathmetalv1_lora",
    half: "both",
    file: {
      ...hf("pduncan/YuE2_Deathmetalv1_lora", "deathmetalv1_step-000600.safetensors"),
      bytes: 278_968_264,
      sha256: "75f88947f5d734abf0c6291cd91cb948370192ba98cc585e8b8b3635f479166d",
    },
  },
  {
    id: "yue2-canzone-italiana",
    family: "yue2",
    name: "意大利坎佐内",
    note: "意大利语的情歌：手风琴、弦乐、上扬的副歌。风格以 cnzn 开头。",
    author: BECAUSE,
    kind: "style",
    commercial: "no",
    source: `https://huggingface.co/${BECAUSE}/yue2-cnzn-canzone-italiana`,
    half: "both",
    file: {
      ...hf(`${BECAUSE}/yue2-cnzn-canzone-italiana`, "cnzn_notte.safetensors"),
      bytes: 117_500_808,
      sha256: "93b87d31bbce1dfb4e83be9d1f55e155b71f3572e640eda5351e7a34f0f32527",
    },
  },
  {
    id: "yue2-sv-billie",
    family: "yue2",
    name: "低语女声（sv_billie）",
    note: "气声很近的女声，像贴着麦克风唱。只想要这种唱法时挂它。",
    author: "HaileyStorm",
    kind: "style",
    commercial: "no",
    source: "https://huggingface.co/HaileyStorm/sv-billie-yue2-lora",
    half: "both",
    file: {
      ...hf("HaileyStorm/sv-billie-yue2-lora", "sv_billie.safetensors"),
      bytes: 117_500_888,
      sha256: "e461611cd0e9d424b1dcb163b7460ba133681e6d55d3d0156a59039615c6235f",
    },
  },
  /* --- ACE-Step: a different engine, one adapter per render ------------- */
  {
    id: "ace-step-chinese-new-year",
    family: "ace",
    name: "中国新年",
    note: "ACE-Step 官方做的中国新年风格：鼓、锣、弦乐与喜庆的五声音阶。",
    author: "ACE-Step",
    kind: "style",
    commercial: "no",
    source: "https://huggingface.co/ACE-Step/ACE-Step-v1.5-chinese-new-year-LoRA",
    half: "both",
    file: {
      ...hfNamed(
        "ACE-Step/ACE-Step-v1.5-chinese-new-year-LoRA",
        "adapter_model.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 88_130_280,
      sha256: "78650245c79cbfda7169eae34eb2ccb5f5e639b31a99da0a153a5bbd74194b0d",
    },
  },
  {
    id: "ace-step-raspy-vocal",
    family: "ace",
    name: "沙哑人声",
    note: "感冒时的沙哑嗓子（发布者自己录的 7 段）。当滤镜用，强度 0.2–0.7 最好。",
    author: "m125148",
    kind: "style",
    commercial: "yes",
    source: "https://huggingface.co/m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
    half: "both",
    file: {
      ...hfNamed(
        "m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
        "adapter_model.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 176_233_424,
      sha256: "7bbfb690b7efb9d833ae1a3526e12a5f14dcc584859e69c8e663e7fec4a45f08",
    },
    config: {
      ...hfNamed(
        "m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
        "adapter_config.json",
        "adapter_config.json",
      ),
      bytes: 1053,
      sha256: null,
    },
  },
  {
    id: "ace-step-instrumental",
    family: "ace",
    name: "纯器乐",
    note: "发布者自己做的 21 首器乐（吉他、贝斯、鼓、钢琴、合成器）。同样当滤镜用，0.2–0.7。",
    author: "m125148",
    kind: "composition",
    commercial: "yes",
    source: "https://huggingface.co/m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
    half: "both",
    file: {
      ...hfNamed(
        "m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
        "instrumental_adapter_model.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 176_210_656,
      sha256: "33bb66ffe4502221f0bac8ba531636755e161b04090fc88a69226c78b9800726",
    },
    config: {
      ...hfNamed(
        "m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
        "adapter_config.json",
        "adapter_config.json",
      ),
      bytes: 1053,
      sha256: null,
    },
  },
  {
    id: "ace-step-male-vocals",
    family: "ace",
    name: "男声（沙哑）",
    note: "同一套里的男声：沙哑、音准不稳的那种真嗓子。",
    author: "m125148",
    kind: "style",
    commercial: "yes",
    source: "https://huggingface.co/m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
    half: "both",
    file: {
      ...hfNamed(
        "m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
        "male_vocals_adapter_model.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 176_210_656,
      sha256: "502e15d117968be30ec87a57ca94cdfa0cd5fc945d7489b3fca4e9e17c32bfac",
    },
    config: {
      ...hfNamed(
        "m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
        "adapter_config.json",
        "adapter_config.json",
      ),
      bytes: 1053,
      sha256: null,
    },
  },
  {
    id: "ace-step-eurobeat",
    family: "ace",
    name: "欧陆节拍（Eurobeat）",
    note: "高 BPM 的欧陆节拍：四四拍底鼓、锯齿合成器、女性高音 hook。下载量最高的一条 ACE 适配器。",
    author: "tarn59",
    kind: "style",
    commercial: "yes",
    source: "https://huggingface.co/tarn59/super_eurobeats_ACE_STEP-1.5-lora",
    half: "both",
    file: {
      ...hfNamed(
        "tarn59/super_eurobeats_ACE_STEP-1.5-lora",
        "adapter_model.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 176_231_008,
      sha256: "4be7b23f5f36cf5703d83133df4565a07309d7ca0cf84d512b0b93dac8064f26",
    },
  },
  {
    id: "ace-step-acoustic-guitar",
    family: "ace",
    name: "木吉他与人声",
    note: "指弹木吉他打底、人声靠前的民谣质感。同一仓库还有一个「人声/器乐」合并版。",
    author: "DisturbingTheField",
    kind: "style",
    commercial: "yes",
    source: "https://huggingface.co/DisturbingTheField/ACE-Step-v1.5-acoustic-guitar-and-a-merge-LoRA",
    half: "both",
    file: {
      ...hfNamed(
        "DisturbingTheField/ACE-Step-v1.5-acoustic-guitar-and-a-merge-LoRA",
        "adapter_model.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 176_210_656,
      sha256: "58adb4f3d4fd3f9bd270560bf8446314a424410aafb32870bed3099937bcc77f",
    },
    config: {
      ...hfNamed(
        "DisturbingTheField/ACE-Step-v1.5-acoustic-guitar-and-a-merge-LoRA",
        "adapter_config.json",
        "adapter_config.json",
      ),
      bytes: 1053,
      sha256: null,
    },
  },
  {
    id: "ace-step-ambient-dream",
    family: "ace",
    name: "氛围梦境（Ambient）",
    note: "铺底的氛围：长音、混响、没有明确拍点。适合当 30 秒以上的背景。",
    author: "DisturbingTheField",
    kind: "style",
    commercial: "no",
    source: "https://huggingface.co/DisturbingTheField/ACE-Step-v1.5-ambient_dream1-LoRA",
    half: "both",
    file: {
      ...hfNamed(
        "DisturbingTheField/ACE-Step-v1.5-ambient_dream1-LoRA",
        "adapter_model.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 88_130_280,
      sha256: "e5e53064ab61233f1b3915c36b8977562852d6ebca6bdcbe2e4029a378fc359e",
    },
    config: {
      ...hfNamed(
        "DisturbingTheField/ACE-Step-v1.5-ambient_dream1-LoRA",
        "adapter_config.json",
        "adapter_config.json",
      ),
      bytes: 1053,
      sha256: null,
    },
  },
  {
    id: "ace-step-nepali-folk",
    family: "ace",
    name: "尼泊尔民谣",
    note: "尼泊尔民间旋律与伴奏。44 MB，是目录里最小的 ACE 适配器。",
    author: "pradipbasnet68",
    kind: "style",
    commercial: "yes",
    source: "https://huggingface.co/pradipbasnet68/nepali-folk-acestep-1.5-lora",
    half: "both",
    file: {
      ...hfNamed(
        "pradipbasnet68/nepali-folk-acestep-1.5-lora",
        "adapter_model.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 44_089_608,
      sha256: "66cef4ac6e7e5bcfa088ba009c08938cc8e0659b043cd370898d56a0adc8fe62",
    },
    config: {
      ...hfNamed(
        "pradipbasnet68/nepali-folk-acestep-1.5-lora",
        "adapter_config.json",
        "adapter_config.json",
      ),
      bytes: 1097,
      sha256: null,
    },
  },
  {
    id: "ace-step-drum-and-bass",
    family: "ace",
    name: "鼓打贝斯（Drum & Bass）",
    note: "碎拍鼓组与低沉贝斯。发布者给了四个版本，这里取基础那版（88 MB）。",
    author: "worstplayer",
    kind: "style",
    commercial: "no",
    source: "https://huggingface.co/worstplayer/acestep15_drumnbass_lora",
    half: "both",
    file: {
      ...hfNamed(
        "worstplayer/acestep15_drumnbass_lora",
        "drumnbass.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 88_130_248,
      sha256: "510c8b19c9fe656c4c180e38ce55ff0f27695fa9df65e346c629dc90ccf96aec",
    },
  },
  {
    id: "ace-step-cc0-voice",
    family: "ace",
    name: "一个真人声（CC0）",
    note: "用一个人录的素材练出来的音色，发布者放成 CC0。44 MB，强度别开太高。",
    author: "str8bored",
    kind: "style",
    commercial: "yes",
    source: "https://huggingface.co/str8bored/JAY_1",
    half: "both",
    file: {
      ...hfNamed("str8bored/JAY_1", "adapter_model.safetensors", "adapter_model.safetensors"),
      bytes: 44_089_992,
      sha256: "b9730471b83b9cc4bec8637a2e04ddd6427d86194c8beaa5c53b36138e557910",
    },
    config: {
      ...hfNamed("str8bored/JAY_1", "adapter_config.json", "adapter_config.json"),
      bytes: 1066,
      sha256: null,
    },
  },
  {
    id: "ace-step-90s-pop-rock",
    family: "ace",
    name: "90 年代流行摇滚",
    note: "九十年代到千禧年的流行摇滚：失真节奏吉他、直白的鼓、副歌高八度。",
    author: "ai-music",
    kind: "style",
    commercial: "yes",
    source: "https://huggingface.co/ai-music/ace-step-1.5-pop-rock",
    half: "both",
    file: {
      ...hfNamed(
        "ai-music/ace-step-1.5-pop-rock",
        "90s2000s-style-ai-music-ace-1.5-sft.safetensors",
        "adapter_model.safetensors",
      ),
      bytes: 176_211_392,
      sha256: "4b2478c207ad1c0c0aab34936c9fdd1190be08d13acbb3e274422d3d4668514a",
    },
  },
];

/** Where the rest of each set lives, printed under the shelf. */
export const LORA_LINKS: readonly {
  family: LoraFamily;
  label: string;
  url: string;
  note: string;
}[] = [
  {
    family: "yue2",
    label: "YuE2 滑块全集",
    url: `https://huggingface.co/${SLIDERS}`,
    note: "16 个风格 + 男声/女声，v1 每个 12 MB，v2 更新一版。",
  },
  {
    family: "yue2",
    label: "Ruach Studio 乐器与人声",
    url: `https://huggingface.co/${RUACH}`,
    note: "duduk、shofar 等乐器，俄语女低音 / 男中音 / 男低音；每个约 56 MB。",
  },
  {
    family: "yue2",
    label: "becausereasons（香颂、卡瓦利、保加利亚…）",
    url: "https://huggingface.co/becausereasons",
    note: "每个风格都有好几段素材练出来的几个版本，100–180 MB。",
  },
  {
    family: "yue2",
    label: "monsterovich / atomtanstudio / 其它",
    url: "https://huggingface.co/monsterovich",
    note: "史诗预告片、工业摇滚、梦幻流行、老派嘻哈；有的把作曲和音色拆成两个文件。",
  },
  {
    family: "ace",
    label: "ACE-Step 官方",
    url: "https://huggingface.co/ACE-Step",
    note: "1.5 的底座、planner、转写器和官方适配器（中国新年等）。",
  },
  {
    family: "ace",
    label: "全部 1.5 适配器（Hub 筛选）",
    url: "https://huggingface.co/models?other=base_model:adapter:ACE-Step%2FAce-Step1.5",
    note: "按 base model 筛出来的社区 LoRA，新的一直在加；下回来放进上面的文件夹即可。",
  },
  {
    family: "ace",
    label: "m125148（MIT 那套）",
    url: "https://huggingface.co/m125148/ACE-Step-v1.5-raspy-vocal-and-instrumental-5-LoRAs",
    note: "沙哑人声、纯器乐和三个互调比例的合并版，都可商用。",
  },
  {
    family: "ace",
    label: "DisturbingTheField",
    url: "https://huggingface.co/DisturbingTheField",
    note: "吉他、氛围这类器乐向适配器，有的带 config，有的只有一个文件。",
  },
];

/* --------------------------------------------------------------- the shelf */

/** `POST /api/models/lora/install` — one catalogue id. */
export const loraInstallRequestSchema = z.object({
  id: z.string().min(1).max(120),
});

/** `POST /api/models/lora/import` — a folder of someone else's adapters. */
export const loraImportRequestSchema = z.object({
  from: z.string().trim().max(500).nullish(),
  /** Which shelf the folder goes on. ACE-Step adapters live in their own
   *  directory because a different engine loads them. */
  family: z.enum(["yue2", "ace"]).nullish(),
});

export function loraRoot(): string {
  return join(getConfig().paths.root, "lora");
}

export function loraFamilyDir(family: LoraFamily): string {
  return join(loraRoot(), family);
}

/** The directory the native engine scans. Its folders are the adapter names. */
export function loraAdaptersDir(): string {
  return loraFamilyDir("yue2");
}

export function loraEntryDir(family: LoraFamily, id: string): string {
  return join(loraFamilyDir(family), id);
}

export interface InstalledLora {
  id: string;
  family: LoraFamily;
  name: string;
  note: string;
  author: string | null;
  commercial: "yes" | "no";
  source: string | null;
  half: "ar" | "nar" | "both";
  /** False when the engine's key parser would refuse this file. */
  loadable: boolean;
  bytes: number;
  dir: string;
}

interface LoraMarker {
  id?: string;
  name?: string;
  note?: string;
  author?: string | null;
  commercial?: "yes" | "no";
  source?: string | null;
  half?: "ar" | "nar" | "both";
  bytes?: number;
}

/** The publisher's own note, as YuE2 Studio writes it, read from a folder. */
function readStudioNote(dir: string): {
  name?: string;
  note?: string;
  author?: string | null;
  source?: string | null;
  half?: "ar" | "nar" | "both";
} | null {
  try {
    const other = JSON.parse(readFileSync(join(dir, "adapter.json"), "utf8")) as {
      name?: string | Record<string, string>;
      description?: string | Record<string, string>;
      page?: string;
      author?: string;
      slots?: string[];
    };
    const pick = (value: string | Record<string, string> | undefined): string | undefined =>
      typeof value === "string" ? value : value?.zh ?? value?.en ?? Object.values(value ?? {})[0];
    const slots = other.slots ?? [];
    return {
      name: pick(other.name),
      note: pick(other.description),
      author: other.author ?? null,
      source: other.page ?? null,
      half: slots.includes("ar") && slots.includes("nar") ? "both" : slots.includes("nar") ? "nar" : "ar",
    };
  } catch {
    return null;
  }
}

function readMarker(dir: string): LoraMarker | null {
  try {
    return JSON.parse(readFileSync(join(dir, "lora.json"), "utf8")) as LoraMarker;
  } catch {
    /* not ours — try the other studio's note below */
  }
  // A folder copied from YuE2 Studio keeps its own `adapter.json`, which has
  // the same facts under a different shape (localized names, a `page`).
  return readStudioNote(dir);
}

/** The one `.safetensors` a folder holds — what the engine would pick too. */
function safetensorsIn(dir: string): string | null {
  try {
    const hit = readdirSync(dir).find((name) => /\.safetensors$/i.test(name));
    return hit ? join(dir, hit) : null;
  } catch {
    return null;
  }
}

function sizeOnDisk(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/**
 * The suffixes yue2.cpp accepts on a LoRA tensor, taken from its own key
 * parser (`src/adapter.h`): `.lora_A.weight`, `.lora_B.weight`,
 * `.lora_down.weight`, `.lora_up.weight`, `.lora_A`, `.lora_B`.
 *
 * Case matters there and here: a `.lora_a` file (some third-party trainers
 * write it that way) parses to no role at all, so the engine skips the whole
 * adapter with "unsupported tensor". Measured on this machine: stevensu's
 * instrumental-kto LoRA is one of those, which is why the shelf probe exists —
 * a row that cannot load is worse than no row.
 */
const LORA_TENSOR_SUFFIXES = [
  ".lora_A.weight",
  ".lora_B.weight",
  ".lora_down.weight",
  ".lora_up.weight",
  ".lora_A",
  ".lora_B",
];

export interface AdapterProbe {
  /** Which half of the backbone it changes, or null when unreadable. */
  half: "ar" | "nar" | "both" | null;
  /** Whether the engine's key parser would find any tensor it can merge. */
  loadable: boolean;
}

/** Read the safetensors header keys, or null when the file is not one. */
function headerKeys(path: string): string[] | null {
  try {
    const fd = openSync(path, "r");
    try {
      const head = Buffer.alloc(8);
      readSync(fd, head, 0, 8, 0);
      const length = Number(head.readBigUInt64LE(0));
      if (!Number.isFinite(length) || length <= 0 || length > 32 * 1024 * 1024) return null;
      const buf = Buffer.alloc(length);
      readSync(fd, buf, 0, length, 8);
      const header = JSON.parse(buf.toString("utf8")) as Record<string, unknown>;
      return Object.keys(header);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** Which half a file changes, and whether this engine can merge it at all. */
export function probeAdapter(path: string): AdapterProbe {
  const keys = headerKeys(path);
  if (!keys) return { half: null, loadable: false };
  let ar = false;
  let nar = false;
  let loadable = false;
  for (const key of keys) {
    if (key === "__metadata__") continue;
    const k = key.toLowerCase();
    if (
      k.includes("nar_") ||
      k.includes("vae2llm") ||
      k.includes("llm2vae") ||
      k.startsWith("diffusion_model")
    ) {
      nar = true;
    } else {
      ar = true;
    }
    if (
      LORA_TENSOR_SUFFIXES.some((suffix) => key.endsWith(suffix)) ||
      key === "vae2llm" ||
      key === "llm2vae" ||
      key.endsWith(".vae2llm.weight") ||
      key.endsWith(".llm2vae.weight")
    ) {
      loadable = true;
    }
  }
  const half = ar && nar ? "both" : nar ? "nar" : ar ? "ar" : null;
  return { half, loadable };
}

/**
 * Which half of the backbone an adapter changes, read from its safetensors
 * header.
 *
 * This is not cosmetic: the engine merges an adapter into the half it was
 * trained on, and the strength the user sets applies to that half only. The
 * naming differs per trainer (ComfyUI calls the AR half `text_encoders.*` and
 * the NAR half `diffusion_model.*`; the native files say `nar_*`), so the test
 * is on the key shapes rather than on an exact module name. Measured: the
 * concept sliders are AR-only, so their strength is a composition knob — the
 * card says so instead of implying it changes the voice too.
 */
export function inspectHalf(path: string): "ar" | "nar" | "both" | null {
  return probeAdapter(path).half;
}

/**
 * Everything under `lora/<family>/` that holds a `model.safetensors`.
 *
 * A folder without one is not offered: the engine would skip it too, and a row
 * that cannot be selected is worse than no row. A folder dropped in by hand
 * (no `lora.json`) still counts — the name is the folder name.
 */
export function installedLoras(family: LoraFamily): InstalledLora[] {
  const root = loraFamilyDir(family);
  if (!existsSync(root)) return [];
  const out: InstalledLora[] = [];
  for (const id of readdirSync(root)) {
    const dir = join(root, id);
    const file = safetensorsIn(dir);
    if (!file) continue;
    const bytes = sizeOnDisk(file);
    if (bytes <= 0) continue;
    const marker = readMarker(dir);
    // The catalogue is authoritative for the adapters it names: a folder
    // copied in from YuE2 Studio calls the Mothersuperior adapter "纯音乐",
    // while the shelf calls it "纯音乐（v3abc）" — two rows with the same name
    // in one picker is worse than the publisher's own shorter label.
    const known = LORA_CATALOG.find((entry) => entry.family === family && entry.id === id);
    const probe = probeAdapter(file);
    // ACE-Step has no two halves to speak of: its adapter is merged into the
    // decoder as a whole, so the "作曲 / 音色" split this app shows for YuE2
    // would be a label about nothing.
    const ace = family === "ace";
    out.push({
      id,
      family,
      name: known?.name ?? marker?.name ?? id,
      note: known?.note ?? marker?.note ?? "",
      author: known?.author ?? marker?.author ?? null,
      commercial: known?.commercial ?? marker?.commercial ?? "no",
      source: known?.source ?? marker?.source ?? null,
      half: ace ? "both" : marker?.half ?? probe.half ?? "both",
      // The YuE2 engine skips a file whose tensor names it cannot parse; saying
      // so here keeps that folder out of the picker instead of failing a render.
      // ACE's loader is a different one, so any readable safetensors is a
      // candidate and the render reports what it cannot merge.
      loadable: ace ? probe.half !== null : probe.loadable,
      bytes: marker?.bytes ?? bytes,
      dir,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function findInstalled(family: LoraFamily, id: string | null | undefined): InstalledLora | null {
  if (!id) return null;
  return installedLoras(family).find((lora) => lora.id === id) ?? null;
}

/* ---------------------------------------------------------------- install */

export interface LoraInstallOptions {
  progress?: (fraction: number, message?: string) => void;
  signal?: AbortSignal;
}

/** Fetch one catalogue adapter into its folder, verifying the published hash. */
export async function installLora(id: string, options: LoraInstallOptions = {}): Promise<InstalledLora> {
  const item = LORA_CATALOG.find((entry) => entry.id === id);
  if (!item) throw new ModelError(`没有叫 ${id} 的 LoRA。`);
  const dir = loraEntryDir(item.family, item.id);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, item.file.name);
  if (sizeOnDisk(target) === item.file.bytes) {
    await ensureConfig(dir, item, options);
    writeMarker(dir, item);
    return findInstalled(item.family, item.id)!;
  }

  const partial = `${target}.part`;
  const urls = [item.file.mirror, item.file.direct];
  let last: unknown = null;
  for (const [index, url] of urls.entries()) {
    try {
      options.progress?.(0.02, `Downloading ${item.name}`);
      await downloadToFile(url, partial, {
        headers: { "user-agent": "audream" },
        expectedBytes: item.file.bytes,
        expectedSha256: item.file.sha256,
        signal: options.signal,
        onProgress: (done, total) => {
          const all = total || item.file.bytes;
          options.progress?.(
            all ? Math.min(0.95, done / all) : 0.1,
            `Downloading ${item.name} — ${fmtBytes(done)} / ${fmtBytes(all)}`,
          );
        },
      });
      last = null;
      break;
    } catch (exc) {
      last = exc;
      if (options.signal?.aborted) throw exc;
      log.warning(`lora ${item.id}: ${url} failed (${exc instanceof Error ? exc.message : String(exc)})`);
      if (index === urls.length - 1) {
        throw new ModelError(
          `下载 ${item.name} 失败：${exc instanceof Error ? exc.message : String(exc)}。` +
            `可以按卡片里的地址自己下，放到 ${dir} 里，文件名保持 ${item.file.name}。`,
        );
      }
    }
  }
  if (last) throw new ModelError(String(last));

  rmSync(target, { force: true });
  renameSync(partial, target);
  await ensureConfig(dir, item, options);
  writeMarker(dir, item);
  options.progress?.(1, `${item.name} ready`);
  log.info(`installed lora ${item.family}/${item.id} (${fmtBytes(item.file.bytes)})`);
  return findInstalled(item.family, item.id)!;
}

/**
 * The publisher's `adapter_config.json`, when the entry names one.
 *
 * A missing config is not a failure: the ACE loader reads rank and alpha from
 * the tensors when it cannot find the file (measured — a folder holding only
 * `adapter_model.safetensors` merged 192 tensors and rendered). The config just
 * makes the numbers match what the publisher trained with.
 */
async function ensureConfig(
  dir: string,
  item: LoraCatalogItem,
  options: LoraInstallOptions,
): Promise<void> {
  const config = item.config;
  if (!config) return;
  const target = join(dir, config.name);
  if (sizeOnDisk(target) === config.bytes) return;
  for (const url of [config.mirror, config.direct]) {
    try {
      await downloadToFile(url, target, {
        headers: { "user-agent": "audream" },
        expectedBytes: config.bytes,
        signal: options.signal,
      });
      return;
    } catch (exc) {
      log.warning(
        `lora ${item.id}: ${config.name} from ${url} failed (${exc instanceof Error ? exc.message : String(exc)})`,
      );
    }
  }
}

function writeMarker(dir: string, item: LoraCatalogItem): void {
  const marker: LoraMarker = {
    id: item.id,
    name: item.name,
    note: item.note,
    author: item.author,
    commercial: item.commercial,
    source: item.source,
    // The file says which half it touches; the catalogue only guesses.
    half: inspectHalf(join(dir, item.file.name)) ?? item.half,
    bytes: item.file.bytes,
  };
  writeFileSync(join(dir, "lora.json"), `${JSON.stringify(marker, null, 2)}\n`, "utf8");
}

/** Throw one adapter away. The files are the only copy, so nothing is restored. */
export function removeLora(family: LoraFamily, id: string): boolean {
  const dir = loraEntryDir(family, id);
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

/* ----------------------------------------------------------------- import */

/**
 * Where YuE2 Studio keeps its adapters, if that app is on this machine.
 *
 * A user who has tried the other studio already owns 1–2 GB of adapters, and
 * the two engines scan the same layout — so copying the folder across is
 * seconds instead of an afternoon of downloads. Nothing is guessed beyond a
 * folder named `YuE2 Studio` one level inside a drive root, which is where the
 * installer puts it; anything else is overridden with
 * `AUDREAM_YUE2_STUDIO=<…>/data/adapters`.
 */
let studioCache: string | null | undefined;
export function studioAdaptersDir(): string | null {
  if (studioCache !== undefined) return studioCache;
  studioCache = null;
  const explicit = process.env.AUDREAM_YUE2_STUDIO?.trim();
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  for (const drive of ["C:", "D:", "E:", "F:"]) {
    candidates.push(`${drive}\\YuE2 Studio\\data\\adapters`);
    candidates.push(`${drive}\\Program Files\\YuE2 Studio\\data\\adapters`);
    try {
      for (const child of readdirSync(`${drive}\\`, { withFileTypes: true })) {
        if (child.isDirectory()) candidates.push(`${drive}\\${child.name}\\YuE2 Studio\\data\\adapters`);
      }
    } catch {
      /* that drive letter is not there */
    }
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const count = readdirSync(candidate, { withFileTypes: true }).filter(
      (entry) => entry.isDirectory() || /\.safetensors$/i.test(entry.name),
    );
    if (count.length === 0) continue;
    studioCache = candidate;
    return studioCache;
  }
  return studioCache;
}

/** How many adapters a folder would import — for the button's label. */
export function countAdapters(dir: string): number {
  try {
    let count = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && /\.safetensors$/i.test(entry.name)) {
        count += 1;
      } else if (entry.isDirectory()) {
        const files = readdirSync(join(dir, entry.name)).filter((name) => /\.safetensors$/i.test(name));
        count += Math.max(1, files.length);
      }
    }
    return count;
  } catch {
    return 0;
  }
}

export interface LoraImportResult {
  imported: string[];
  /** Already on the shelf, same file. */
  skipped: string[];
  /** Left behind: the engine's key parser cannot read the file. */
  blocked: string[];
  bytes: number;
}

/**
 * Copy adapters from another folder into the shelf.
 *
 * A folder holding several `.safetensors` files becomes one entry per file,
 * because the engine takes the first file of a folder and nothing else — a
 * publisher who ships the AR and NAR halves apart would otherwise arrive as
 * half an adapter with no sign that the other half was ignored.
 */
export async function importLoras(
  from: string,
  options: { progress?: (fraction: number, message?: string) => void; signal?: AbortSignal } = {},
  family: LoraFamily = "yue2",
): Promise<LoraImportResult> {
  if (!existsSync(from)) throw new ModelError(`没有这个文件夹：${from}`);
  // ACE-Step's adapters are one file per adapter, named the way its loader
  // wants — a different shape from YuE2's "one file per folder, name is the
  // request key", so the walk and the naming differ rather than the shelf.
  if (family === "ace") return await importAceLoras(from, options);

  interface CopyJob {
    target: string;
    sourceDir: string;
    files: string[];
    split: boolean;
  }
  const jobs: CopyJob[] = [];
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isFile()) {
      if (!/\.safetensors$/i.test(entry.name)) continue;
      jobs.push({
        target: entry.name.replace(/\.safetensors$/i, "").replace(/[^\w.-]+/g, "-"),
        sourceDir: from,
        files: [join(from, entry.name)],
        split: false,
      });
      continue;
    }
    if (!entry.isDirectory()) continue;
    const dir = join(from, entry.name);
    const files = readdirSync(dir)
      .filter((name) => /\.safetensors$/i.test(name))
      .sort()
      .map((name) => join(dir, name));
    if (files.length === 0) continue;
    if (files.length === 1) {
      jobs.push({ target: entry.name, sourceDir: dir, files, split: false });
      continue;
    }
    for (const file of files) {
      const half = inspectHalf(file);
      const suffix = half === "nar" ? "-nar" : half === "ar" ? "-ar" : `-${basename(file).replace(/\.safetensors$/i, "")}`;
      jobs.push({ target: `${entry.name}${suffix}`, sourceDir: dir, files: [file], split: true });
    }
  }
  if (jobs.length === 0) throw new ModelError(`这个文件夹里没有适配器：${from}`);

  const result: LoraImportResult = { imported: [], skipped: [], blocked: [], bytes: 0 };
  for (const [index, job] of jobs.entries()) {
    if (options.signal?.aborted) throw new Error("cancelled");
    options.progress?.(index / jobs.length, `导入 ${job.target}`);
    // The engine scans this folder at start and silently skips anything its key
    // parser cannot read (`.lora_a` instead of `.lora_A`, for one). Copying such
    // a file would add a row that can never render, so it stays behind.
    if (!job.files.every((file) => probeAdapter(file).loadable)) {
      result.blocked.push(job.target);
      continue;
    }
    const dir = loraEntryDir("yue2", job.target);
    const existing = safetensorsIn(dir);
    if (existing && job.files.some((file) => sizeOnDisk(file) === sizeOnDisk(existing))) {
      result.skipped.push(job.target);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    for (const file of job.files) {
      copyFileSync(file, join(dir, basename(file)));
      result.bytes += sizeOnDisk(file);
    }
    // The publisher's note names the adapter and describes it; keep it so the
    // row under the picker says something better than the folder name.
    const note = readStudioNote(job.sourceDir);
    try {
      copyFileSync(join(job.sourceDir, "adapter.json"), join(dir, "adapter.json"));
    } catch {
      /* a bare file has none */
    }
    if (job.split) {
      // Both halves carry the same name in the publisher's note, so the one we
      // write has to say which half this folder is.
      const half = inspectHalf(join(dir, basename(job.files[0])));
      const marker: LoraMarker = {
        id: job.target,
        name: `${note?.name ?? job.target} · ${half === "nar" ? "音色" : "作曲"}`,
        note: note?.note ?? "",
        author: note?.author ?? null,
        commercial: "no",
        source: note?.source ?? null,
        half: half ?? "both",
        bytes: sizeOnDisk(join(dir, basename(job.files[0]))),
      };
      writeFileSync(join(dir, "lora.json"), `${JSON.stringify(marker, null, 2)}\n`, "utf8");
    }
    result.imported.push(job.target);
  }
  options.progress?.(1, importSummary(result));
  log.info(`imported ${result.imported.length} loras from ${from} (${fmtBytes(result.bytes)})`);
  return result;
}

/** The one line the job shows when the copy is over. */
export function importSummary(result: LoraImportResult): string {
  const parts = [`导入完成：${result.imported.length} 个`];
  if (result.skipped.length) parts.push(`${result.skipped.length} 个已在库里`);
  if (result.blocked.length) parts.push(`${result.blocked.length} 个引擎读不了、已跳过`);
  return parts.join("，");
}

/** The first `.safetensors` in a folder, preferring the name PEFT expects. */
function adapterWeightsIn(dir: string): string | null {
  try {
    const names = readdirSync(dir).filter((name) => /\.safetensors$/i.test(name));
    const preferred = names.find((name) => name === "adapter_model.safetensors");
    return preferred ? join(dir, preferred) : names[0] ? join(dir, names[0]) : null;
  } catch {
    return null;
  }
}

function adapterConfigIn(dir: string): string | null {
  try {
    return readdirSync(dir).includes("adapter_config.json") ? join(dir, "adapter_config.json") : null;
  } catch {
    return null;
  }
}

/**
 * Import ACE-Step adapters from a folder.
 *
 * One adapter is one file, and the loader wants it called `adapter_model.safetensors`
 * inside its folder — which is also how a downloaded repo looks, so a folder
 * picked here can be a repo's root, its `lora_ep100/` subfolder, or a pile of
 * loose `.safetensors` files. Each lands as `<data>/lora/ace/<name>/`, with the
 * publisher's `adapter_config.json` beside it when there is one.
 */
async function importAceLoras(
  from: string,
  options: { progress?: (fraction: number, message?: string) => void; signal?: AbortSignal },
): Promise<LoraImportResult> {
  interface Job {
    target: string;
    weights: string;
    config: string | null;
  }
  const clean = (name: string) => name.replace(/\.safetensors$/i, "").replace(/[^\w.-]+/g, "-");
  const jobs: Job[] = [];
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isFile()) {
      if (!/\.safetensors$/i.test(entry.name)) continue;
      jobs.push({
        target: clean(entry.name),
        weights: join(from, entry.name),
        config: adapterConfigIn(from),
      });
      continue;
    }
    if (!entry.isDirectory()) continue;
    const dir = join(from, entry.name);
    let weights = adapterWeightsIn(dir);
    let sourceDir = dir;
    if (!weights) {
      // One level deeper covers the two layouts the hub actually ships:
      // `lora_ep100/adapter_model.safetensors` and `name/adapter_model.safetensors`.
      for (const inner of readdirSync(dir, { withFileTypes: true })) {
        if (!inner.isDirectory()) continue;
        const nested = adapterWeightsIn(join(dir, inner.name));
        if (nested) {
          weights = nested;
          sourceDir = join(dir, inner.name);
          break;
        }
      }
    }
    if (!weights) continue;
    jobs.push({ target: clean(entry.name), weights, config: adapterConfigIn(sourceDir) });
  }
  if (jobs.length === 0) throw new ModelError(`这个文件夹里没有 ACE-Step 适配器：${from}`);

  const result: LoraImportResult = { imported: [], skipped: [], blocked: [], bytes: 0 };
  for (const [index, job] of jobs.entries()) {
    if (options.signal?.aborted) throw new Error("cancelled");
    options.progress?.(index / jobs.length, `导入 ${job.target}`);
    if (probeAdapter(job.weights).half === null) {
      result.blocked.push(job.target);
      continue;
    }
    const dir = loraEntryDir("ace", job.target);
    const existing = safetensorsIn(dir);
    if (existing && sizeOnDisk(existing) === sizeOnDisk(job.weights)) {
      result.skipped.push(job.target);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    copyFileSync(job.weights, join(dir, "adapter_model.safetensors"));
    result.bytes += sizeOnDisk(job.weights);
    if (job.config) {
      try {
        copyFileSync(job.config, join(dir, "adapter_config.json"));
      } catch {
        /* the weights are what matter; a missing config only changes alpha */
      }
    }
    const bytes = sizeOnDisk(join(dir, "adapter_model.safetensors"));
    const marker: LoraMarker = {
      id: job.target,
      name: job.target,
      note: "",
      author: null,
      commercial: "no",
      source: null,
      half: "both",
      bytes,
    };
    writeFileSync(join(dir, "lora.json"), `${JSON.stringify(marker, null, 2)}\n`, "utf8");
    result.imported.push(job.target);
  }
  options.progress?.(1, importSummary(result));
  log.info(`imported ${result.imported.length} ace loras from ${from} (${fmtBytes(result.bytes)})`);
  return result;
}

/* ------------------------------------------------------------- generation */

/** The request entries the native engine takes, one per mounted adapter. */
export function loraRequestEntries(
  family: LoraFamily,
  mounts: readonly LoraMountSetting[] | null | undefined,
): { name: string; scale: number }[] {
  if (!mounts?.length) return [];
  const installed = new Set(installedLoras(family).map((lora) => lora.id));
  const out: { name: string; scale: number }[] = [];
  for (const mount of mounts) {
    if (!installed.has(mount.id)) continue;
    const scale = Math.min(4, Math.max(0, mount.scale));
    if (!scale) continue;
    out.push({ name: mount.id, scale });
    if (out.length >= MAX_LORA_MOUNTS) break;
  }
  return out;
}

/**
 * The one adapter ACE-Step can take, as the path its session option wants.
 *
 * Unlike YuE2, ACE merges a single adapter into the DiT decoder while the
 * weights load — one session, one adapter, one strength. The path is the
 * adapter's folder (audio.cpp takes either a PEFT directory or a single file,
 * and the folder is what both kinds have in common).
 */
export function aceLoraSelection(
  mounts: readonly LoraMountSetting[] | null | undefined,
): { path: string; scale: number } | null {
  for (const mount of mounts ?? []) {
    const installed = findInstalled("ace", mount.id);
    if (!installed) continue;
    const scale = Math.min(4, Math.max(0, mount.scale));
    if (!scale) continue;
    return { path: installed.dir, scale };
  }
  return null;
}
