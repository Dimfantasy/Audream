/**
 * The optional ACE Music continuation weights.
 *
 * The Settings → Plugins card and the engine's `--encoder` / `--tokenizer`
 * arguments have to agree on one folder and two file names; keeping them here
 * stops the plugin download and the engine launch from drifting apart.
 */

export const ACEMUSIC_CONTINUE_PLUGIN_ID = "acemusic-continue";
/** `<models>/acemusic-continue/` — the plugin's own folder, beside `acemusic-native/`. */
export const ACEMUSIC_CONTINUE_FOLDER = "acemusic-continue";

export const ACEMUSIC_CONTINUE_ENCODER = {
  name: "ACE-Music-V1-Flash-encoder-BF16.gguf",
  bytes: 156_435_712,
  sha256: "6b9ce278d87252c90d6d9e9a575f71261308490a9bba4a35f9cc76c469321263",
} as const;

export const ACEMUSIC_CONTINUE_TOKENIZER = {
  name: "ACE-Music-V1-Flash-tokenizer-F32.gguf",
  bytes: 284_742_784,
  sha256: "4582010004cb36e02556042fce51c5e24f4f0c17f3b1786715b32f0a6407a8f8",
} as const;
