# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims
to follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.8.0] - 2026-12-31

### Added
- **ACE Music can extend a song with its own music codes.** The Settings → Plugins page has a new Music continuation & restyle (ACE Music only) card that downloads the VAE encoder and the LM audio tokenizer (441 MB, from the ModelScope `catterda/ACE-Music-V1-Flash-GGUF` repository) and starts the engine with `--encoder` / `--tokenizer`. With them, Extend on an ACE Music take uses the engine's native continuation (`source_tokens` plus the source latents): the original audio is kept as the opening, the language model writes on from its music codes, and the extended take saves the combined codes so it stays replayable. Imported takes and takes without saved codes are read through the encoder and tokenizer instead. Without the weights (or on the old engine) the request explains where to install them from Settings → Plugins.
- **ACE Music can write a score without rendering a song.** The score card's Compose a score button now appears for ACE Music as well: the v2 engine (`music: false` with a score requested) writes the plan and the ABC score, then stops before any music codes or audio. Preview and edit the score first, then render. The workbench's length, BPM, key and metre constrain the score when set; the model picks the length when auto duration is on.
- **Restyle in a new style is one action for any library music.** The song menu, detail page and Studio's timeline clip menu now offer one entry; the selected model decides the route: ACE-Step re-sings the take from its audio, ACE Music re-renders it from its music codes with a new style prompt and lyrics (the language model is not run). Switching between those two families in the composer moves the same edit to the other implementation instead of dropping it. ACE Music takes use their saved codes; imports and other engines' takes are read through the encoder and tokenizer from the Music continuation & restyle plugin. The result is a new take marked restyled beside the source.

### Changed
- **ACE Music writes an arrangement plan without rendering anything.** The plan card's Write a plan button now uses the engine's native `music: false` stage: the language model writes the plan and stops there, with no probe render of music codes or audio, and the workbench's length goes straight into the request. Measured here: a plan for a 12 s song came back in 3.6 s with the engine already resident.

## [0.7.4] - 2026-12-16

### Added
- **A generated song's melody lines can be edited as Patterns.** ACE Music and YuE2 keep the ABC score they composed: the Vocal and Ins melody lines, their `% intro` / `% interlude` sections and the chord symbols. A song with a score now opens in the Music workbench's new Patterns tab: the channel rack shows each voice and each `V:` block as one pattern, and the piano roll edits one pattern at a time, stopping at that pattern's end. Preview loops the selected pattern through the built-in keys, so a note edit can be checked before spending a render; while it loops, an amber playhead sweeps the roll so the current position is visible. Save writes only the edited blocks back into the ABC — the header, the other blocks and the chords stay — and leaves the audio alone; a changed score also drops the take's saved ACE music codes, so "Same arrangement" cannot silently ignore the edit. Regenerate carries the new score into Generate for a full re-render. Drums, bass and every other part are not in the score and stay audio; imported audio has no notes to split. Reading and writing ABC moved into `app/src/lib/abc.ts` and `score-patterns.ts`.
- **The Music workbench edits a clip in one dock under the timeline.** Patterns, Piano & keys, Audio, Mix and Split are tabs of one editor that follows the selection: a MIDI take opens its notes, a generated song opens its patterns, an import opens audio. Import music sits in the guide bar, effects audition in the Mixer tab, and an empty workbench points at import or generation instead of a blank roll. The grip on the dock's top edge drags it taller or shorter (double-click resets it), and the timeline keeps the room it needs. The timeline stays the arrangement.

### Fixed
- **Whole-bar rests in a music score no longer shorten the timeline.** The score reader treated `Z` and `Z4` as a sixteenth-note rest, so every note after a `Z` bar started early; it now measures them from the `M:` metre, and a tie written over a chord keeps every pitch of the chord. The same reader backs the MIDI export, "load into MIDI panel" and the new Pattern editor.
- **A Library row now pauses the take it started.** Clicking a sound's tile or row played it in the bottom player, but a second click played it again: the row was marked by what the dock held rather than by what was actually running, and its play button never became a pause. The tile and row now toggle the sound that is really playing, the hover icon and the row's beak follow real playback, and the bottom player's shared state is no longer re-claimed while the dock is already playing; the title still opens Details and starts the take.
- **The piano roll's note audition and the Pattern preview now sound.** Both scheduled a note at time 0 on the AudioContext's clock; once the context had been running, the release landed before the attack and the note came out silent. They now schedule on the current clock, and the preview still loops the selected pattern's unsaved notes with the built-in keys.

## [0.7.3] - 2026-12-15

### Added
- **ACE Music V1 Flash's engine and weights can be downloaded in the app.** Settings → Models & Engines → Engine models has a new acemusic.cpp card with Vulkan and CUDA 13 builds; each installs under `tools/acemusic-cpp/builds/<id>` and is checked against the release's SHA256SUMS. ACE Music V1 Flash is now one of the music models: four precision bundles (BF16 / Q8_0 / Q6_K / Q5_K_M), each = language model + DiT + F32 decoder + audio encoder + transcriber, fetched from the ModelScope mirror (`catterda/ACE-Music-V1-Flash-GGUF`) with Hugging Face as the fallback and every file checked against its size and SHA-256. An undownloaded row stays in Available and moves to Downloaded only once a complete precision bundle is present; the normal delete dialog removes one precision at a time and leaves shared components in use by the other precisions. The chosen precision is remembered. The engine and weights are now wired into the music workbench — see the next entry.
- **ACE Music V1 Flash can generate songs now.** It appears in the Music model picker once acemusic.cpp and a complete precision bundle are on disk, picks CUDA 13 when the driver can load it (Vulkan otherwise), and runs on 127.0.0.1 with the precision chosen on the model page (Q8_0 default; BF16 tested). The workbench keeps the same ordering as YuE2 — style → lyrics → arrangement plan → score (ABC) → length → more settings — with quantity unchanged at the bottom. BPM, key and metre from the style-elements row are sent as real request fields, not just prose; auto length leaves the length to the plan; sampler (ab3 / euler), steps, seed and lm_seed sit under More settings. ACE Music's plan is stored on the take and shown as Arrangement plan in its details. The score block offers Write a score / No score, the existing editor and .abc import, and reading a score from audio through ACE's own transcriber; there is no standalone Compose-a-score button because the engine has no score-only route. A batch fixes one lm_seed and carries the first plan into the rest, so quantity means one arrangement in several performances. Measured here: RTX 5070 Ti, BF16, a 12 s song in 12.7 s through /api/generate into the library (48 kHz stereo, plan and score returned); transcribing an 11.9 s take took 4 s. Failed jobs now carry the tail of the engine's stderr because /job has no error field.
- **A song can be rebuilt from its own arrangement, and ACE Music can write a plan before it sings.** Every song made by a music model now has Regenerate in its More menu: it opens the Music workbench on the model (and engine) that made the take with its style prompt, plan, score and lyrics already filled in; a take with no score opens in No score mode. A local import has no generating model to return to, so it has no such action. The form's old Use the last score button is gone. ACE Music's arrangement plan card has its own Write a plan button, which asks the engine for the plan without rendering the song and saves no audio; the plan in a take's details can be copied. ACE Music can also run from an empty Styles box when a plan or a score is present: the plan's caption (or a default description for a score-only request) supplies the caption the engine requires. Both seed rows now use the same lock: unlocked leaves the seed out of the request so every run rolls a new one, locked pins the value; YuE2's melody seed follows the same rule. New route: `POST /api/music/plan`.
- **ACE Music's three language-model sampling stages can be tuned.** More settings now has a folded Sampling fine-tune group for the plan, score and music-code stages, each with temperature, top_p, top_k, repetition penalty and penalty window. Empty boxes keep the engine's release defaults (shown as placeholders); values outside the engine's accepted ranges are clamped. The workbench sends these as the engine's own `plan_sampling` / `abc_sampling` / `music_sampling` objects, and Reset clears all three back to the defaults.
- **ACE Music takes can be re-rendered from their saved music codes.** Generation now stores `music_tokens`, the arrangement seed (`lm_seed`) and the sampler beside the take. The More menu gets Same arrangement, new performance for those takes: the workbench opens with the style, lyrics, plan, score, seed, steps and sampler, and changing seed, steps or sampler re-renders from the saved codes without running the language model. Changing the style, lyrics, plan, score, arrangement seed, length or sampling drops the replay and falls back to a full generation. The server re-checks the model, engine and those content fields before using the codes, so a stale state cannot silently render another song. Takes without saved codes (older ACE takes and local imports) keep only Regenerate. Measured: a 1 s ACE replay took 1.05 s here.

### Changed
- **The audio.cpp engine page's download details are folded away.** The release links, accelerator prefix, package list, manual-install folder paths and engine directory now sit behind a Download links and manual install toggle, closed by default. The engine row, its status and version, and the line listing versions already in the engine directory stay visible.
- **Agents and the docs caught up with ACE Music.** `audream.generate` now accepts `melody_seed`, `plan` and `replay_sound_id`, `audream.get_sound` returns `lyrics`, `engine`, `melody_seed`, `sampler` and `replayable` so a take can be replayed, and `audream.transcribe_score` can pick the ACE Music transcriber. The unused dedicated ACE weights routes and their frontend hooks are gone — the model row is the one download/delete path. `docs/MCP.md` and `docs/API.md` list the new fields and routes, and ACE Music's new server messages have Chinese/English entries.

### Fixed
- **The YuE2 and acemusic.cpp engine buttons check the newest release before downloading.** Clicking 检查更新 now asks GitHub fresh instead of trusting the ten-minute card cache; a build already on the latest tag is left alone and says so, and the same check runs before a first download. This also fixes installed YuE2 builds that showed "已安装 / 更新" forever: an `installed.json` written with a UTF-8 BOM was silently unreadable, so its version was never recognised. Those builds now report v3 and are not downloaded again.
- **ACE Music weights can be deleted while its engine is running.** Deleting from the model row now stops acemusic.cpp and waits for it to close the GGUF files; if anything is still in use, the delete fails with an error instead of a success toast. Pausing a download keeps the `.part` (and resuming continues it), cancelling during a retry wait is noticed, and two download paths cannot write the same file at once.
- **An ACE Music replay cannot quietly become another length or arrangement.** The server now checks the saved take's duration along with the style, lyrics, plan, score and arrangement seed, keeps a replay on the take's own length even if Auto is requested, and does not apply a different tempo/key/metre override to saved music codes. A batch replay no longer rolls a fresh `lm_seed` into the take.
- **A saved precision that was never downloaded no longer disables an installed one.** The engine falls back to the most precise complete bundle, matching what the model row reports as in use. Concurrent first requests wait for one engine start instead of killing each other's child, and the idle auto-unload now stops acemusic.cpp and yue2.cpp as well, releasing their VRAM after the idle period.
- **The acemusic.cpp installer no longer trusts a checksum fetched through the accelerator.** The archive's SHA256SUMS is read from GitHub directly (or GitHub's own asset digest is used); a manifest served by the same third-party proxy that supplied the zip is not accepted as proof. Staging directories are random and the cached release listing is re-validated before use.
- **The workbench now sends the engine it shows.** Engine selection resolves against what the model offers and what is installed; "No score" no longer counts a hidden score as content; Retry resends the original plan/score/replay, Reuse clears the previous take's plan/seed/replay, Replay and Regenerate survive entering Music from another workbench, and installing acemusic.cpp refreshes the model list so the model stops looking unavailable. A failed engine install now keeps its error on screen.

## [0.7.2] - 2026-12-09

### Added
- **A download can be FLAC.** Settings → General → Output format has a third choice: lossless, and much smaller than the WAV on disk. Measured on a 2:18 take at 192 kHz / 24-bit, 159.1 MB as WAV came out 70.0 MB as FLAC — 44% of the size — and decoding it back gave PCM with the same checksum as the source, sample for sample. MP3 is still there for size (3.3 MB for the same take, lossy). Like MP3, FLAC is written by ffmpeg at download time, so a machine without ffmpeg gets the WAV back and the app says so instead of handing over a file with the wrong extension. The library itself still stores WAV: playback, waveforms and the studio's mix read those bytes directly, which is a separate and much larger change.
- **The Agents page lost two things it did not need, and its call log no longer grows forever.** The "Want MCP calls in Jaeger, Honeycomb or another OTLP backend?" banner is gone: the collector setting lives on another page, and this one already shows whether anything is being exported, so the box was standing in the middle pointing the way. "Install all skills" is gone with its client picker — all it did was copy the same few files into a client's skills directory, which that client then has to re-read anyway, and next to an agent that already works it read as a missing step; the one-line `audream skills install` is what that button actually did. In the call list, the argument summary is cut at 120 characters (the whole text stays in the hover title and in the expanded row) and a long client name truncates instead of stretching the card past the page. The log keeps five days now, on top of the existing 5000-row cap, and an app left open prunes once an hour rather than only at startup.
- **A song's words can be rewritten.** YingMusic-Singer-Plus (audio.cpp) is new: give it an isolated vocal as the melody, new lyrics, and a reference voice, and it sings the new words on the same melody. It lives where the other conversions do — 音色库 → 转换音色: pick the model, the vocal on the left, the voice on the right, then type the new words underneath, plus what the reference clip itself sings (this family refuses to run without that, so it is marked required). All three precisions are installed — Q8 1.46 GB, F16 1.74 GB, ORIG 2.3 GB — and switchable on the models page. Measured on this machine, from weights converted here out of the upstream safetensors (the files came out at exactly the published sizes): a 12 s vocal re-sung in 3 s at 44.1 kHz stereo, with the melody landing 0.00 semitone off the source across 760 frames, in both English and Chinese. Two things worth knowing: only the vocal comes out (separate the backing and mix it back yourself), and the licence is CC BY 4.0 for the model while the bundled Stable Audio codec carries Stability's community licence, which has commercial conditions.
- **It can sing your words on a song's melody now.** SoulX-Singer's singing synthesis (SVS) is wired up: pick SoulX-Singer singing synthesis in 转换音色, the song to borrow the melody from on the left with the stretch you want drawn on the waveform, the voice on the right, and the new words underneath. The words can be Chinese or English, and one line may mix them: Chinese becomes pinyin plus a tone (`zh_ci3`), English becomes ARPAbet with its stress (`en_AH0`) out of the CMU pronouncing dictionary — both are in the model's own phone set. Cantonese is in that phone set too (`yue_` Jyutping) but there is no dictionary for it here, so it is not offered. The melody is read off the stretch's own score (SheetSage2) and the phonemes are laid on the notes. Measured here: a 4.37 s Chinese line over 9 notes rendered in 1 s with every note within 8 cents of the pitch asked for; an English line (`hello world`, 8 phonemes on the same 8 notes) within 33 cents on every note, at the score's own length (4.10 s); and a 12 s stretch went through the app's own job path and landed as a 9.4 s take. One measured limit: with the melody read up at D6 (about 1.2 kHz) the English take comes out as breathy noise, while the same notes in Chinese sing cleanly and the same English at `pitch_shift=-12` sings cleanly too — this model's English sits lower than its Chinese, so the very top of the range is not there yet. Output is 24 kHz mono vocals, no backing.
- **Both singing models' weights can be downloaded from the plugins page too.** They used to be reachable only from the models page, while the plugins page is where weights are installed. Two cards were added: SoulX-Singer · singing synthesis (Q8 1.09 GB / F16 1.43 GB) and YingMusic-Singer-Plus · rewriting the words (Q8 1.46 GB / F16 1.74 GB / ORIG 2.34 GB), one row per precision, each downloaded and deleted on its own. YingMusic's three files now come from the ModelScope mirror published for them (`catterda/YingMusic-Singer-Plus-GGUF`) with the Hugging Face bundle kept as the fallback, and every download is checked against its sha256 — a 1.54 GB one landed byte-exact in testing.

### Fixed
- **Stepping to another page no longer empties a box you were typing in.** On 转换音色 the 新歌词 and 目标音色的原词 boxes came back blank: the page did keep a memo of its state, but the effect that wrote it had neither field in its dependency list, so what it remembered was always the previous render's empty value. The same sweep turned up the character editor's name and persona, the voice-design name and description, and the search boxes on the Library and studio pages — all kept for the life of the window now, so leaving to check something and coming back finds your own words where you left them. Text inside a dialog still goes when the dialog closes, which is what a dialog is for, and restarting the app is still a clean start.

## [0.7.1] - 2026-12-09

**A substantial update.**

### Added
- **New conversion models, and the panel they run in.** 转换音色 became a page of its own: source on the left, target voice on the right, the model and its knobs in the middle, and every result of the visit underneath — and each result is an ordinary library row (its project button, its download, a delete button in the row itself, renameable), so nothing has to be filed or thrown away somewhere else. The source is a waveform you can drag a selection on, and only that stretch is converted; a long take is several conversions, cut by the server at the ranges the page drew, and each result carries its stretch in its name and its row. The knobs come from what the model declares and only the ones you changed are sent; leaving to listen to something and coming back keeps the source, the voice, the knobs and the results. SoulX-Singer is new — a singing voice conversion model; measured here, 12 seconds of material converted in 4.1 s of wall time and 2:18 in 33 s, with the melody landing within 0.4 semitone. It sits in 设置 → 插件 beside Seed-VC, one row per precision (Q8_0 / F16, downloaded and deleted separately), from the ModelScope mirror — 38 MB/s here against roughly 50 KB/s from the Hugging Face Xet store, with HF as the fallback. Seed-VC also gained a 音高 choice: keep the melody, or move it into the target voice's range — 7.62 semitones apart on the same material, so anything already sung wants the first. RVC is gone from the app: it does not take a reference clip at all, only a community `.pth` voice pack, and those packs are unauthorised clones of real people and characters. **A word on quality: what comes out is serviceable rather than impressive — use your judgement, and give it a reference clip of someone actually singing in tune; a spoken clip as the reference sounds noticeably worse.**
- **The music builder has an 音频分离 panel.** Splitting a clip was only reachable from its context menu; the gesture people actually make — take a song apart, hear the vocal alone, put the backing under a re-voiced take — starts from the arrangement, so it is a panel now: pick the audio, pick what to keep (人声 + 伴奏 / 只人声 / 每轨分开), pick the separator, run. Two sources, both gestures rather than another list to search: a clip is split in place (same code path as the menu item, and the same undo covers it), and any sound dragged out of the Library pane onto the panel is split onto new lanes at the playhead, with the sound left where it is. Stems are left out of the clip list — they have already been taken apart, and in a story built from stems they were the only thing on offer — and there is deliberately no copy of the library inside the panel, because it is right there and a second list of it would be a second thing to keep in step with what the pane is showing. Music builder only; the script builder has no arrangement to split.
- **A voice can be cut out of a song, for singing.** Voice creation is now two shelves: speech cloning on top (clone, design, import), singing below. The singing door takes a song from the library, separates the vocal with HTDemucs and shows that whole vocal track; Auto-pick takes the fullest thirty seconds, or you drag a stretch yourself, play it, and save it. What is saved is an ordinary voice with `purpose: "singing"` — the same reference clip every model already reads — so a voice-conversion model can be pointed at it, and the Lab marks it 唱歌 and lists it first among conversion targets. It is kept out of the read-these-lines surfaces instead of failing in them: a singing voice has a clip and no text-to-speech model. Leaving the page mid-separation no longer resets it — the job keeps running on the server, and coming back restores the song, the job, the vocal track and the selection you had dragged. A vocal track can also be imported outright (a stem from another tool, a dry take) instead of separated here; the song you picked can be played before separating, so an instrumental is not cut by mistake; and every voice card carries two badges — 语音 or 唱歌, then 克隆 / 创作 / 导入 / 内置 — with the Lab's tabs following the same split.
- **MiniMax Music 3's two remaining sampler knobs are on screen.** `ar_guidance_scale` steers the autoregressive stage — the one that turns a caption and lyrics into audio codes — so it is the control that decides how literally a written arrangement is followed, and `top_k` decides how far each step may wander from the likeliest codes. Both sit in More settings beside steps and guidance, taken from the loader's own declaration, so a model whose loader does not declare them is unchanged.
- **A MiniMax Music 3 caption can be written in the three sections the model recommends.** Its model card asks for a structured caption — the global facts, the singing, then how the arrangement moves — because what the model works from is what changes, and when: one pile of adjectives cannot say "the bass enters after the intro". The Styles box has a Simple / Structured switch for that model only. Structured shows the three sections, and what is sent is still one caption string, so the request and every other model are untouched. Switching a caption that was written as one block moves it into Global Metadata rather than dropping it, and switching back leaves the whole caption in the single box. A take made this way is named after what it says, not after the "Global Metadata" label the caption starts with.

### Fixed
- **A music take stays music: stems and re-voiced songs are filed where they were made.** A sound used to be shelved by the category of the model that produced it, which is right for a generated take and wrong for everything derived from one. A separator's category is "utility", so every stem sat on no shelf at all — findable in the unfiltered library and in a workspace's own list, absent from Music — and every conversion model is "voice", so a re-voiced song was filed under Text to Speech. A derived sound now states the shelf of what it came from, walking up as many hops as it takes (a take re-voiced from a stem belongs to the song), and the library backfills what was already written the next time it opens. Stems and re-voiced songs are on the Music shelf and in the music builder's Library tab; they are no longer in Text to Speech. The category a sound states also wins over its model's, so one take is never listed on two shelves. The same rule files the pieces of a split under the project the song is filed under, and a row in the studio's own Library pane now carries the project button the Library page has — so a split run from there can be put where you were working.
- **The Library pane's Project filter narrows the list.** Picking a project closed the menu and changed nothing. The cause was the studio canvas: a menu is portaled to the page's own body, but React still bubbles its events through the component tree, so a press on a menu item reached the canvas's pan handler, was captured as a canvas press, and the item never saw its own click — the same shape of failure as any dialog opened over the canvas. The canvas now only pans on a press that landed inside it.
- **A studio remembers how you left it.** Panels open, which of the left column's tabs is in front, how wide the two columns are, which lane the rack is on, and the Library pane's own filters and project all lived in component state, so stepping out to listen to something or look it up and coming back reset the arrangement to the builder's defaults — which reads as the work being forgotten. It is remembered per story for as long as the tab is open; reloading the app is still a fresh start, and another story is another view.
- **A take's 发送到 menu is gone.** It offered to add a take to a story, open it in the studio, and make a voice from it; the first two repeated what the studio already does from its own Library pane, and a menu that lists stories by name is one more place to pick the wrong one — and one more list to keep in step with a shelf that grows. 用它制作声音 was the only entry about *this* take, so it is a menu item in its own right now. Opening a split on a timeline went with it: laying stems out on lanes is the 音频分离 panel's job, from the place that arranges them.
## [0.6.13] - 2026-12-08

### Fixed
- **Hot update — this version is rebuilt for two serious defects.** The player could show "playing" with no sound behind it, and a take's details transport could stop responding altogether; a tag that had just been saved stayed invisible until the panel was reopened. The six entries below are what each of those came from.
- **A tag appears on the take the moment it is saved.** The details panel drew that row from the list row it was opened with, which nothing refreshes, so a new tag only showed up after the panel was closed and reopened, or the page was left and re-entered. The row now draws the freshest copy of the take and shows the tag while the save is still in flight.
- **The play button on a take's page always starts the clip.** Pausing and pressing it again only flipped the icon and left the sound stopped: the button read the shared "this is playing" flag instead of its own player, and that flag could survive a playback that never started. A clip that had run to its end had nowhere to play from either, so the button looked dead there too. The transport now asks its own element, replays a clip that is at its end, a player is no longer rebuilt when the take is refetched (a tag save, a favourite, a focus refresh), and a stop releases the shared flag.
- **A take's details play the take itself.** The detail waveform's player was losing its media source outright: swapping in the finer waveform aborted the in-flight load inside WaveSurfer, so the element had no source at all. Its transport then showed "pause" while nothing was audible, a play at the end of the clip did nothing, and as soon as the bottom player moved to another track the details button was dead for good. The player is no longer reconfigured behind its back; a playhead is only mirrored onto the take it was measured on; a paused element releases the claim it held, so a clip can no longer be "playing" with no sound behind it.
- **Switching away from a take and back starts it over.** The bottom player reopened every take at the top while the details view kept its own playhead, so the two disagreed and pressing play there snapped to the old spot. A take that stopped being audible now starts from the beginning in both views; pausing and resuming the take you are still on continues where it stopped.
- **Pausing no longer sends the playhead to an old position.** A view that is only mirroring another player's take was still announcing its own last position — sixty times a second — so wherever its element happened to sit was written back into the shared position, as if the sound were there; a seek from the last time the waveform was clicked could be replayed the moment the transport stopped mirroring. Either one dragged both timelines to a spot the audio had long left, and playing from there took the sound with it. Only the player actually making the sound announces a position now, every view consumes a seek once, and the details view publishes a few times a second instead of every frame.
- **A selection plays from its own start, wherever the playhead is.** Pressing play walked back to the last place the waveform was clicked — a seek request is a command, and it was being replayed every time the transport became audible — so a selection drawn behind the playhead started nowhere near it, and a selection around it started from the pointer instead of its beginning. Each seek is now carried out once, the selection is entered by an explicit jump to its start, and the preview stops at its end instead of running on into the rest of the clip.

## [0.6.12] - 2026-12-08

### Added
- **A library's rows can be picked and acted on in batches.** A Select toggle turns each row into a checkbox, and the bar above the list favourites, moves or deletes everything picked at once.
- **The generation details show the step count and the take's own tags.** The engine line is gone — which engine ran a take is on the model badge above — and the step count takes its place, a dash when the take never recorded one. Under the facts, a tag row adds and removes the tags the take carries; the Library's tag menu follows it, because it counts the same rows.

### Fixed
- **The tag menu counts the page it is drawn on, so its numbers are true.** It used to count the whole library while the list under it was one shelf: a shelf with none of those takes offered "sweep · 11", and picking it emptied the page.

### Changed
- **The library's header stays put while the list scrolls, and the list pages itself.** Title, count, kind tabs, filters and the batch bar are one block pinned to the top of the panel, so the filters that decide what "all" means are reachable from anywhere in the list. Each page is 200 rows and the next one arrives when the bottom comes into view — no button to press, and nothing swapped out under the pointer.
- **A window can no longer shrink into the phone layout.** Below 840 px the page lays out for a phone — a rail with one create entry, the composer over the list — which is not a mode a desktop window should enter. The window now stops at 900 × 560; the floor sits above 840 rather than at it, so a 1366-wide screen at 150% scaling still fits.
- **The prompt box's example follows the model's kind.** A music model no longer opens on a door slam; a sound-effects model still does.
- **Settings → Updates has a report form.** Feedback or a suggestion, one sentence, and submit: the report goes to the maintainer's group chat. The contact line is optional, and so is the diagnostics block — version, GPU, models, the last 60 log lines — which can be read before it is sent and whose account paths are masked to `%USERPROFILE%`. Submitting needs a connection; a machine with no network can copy the text instead.
- **New and extended API surface.** `GET /api/sounds` takes `min_duration`, `max_duration` and `local`; `GET /api/tags` takes the same filters as the list, so its counts match what selecting a tag would show; `POST /api/feedback` is new.


## [0.6.11] - 2026-12-08

### Added
- **A take can be continued, re-sung or repainted with no prompt at all.** An edit already has its subject — the sound it was given — so the style box is optional there, and the composer says so instead of leaving the button greyed out. Measured on one bright, bassless phrase, the blank caption was the take that stayed on the source's key; a written one pulled ACE-Step a whole tone away and added 27 dB of bass the source never had. A score or a lyric sheet counts the same way: with either one, the prompt may stay empty.

### Fixed
- **ACE-Step's key and tempo are read out of the prompt on every path, not just in the composer.** Typing "A minor, 80 BPM" in the app had always filled the engine's own `keyscale`/`bpm` fields, and nothing else did: the identical prompt sent over HTTP, by an agent, or through an external endpoint reached the sampler as prose and the model picked its own key. Measured: with the key only in the text, 79% of that take's pitch energy landed in F# major's classes; with the fields filled in, 94% stayed in A minor. The parse now lives on the server and is shared with the endpoint templates; an explicit request option still wins.
- **A request whose only content the model cannot use is refused, not rendered.** A lyric sheet sent to an effects model, or a score sent to ACE-Step, used to pass validation and then reach the engine with an empty caption — the take came back, and nothing about it said the request was the wrong shape. It now names the model and what it cannot read.
- **Leftover words can no longer submit an empty request.** The new "content instead of a prompt" rule checks the model it is going to: lyrics count only for a family that sings, a score only for the engine that reads one, so a music draft left in the composer does not unlock an empty read on the speech page.

### Changed
- **Agents can write and read a score, not just consume one.** `audream.generate` takes `engine`, `score`, `cot`, `request_options` and a `harmony` plan; `audream.draft_score` composes an ABC score without rendering, `audream.transcribe_score` writes one down from a library sound, and a generated sound's result now carries its score back. It matters because the style text only suggests a key — asked for D minor at 70 BPM, the engine wrote G minor at 72 — while the score's `K:` line decides it.

## [0.6.10] - 2026-12-07

### Added
- **The caches and finished installers can be cleared from Settings.** 设置 → 常规 → 存储 shows how much is sitting there and clears it when asked: the waveform and preview caches, and the installers of versions already on disk. A transfer still running, or an installer for a newer version, is left alone; takes, models and settings are not touched.

### Fixed
- **Installing over an install no longer leaves the previous build's page files behind.** Every build names its chunks by content hash, so an in-place update kept the old ones beside the new ones — a few MB per update that nothing references. A build now ships a list of the page files it needs, and the installer deletes everything else *after* the new files are in place, so an interrupted install still leaves a working page.
- **An instrumental's automatic length is a length now, not a leftover.** With no lyrics there is nothing to estimate from, so ACE-Step was left to plan and returned a nine-second phrase while MiniMax fell back to its 20-second default — a first listen to either reads as a broken render rather than a short piece. The catalogue now names an instrumental default (90 s for both ACE-Step and MiniMax), auto uses that number for a wordless request, and it is shown beside the Auto/Fixed switch instead of being invisible. Lyrics are unaffected, and a family that plans its own length from a score is left alone.
- **A silent engine no longer reads as a broken network.** When the local audio.cpp server took a request and never answered, the five-minute fetch timeout was reported as "the server could not reach huggingface.co" with "no bytes were downloaded" — advice that sends you to your VPN while the real cause is a model bigger than the card (MiniMax Music 3 at BF16 is about 29 GB of weights on a 16 GB card). A failure is now read by what was running: a download keeps the network wording, a render that never started says the engine went quiet and points at the precision picker.

## [0.6.9] - 2026-12-07

### Added
- **A package model can run a mix of precisions, one part at a time.** MiniMax Music 3's language model, flow transformer and rhythm decoder each take their own quantisation; the parts are hard-linked into the folder the loader opens, so switching costs no extra disk and no part is downloaded twice.
- **yue2.cpp's weight package can be deleted.** It sits outside the model's own weights, so the delete action never reached it and 7 GB had no way out.

### Fixed
- **Deleting a model now frees the space it says it frees.** A per-part download and the assembled `mix` folder were left behind, and that folder holds a hard link of every part — "delete all" left about 38 GB on disk.
- **Cancel stops and clears a part download.** Leftover partial files used to make the next download resume from them, so cancel looked exactly like pause; "paused" now only appears for a transfer the queue still holds.
- **A precision preset keeps the single-option parts.** Clicking Q8_0 saved only three of five components, which quietly switched the mix off while the row still looked right.
- **The update page shows the new version once, and keeps the history.** A check that found a newer version listed it a second time under the changelog, and pressing the check button replaced the page's whole answer — the check's reply carries no changelog — so the version list disappeared until a reload.
- **The upgrade check runs again.** Its script had no BOM (Windows PowerShell 5.1 refused to parse it), died on a merge-base it can never find, and reported the installed yue2.cpp engine as missing.
- **The engine page stops offering an update to the build it already has.** The bundled yue2.cpp engine was rebuilt from the v2 release, but its metadata still said v1, so every install was told a newer engine existed and would have downloaded the same binaries again.

### Changed
- **The model list has one source.** The installer's seed is the only copy the app reads; a build now fails if the mirror in `patches` has drifted from it, instead of the two quietly disagreeing.
- **The upgrade check compares the model list field by field**, not just the ids, so "same id, different entry" no longer passes.
- **Every PowerShell script is checked for its encoding at build time** — non-ASCII text without a BOM breaks 5.1's parser.
- **A held note in the score preview no longer gets cut off.** The piano sprite keeps six seconds per note instead of three, so a whole note at a slow tempo rings out instead of stopping mid-decay; the file doubles in size.

## [0.6.8] - 2026-12-06

### Added
- **The update page shows what each release changed.** Five versions, one row each; the history travels with the release, in both languages.
- **Scoring and the chord plan come with the new yue2 engine.** It composes against a chord plan and audio codes: 纯音乐 writes its score before rendering, `Read a score from audio` reads any music take back into the score box, and the plan offers 卡农进行, 六十年代 and 爵士收尾 with three strengths and an option to follow the lyrics' sections.
- **The audio-codes stage has its controls.** Temperature, top-p, top-k, repetition penalty, penalty window and minimum tokens; that penalty is the one that quiets a looping instrumental.

### Changed
- **The performance card is more responsive.** It no longer shows minutes-old numbers as if they were live: five seconds without an answer and it dims and says so.
- **An update is one zip.** The app unpacks the release asset and runs the setup inside it, so a release no longer carries the exe beside the zip.

### Fixed
- **One take no longer piles up whole-clip scores.** A second read asks first, and replacing it leaves the section scores alone.
- **A full score list asks which one to drop.** With three read scores kept, asking for another lists them so one can be dropped and the read continue — the panel's button no longer just goes grey.
- **A locked seed pins the takes** — seed, seed + 1, seed + 2 — instead of drawing a new number each run.
- **「已是最新版本」 closes its bracket.**

## [0.6.7] - 2026-12-05

### Added
- **Another app's models can be connected in place.** `Connect local model` now recognises loose weight files by name — the precision suffix (`bf16`/`f16`/`q8_0`) does not matter — and runs the engine on that exact file, so a model downloaded elsewhere is not fetched a second time.

### Fixed
- **The waveform no longer downloads the audio to draw itself.** The first frame comes from the peaks the library already carries, the detail view uses a 2048-point waveform the server measures once per take, and deleting the take deletes its cache.
- **Errors follow the interface's language.** A failure the app does not recognise gets a sentence it can translate, with the engine's own words one click down under Details; twenty-eight more server messages have Chinese entries, and English mode still shows the original text.
- **Switching models starts clean.** A model change used to carry the previous family's parameters — a delivery instruction, an emotion — onto the next model; they now reset with it.
- **A page whose code is still loading shows a skeleton** instead of an empty frame, so a slow page no longer looks like a page with nothing on it.
- **A folder with no recognisable model says why**, instead of opening an empty dialog.
- **An extended yue2 take inherits the score it was extended from**, labelled as continuing the original.

## [0.6.6] - 2026-12-04

### Changed
- **0.6.6 is the version the app updated itself into.** 0.6.5 shipped the update check, so this release exists to be found by it: the manifest through the mirror, the sha256 and size check, the backup into `data\versions`, the install from a script outside the app's own process tree, and the relaunch, all exercised on a real install rather than a fixture.

### Fixed
- **「已是最新版本」 closes its bracket.** The update page's line was translated by a catalogue entry that stopped at the opening parenthesis, so the version and the closing one came through as `（0.6.5).` — half Chinese punctuation, half ASCII. The whole sentence is one runtime rule now (`已是最新版本（$1）。`), which also stops it being pinned to one version number.

## [0.6.5] - 2026-12-04

### Added
- **The app updates itself from this repository, through a mirror, and can go back.** The open-source build had no release feed: the daily check asked an endpoint that does not answer, so the page could only ever say "not available". `设置 → 更新` now names `Dimfantasy/Audream` and reads that repository's `latest.json`, through `ghfast.top` and `gh-proxy.com` first and GitHub last — the same order the engine downloads use, because GitHub itself was unreachable from here while the first mirror measured 145 KB/s. A newer version is a choice, not a popup: **智能体帮我迁移** copies a prompt naming the compare diff and the backup folder, **更新** downloads it, **取消** leaves the machine alone. The download resumes, checks the sha256 and size the manifest carries, and installs from a script outside the app's own process tree (Task Scheduler), because an installer started by the process it is replacing is killed halfway through. Before that it copies `app\` and `Audream.exe` into `data\versions\<stamp>` — the same backup the installer's own hook makes, two kept — and **恢复** puts one back, program only: `data\` is never touched, and a database the newer build migrated is not downgraded with it.
- **纯音乐 mounts the instrumental adapter, when it is on disk.** Silencing the score's `V: Vocal` voice made an instrumental but not an instrumental *composition*: the accompaniment the model wrote under a melody that is no longer there repeats one figure, which is what "纯音乐听起来很空、一个旋律反复" is. The Mothersuperior adapter on the Lora shelf was trained on exactly this case (no lyrics, `cot: full`, instruments carrying the tune), so a render with no words now mounts it — per request, so it costs no engine restart — and falls back to the blanked score when it is not installed. Measured on this machine, a 40 s instrumental at 70 bpm: 98 accompaniment notes in 9 pitches without it, 199 in 15 with it. The blanking itself was also hardened: a vocal line that opens with a decoration (`!mf!`, a grace note, an inline field) used to fail the "is this music" test and stay in the score, which is why an occasional take still had a singer on it. An extended instrumental mounts the adapter too — a continuation has no score to blank, so that was the one path where 纯音乐 came back with a voice.
- **The score panel shows the score that was sung.** yue2.cpp composes the whole song and then sings only as much of it as the requested duration asks for, so a 100 s take could carry a 130 s score — the panel claimed 2:10 for a 1:41 song. The score is now cut back to the bars the render reached, so the two clocks agree; a score that already fits is left untouched, and one that states no tempo to measure by is left alone rather than guessed at.
- **ACE-Step 1.5 Base runs at the vendor's numbers, not below them.** The entry shipped 27 steps and guidance 4 and capped the guidance slider at 5, while the model card asks for 32–100 steps (64 for a finished track) and guidance 5–9 with 7 as the default — at the Turbo numbers the base is under-sampled and under-guided, which is what "同样的提示词，编曲特别乱" sounds like. Defaults are 48 steps and guidance 7 now, the slider reaches 12, and the card says what the ranges are. Two more things the base needs that the app does not do for it: it has no negative prompt (write what you want, not what you don't), and a 2–3 minute instrumental with no section tags in the lyrics plans its own structure — measured on this machine, adding `[Intro]/[Main Theme]/[Outro]` to a sparse ambient caption made it busier rather than calmer, so that hint is not shipped as an automatic script.

### Changed
- **The button that copies a take's prompt copies it, and stays put.** The round arrow in a row's action rail was "reuse prompt", and it navigated to `/chat` — a page that has had no prompt box since the agent conversation took it over, so the prompt was handed to a store nothing there read and the jump landed on an empty box. It is a copy now: the prompt goes to the clipboard where you are, the icon ticks, and the list keeps its place. The studio's own handoff (a prompt arriving into the insert panel) is untouched.
- **Tempo, key and metre are read out of the prompt, and edited back into it.** The 风格元素 row used to hold three little "add to the prompt" boxes — type `90`, press +, and "90 BPM" appeared at the end of the caption — while the key and the metre had no way into the render at all: a take could come back at the right mood in the wrong key. The row now shows what the prompt actually says (`72 BPM, A minor, 4/4` opens with those three filled in), editing one rewrites that phrase in the caption instead of keeping a second copy in component state, and clearing one takes the phrase out. One source of truth, so the panel and the caption cannot disagree about the tempo. Where the family takes them as fields — ACE-Step reads `bpm`, `keyscale` and `timesignature` — the same three values ride along as `request_options`, so the sampler is held to the number the caption only describes; a range ("75-85 BPM") stays a hint in the prompt, because there is no single number to send.
- **A take in the list is two lines, and its length is always visible.** The row used to be one line: name, model, length and five action buttons all competing for it, with the length behind an `@2xl` breakpoint — in a narrow window, or the studio's columns, the one number every row is compared by simply disappeared. The length now sits at the right of the first line and never collapses, the model is a badge beside the name, and the log line and the actions share the second line as the reference layout does. Rows are a little taller and wear the card border to hold the two lines together.
- **Clicking a take moves the details panel onto it.** Only the name did that: any other part of the row played the take and left the panel showing the previous one, so what you heard and what you were reading about disagreed. A click anywhere on the row now plays it *and* moves an open panel onto it (a closed panel stays closed — the name is the way in).
- **A take wears its final name while it is still generating.** The pending row and the pending clip printed the whole prompt and then became the 12-character name when the render landed, which read as a different take arriving. The pending name is now the same rule the server uses, so it never changes on the way in.
- **The score's playhead no longer freezes at the end of each line.** abcjs gives the playhead a position per note, so the last note of a staff system — usually the longest one — had nothing after it on that line: the cursor held still for its whole length and then jumped to the left margin. Each system now has an end the cursor travels to, reaching the right edge exactly as the next line begins.

### Fixed
- **The dock's bar and the details panel's waveform are one timeline.** Whichever of the two had been dragged last "won" and the other stopped working: dragging the dock's bar moved the dock's own (silent) element while the editor kept playing from its own position, and clicking the waveform moved the cursor while the dock's bar snapped it back on the next update. The cause was that a seek was a local write to whichever element the pointer happened to be over. `usePlayerStore` now carries a `seek(id, t)` request (distinct from `playAt`, which claims playback), the dock publishes one on every drag and on every click of its timeline, and the details panel publishes one when the waveform is clicked; the player that actually owns the sound applies it, so the audio moves and both readouts follow. A seek never starts playback. Dragging on the waveform itself is still selection — that gesture is how a range is marked for processing, repainting and loop-a-selection — so the waveform seeks by click and the dock's bar is the one to scrub with.
- **音频处理 auditions the excerpt, and never two versions at once.** Three things the compare step got wrong in use. A pass that trimmed a selection played 处理前 over the *whole* take while 处理后 played the excerpt, so the two tabs compared 30 seconds against three minutes; 处理前 is now a window of the take, its playhead starts at the window, stops at the window's end and rewinds, its peaks are cut to the same span, and switching sides maps one span onto the other (so a pass that also stretched still compares the same moment). Opening the dialog releases the app's playback first — the dock, a row, the editor — because otherwise the preview became a second source under the same song. And switching sides pauses the outgoing element before the incoming one starts: both used to be left running, so 处理前 played on top of 处理后. The play button's state is read from the element every frame instead of from play/pause events, and closing the dialog pauses both, because a detached `<audio>` can keep playing.
- **A page no longer waits for a playing sound to stop before it opens.** The bottom player redrew itself from `requestAnimationFrame` by setting React state every frame — sixty renders a second of the dock, and, through the shared position, of the details panel — while a navigation in react-router 7 is a low-priority update that can only commit in an idle slice. With a take playing and a page that still had work to do before it could draw (its chunk fetching, its list mounting), the click could stay pending until playback stopped, which is exactly what "the sidebar does nothing while music plays" was; the smallest pages committed anyway, which is why only some of them looked stuck. The clock and both timelines are now written straight to the DOM each frame and the store hears about the position once a second, so playback costs React nothing per frame; the three Create pages' chunks are also fetched on hover and once the shell is idle, so a click has nothing left to wait for.

### Added
- **音频处理 is one dialog, and it keeps nothing you have not heard.** The detail page's editor carried eight one-press buttons (trim, reverse, gain, normalise, noise reduction, high-pass, low-pass, pitch, time-stretch), and each press wrote a *new derived sound*: three effects were three more rows in the take's family, which is why a song nobody had split showed "3 个分轨" over it. They are now one `音频处理` dialog: tick what you want (时间为范围, 降噪, 人声自然化, 高通/低通, 增益, 响度标准化, 峰值标准化, 音高, 变速, 反向), set each one's slider, and run the lot as a single pass. The server renders it to a preview file that has no library row (`POST /api/sounds/:id/process`), the dialog auditions 处理前 / 处理后 with the playhead kept across the switch, and only **保存为新曲目** writes a take (`…/process/:token/save` promotes the bytes that were heard — not a second render); **丢弃**, the X, Escape or the overlay throws the file away. The saved take records the ops it ran (`process`), and the stem group no longer lists processing results as if they were stems — old ones from the one-press days are recognised by the label in their name and hidden too. 收藏 and 归类到项目 were already in the page's header row, so the freed space went to 音频处理, 重绘, 起谱 and 理解.
- **人声自然化: a de-esser and a breath layer.** The one thing the old button set could not do, and the one that makes a generated vocal sound generated. Two separate problems, handled separately: the 4.5–10.5 kHz band is split off, its envelope followed (instant attack, 60 ms release) and any moment it sits above the clip's own average is turned down — measured −3.5 dB on that band at strength 0.7, on a real ACE-Step take, with the overall level down 0.2 dB; and a narrow band of noise between 2 and 7 kHz is multiplied by the voice's own envelope and mixed in quietly, so air swells where the singer sings. Pitch — the third thing that reads as robotic — is deliberately not attempted: that needs a tracker and resynthesis, and the honest fix is a re-render with more steps and lower guidance.
- **The bottom player has a volume slider and a mute, beside the loop button.** The app had no level control at all — the only way to turn a take down was the system mixer. The dock now carries a speaker button and a slider after the transport, set apart from it by a divider, remembered in this browser, and it is one level for the whole app: a row's waveform, the details panel's editor, a stem and an auditioned sample all follow it, because a slider that only turned one player down would read as a broken control.
- **ACE-Step gets LoRAs, and the composer's LoRA panel now shows only what is on disk.** An ACE-Step adapter is one folder (a PEFT directory or the file) that the DiT decoder merges while its weights load — so it is a session option, not a request option: `--session-option ace_step.lora=…` plus `ace_step.lora_scale`, measured here merging 192 tensors in 12.8 s and changing the audio at a fixed seed. Three consequences the UI states instead of hiding: one adapter per render (picking a second replaces the first), every render that carries one pays that merge, and a render with an adapter takes the CLI path rather than the resident server, because a session option cannot be changed on a session that already exists. Eleven entries are on the shelf — ACE-Step's own 中国新年 (84 MB), three from m125148's MIT set (沙哑人声, 纯器乐, 男声), and the better of what the Hub has: 欧陆节拍 (3.1k downloads), 木吉他与 人声, 氛围梦境, 尼泊尔民谣, 鼓打贝斯, 一个 CC0 真人声, 90 年代流行摇滚. The tab also takes a local folder (`本地载入`): a repo downloaded whole, its `lora_ep100/` subfolder, or loose `.safetensors` files are copied in, renamed to `adapter_model.safetensors` with the publisher's `adapter_config.json` beside it, and listed under 下载源 with the Hub filter for everything else. The composer's add panel lists downloaded adapters only: three catalogue entries are a list, thirty are a directory, and a render does not need to know about an adapter nobody has — downloads live on the Lora page.
- **The YuE2 shelf grew to 20 adapters.** The nine YuE2 Studio shipped with are joined by 激进雷鬼, 日系流行 T4, 工业摇滚 (作曲 + 音色, two rows because the publisher ships two files), 老派嘻哈, 死亡金属, 意大利坎佐内 and a breathy female voice — every one with its size, author, half and licence read from the hub before it was added, and the mirror first.
- **LoRAs are a rack in the composer, and the Lora page is the shelf.** An adapter belongs to a render, not to a page, so the composer carries it: mounted adapters sit above **添加 LoRA** as cards with an on/off checkbox, a strength slider labelled with the half the file actually pushes (作曲 / 音色 / 作曲 + 音色) and an × that takes it off. The add panel lists what is on disk and, under it, what can be downloaded on the spot with a progress bar. Several adapters stack (up to four), each with its own strength — the engine merges every one into the half its tensor names address, which is why a publisher who ships the two halves as separate files gets two rows (史诗预告片 · 作曲 / · 音色) rather than one that silently mounts half of itself. The engine takes one scale per adapter, so there is one slider per card: two dials would be a knob that does nothing. A stored single selection from the previous build is carried over as a one-entry list. The Lora page now downloads and deletes only: a YuE2 tab and an ACE-Step tab, 12 curated adapters with size, author, half and licence, and **从 YuE2 Studio 导入** — the two apps scan the same folder layout, so an existing install's adapters are copied in seconds instead of downloaded (ten of them, 1.1 GB, on this machine). The import leaves behind any file whose tensor names this engine's parser cannot read (`.lora_a` instead of `.lora_A`, for one), and an adapter already on disk that cannot load is marked 引擎读不了 instead of failing a render at the end of a ten-minute queue.
- **The yue2.cpp engine can be updated from GitHub, and both its builds can live side by side.** The installer still ships the Vulkan build, so nothing needs downloading to make music; the row on 引擎模型 adds an update path and the CUDA build (534 MB, ~17% faster, needs an R580+ driver) without putting it inside every installer. Each downloaded build gets its own folder under `tools/yue2-cpp/builds/`, and the app launches the CUDA one when the driver reports CUDA 13 or newer, else Vulkan, else the bundled copy — so switching between an NVIDIA card and an integrated GPU never means re-downloading. Nothing is unpacked until the zip matches GitHub's asset digest or the release's `SHA256SUMS`, and a direct download that fails is retried through the accelerator prefix.
- **The YuE2 weight package downloads from ModelScope.** The two native GGUFs (7.2 GB of backbone plus the VAE) were published on huggingface.co only, so a 魔搭 install had one route 鈥?hf-mirror.com, which forwards the origin 鈥?and measured 2.5 MB/s against 10.2 MB/s from ModelScope's own CDN. A byte-identical copy (same names, sizes and sha256) now sits on ModelScope under this project's namespace, and `Serveurperso/YuE2-GGUF` stays behind it: the preference decides the order, and both remaining sources are kept as retries. A transfer that fails no longer fails the install 鈥?the same file is fetched from the next source 鈥?and ModelScope's listing carries a sha256, so the bytes are still checked against the published hash.
- **The MOSS-Music listener downloads from ModelScope, and its driver has a row of its own.** The weights were Hugging Face only (10.4 GB, and that host is unreachable from here), so a byte-identical copy now sits on ModelScope behind the same size and sha256 checks, with the Hugging Face file kept as the second address: a file that fails to arrive is fetched from the next address, a mirror that hands back the wrong bytes is dropped instead of trusted, and the failure that is reported when every address fails is the primary one's — a delisted repo and a dead network are different problems. The ace-caption CPU build (4.8 MB, MIT) is its own plugin row too: it unpacks into `tools/hotstep-caption`, the same folder the installer's copy lives in, so a machine whose tools folder was cleared can be repaired without downloading the whole HOT-Step program, and the listener's "not installed" message now names that row.
- **The listener opens on the selection you made.** "Understand this audio" used to start at 0–30 s whatever was marked in the editor, and on a take shorter than that the shaded window covered the whole waveform — dragging inside a region moves it, so with no empty space left a new stretch could not be marked at all. The dialog now opens on the editor's selection, and draws no window when it would cover the whole clip.
- **The prompt assistant's runtime is a row, like the models are.** It used to be a paragraph with its own install/uninstall button wedged into the sentence, sitting above a list of rows that do the same thing differently. llama-server is now the first row: name, version and backend on one line, its state next to it, and its own Install / Continue / Cancel / Remove on the right, matching how a model row offers Download or Delete.
- **A generated sound gets a short name.** The default was the first six *words* of the prompt — which for Chinese, where there are no spaces, was the whole sentence, and every row that shows a name wrapped into three lines. Names are cut at 12 characters now (at a word boundary for spaced prompts) and end in an ellipsis; hovering one shows the full prompt, in the library, the player, the card and the detail page.
- **The About page names each engine and its licence honestly.** audio.cpp is Apache-2.0, not MIT; the yue2.cpp binary shipped here is built from its MIT source for Vulkan + CPU rather than a third-party prebuild; llama.cpp, stable-diffusion.cpp and HOT-Step are MIT.
- **MiniMax Music 3 comes in three precisions.** Its loader takes a directory and opens fixed component filenames, so a precision is a whole set of files rather than one GGUF — measured on audio.cpp 0.9.7: the binary insists on language_model_q4_0.gguf even when language_model_q8_0.gguf sits beside it, and neither --session-option nor a rename redirects it. The model row now offers Q4_0 (8.4 GB of weights), Q8_0 (13.5 GB) and BF16 (28.5 GB, wants a 32 GB card); each downloads into its own folder under those canonical names and only the picked one is loaded, so the copies coexist and switching costs no re-download. The code language model is the part that suffers most from Q4, so Q4_0 against Q8_0 is the comparison worth making on a 16 GB card.
- **A download in progress is never lost by leaving the page.** The prompt assistant's and the artwork panel's model rows used to keep their job id in component state, so switching pages and coming back showed "Download" again while the bytes kept arriving. `GET /api/downloads` items now carry a `subject` (the model or plugin id; `null` for an engine), and both panels find their own transfer in the queue by it — progress, Pause, Continue after a pause, and the error text of a failed attempt all survive a page switch.
- **A paused download stays visible.** Pausing used to end the job and drop it from the list, so "paused" and "cancelled" looked like the same thing even though the partial file was kept. The row now stays under "Failed and paused", holds its progress bar and byte count, and offers **Continue**; on the plugins page the same transfer shows "paused · 12 MB / 1.2 GB" with a Continue button and a Cancel that throws the partial away. Removing a paused row deletes the half-downloaded files too — that row is the only thing pointing at them.
- **A failed download can be retried or removed.** Settings → Downloads lists only failures (a finished or cancelled transfer no longer stays there), one row per thing — retrying a transfer that failed twice used to leave two identical rows. Each row has **Retry**, which submits the same request again (a model keeps its build, a plugin keeps the variant you picked), and **×**, which forgets the row without touching the files already downloaded; **Clear all** empties the list. The model page's failure card is cleared at the same time, so the same failure does not stay on two pages with only one of them dismissable. `POST /api/downloads/:id/retry`, `DELETE /api/downloads/:id`, `DELETE /api/downloads`.
- **The prompt assistant's and the artwork engine's runtime can be removed, and so can their models.** Settings → Plugins now has a "Remove engine" next to an installed llama-server or sd-server (`DELETE /api/llm/engine`, `DELETE /api/image/engine`) and a "Delete" next to each downloaded model, which asks once ("Delete?" in red) and then removes the files. Removing an engine keeps the model weights — they are the bigger download, and a reinstall uses them — and a binary you brought yourself (on PATH or named by `MIRLI_LLAMA_SERVER_BIN`) is never touched. While a model is downloading, the row has Pause (keeps the partial file) and Cancel.
- **One download queue.** Model weights, plugin weights, engine packages and the yue2.cpp weight pack now share a single queue, read from `GET /api/downloads` and visible from a header chip on every page and from Settings → Downloads. Each row can be paused (the `.part` is kept for a resume) or cancelled (it is deleted), and `POST /api/downloads/:id/pause|cancel` is the same call for every kind. Downloads also moved off the generation worker: two run at once and the rest wait, so a transfer no longer queues behind a ten-minute render and one dead connection no longer holds every later download.
- **Phones get a bottom tab bar.** Below 600 px wide, Home, Library, Create, Studio and Voices sit in a bar along the bottom, with Create in the middle. The player sits just above it. Everything else is in the menu behind the header's button.
- **Tablets get a rail.** From 600 to 839 px, the same places run down the left edge with their labels, and a menu button at the top opens the full sidebar.
- **Touch-friendly controls.** On a touch screen every button has a tap area of at least 44 px, menu rows are 44 px tall, and controls that only appeared on hover are always shown. Timeline clips and tracks get a ⋯ button for the menu you'd normally right-click for; those menus open as a sheet from the bottom. The piano roll gets a Delete note button.

### Changed
- **The launch window is the icon and one line, not a page.** It used to be the app window itself: cream panel, ambient field, a strip of drawn title-bar buttons, tips along the bottom. It is now a separate 360×250 window — frameless, transparent, always on top — that draws nothing but the mark, a thin progress bar and 「正在启动…」 over the desktop, and it closes as the app window appears. The app window is built only once the backend answers, hidden until its first page load has finished painting, so the hand-over is one frame instead of a window that pops up empty and white. Nothing else changed: the same stages still feed the same bar, and a failed start still explains itself — on this window now, with a 退出 button, because there is no app window to close. It has no task-bar button, so a launch that hangs is ended with Alt+F4.
- **The first-run setup no longer picks a model for you.** The question about what you make (speech, music, sound effects) used to lead straight into one download per answer, queued the moment you pressed Finish. It now leads to a page that says what the app can do, and nothing downloads until you pick a model on the Models page — where the size, the licence and what is already on disk are all in view. The audio.cpp runtime is still offered there, because nothing can run without it.
- **A fresh install starts in light mode.** Dark stays one click away (设置 → 外观, or the sidebar's theme), and an existing choice is left alone.
- **The Lora page says where training actually happens.** "训练 Lora" opened a page of disabled controls that pretended a trainer was coming; it now explains that this app does not train adapters, points at HOT-Step (a dedicated trainer, MIT) and at building a training page with dsh, and closes on 知道了. The old page is still reachable, unchanged, at `/lora/train`.
- **Q5_K_M is no longer offered for YuE2.** It saved 320 MB over Q6_K and was the worst of the set by ear, so there was no card it was the right answer for; the picker now offers BF16, Q8_0 and Q6_K. A saved setting that still names it falls back to Q8_0 rather than reporting the engine as missing, and the file is still on the hub for anyone who wants it.
- **A download no longer moves its row in the model list.** Settings → Models & engines now splits each tab into **Downloaded** and **Not downloaded**, and the groups are decided by one thing only: whether any build of the model can run from what is on disk. Pausing, resuming, or fetching another build of an installed model all leave the row exactly where it is; only a download that finishes moves it, once, into Downloaded. The split is derived from the variant files (`on_disk`), not from `model.status`, which flips to `incomplete` or `downloading` during a transfer and used to push the row into the other group on every click. A paused transfer of a second build now also says so in the row ("paused — press Continue") instead of going back to "Download Q8".
- **The settings page list stops jumping.** The sticky page list sat 80 px below the panel top while its resting place was 24 px, so it dropped down on a long page and was clamped back up on a short one — switching pages made the whole list shift. It now pins exactly where it rests.
- **The sidebar's machine card is a little tighter** (row spacing, bar height, padding), so the last nav row — Lora — is fully visible at the default window size now that the card also shows the GPU temperature.
- **Cancel means the same thing everywhere.** `POST /api/jobs/:id/cancel` now stops a download the way the queue's own Cancel does — wait for the transfer to unwind and delete the `.part`. Cancelling from the prompt-assistant or artwork panel used to leave the half-written file behind while the downloads page cleaned up.
- **Retry replays the attempt that failed.** The engine version and backend, the links you pasted for an engine install or the YuE2 package, and the precision you picked are all kept in the job request, so Retry no longer silently switches to the default hub or the current release.
- **Chinese text stops being mangled mid-sentence.** The catalogue had catch-all templates like `{*} or {*}` and `{*} of {*}`; because a template matches the whole string, any English sentence containing " or " or " of " came out as two halves joined by a Chinese conjunction ("no working copy / it"). Those are gone, counters are matched by a numeric rule instead, the 15 failure-card hints now have exact entries, and the progress lines a generation writes (`Sampling`, `Decoding`, `Starting audio.cpp`, `Writing audio`, `Complete`) are translated.
- **An engine package that cannot load CUDA no longer means "generation failed".** audio.cpp's CUDA backend is compiled into the package, so a CPU build — or a CUDA build newer than the driver — exits before reading a weight ("CUDA backend requested but it is not registered in this build"). The runtime now checks for `ggml-cuda.dll` in the package it would launch and asks for the CPU backend when it is absent, the engine page labels such a build "CPU build (no CUDA backend)", and a fresh install never picks a CUDA asset whose toolkit is newer than the driver. The failure message says this in words instead of dumping the CLI tail.
- **The music composer no longer offers the yue2.cpp weight download.** That 3–7 GB package is installed from Settings → Models & engines → Engine models only; the composer still says it is missing and points there. Two download buttons for the same files, neither knowing what the other was doing, is how a second copy got started.
- **The GPU card says "not supported" instead of `--`** when the card reports no power draw (most laptop GPUs), and shows the GPU temperature instead. A slow `nvidia-smi` answer no longer freezes the numbers: the last good sample is kept and the timeout is 8 s.
- **Plugin downloads fail in words you can act on, and Retry works.** A failed run stayed in the plugin store's running map, so Retry answered "already downloading" while nothing was downloading; it now starts again. Network, stall, checksum and Hugging Face Xet failures are described in Chinese, with the folder to drop a hand-downloaded file into. The default HOT-Step build follows the driver's CUDA major version (12.x drivers get the 12.8 build) instead of always offering the newest 13.1 one.
- **The prompt assistant's install and model download show progress** and can be cancelled, instead of a button that appears to do nothing.
- **The full sidebar starts at 840 px** instead of 768 px. Between 768 and 839 px you now get the tablet rail, and the Studio and the side panels use their narrow layouts.
- **The header has no background.** It sits on the page like the panels do, and on pages that scroll it scrolls away with the page instead of staying pinned.
- **Instrumental works on the yue2.cpp engine.** The switch only emptied the lyrics, and this engine reads empty lyrics as "write your own words": it composed a vocal line and sang it, so 纯音乐 produced a song with a voice. Measured on the engine, an `[instrumental]` lyric marker or an "instrumental, no vocals" style still came back with a full vocal melody (199 and 238 notes). The voices live in the score, so an instrumental is now made there: the app composes the score, silences its `V: Vocal` voice bar for bar, and renders that score — the accompaniment and the length stay where they were. It costs one extra composition pass (~16 s) on a request with no lyrics.
- **The yue2.cpp engine's progress bar sits inside the row it belongs to.** One bar under both rows landed directly beneath the CUDA one, so updating the Vulkan build looked like a CUDA download; the bar and its byte counter now render inside the row that the job's own request names. A build folder left half-written (files there, `yue-server.exe` missing) reads 未完成 with a 重新安装 button instead of "not installed" — that is what made a finished engine look missing.

## [0.6.4] - 2026-11-25

### Changed
- **Theme opens a dialog.** The sidebar's **Theme** item now opens a dialog where you pick light or dark, the background behind the panels (Pixel, Smoke, Liquid, Gradient or None, each with a swatch), and whether it moves with your pointer and sound. Changes apply as you pick them. Settings → Interface still has the same choices.
- **Pixel is the default background** for new installs. If you already picked a background, or changed another interface setting, you keep what you had.
- **The Smoke background is calmer while music plays.** It still swells and speeds up with the sound, but less, and it eases into each beat instead of jumping. The smoke used to lurch on every kick once the app had been open a while. Its look when nothing is playing is unchanged.

### Removed
- **Calls are off for now.** Live voice calls aren't ready, so the Calls tab is gone and the server no longer serves the Call API. That also covers the Discord bot's calls. The code stays in the repo, and developers can turn calls back on with `VITE_CALLS=1` (app build) and `MIRLI_CALLS=1` (server).

## [0.6.3] - 2026-11-24

### Added
- **Calls: talk live with a character, by voice.** The new **Calls** page in the sidebar puts you on a voice call with Mirli or one of your characters: you talk, they answer out loud in one of your saved voices, and you can talk over them. A character is a name, a persona, a voice and an optional portrait (uploaded or drawn); Santa is built in, and **Make a call voice from a preset** turns a model's preset voice into one a call can use. You can switch character in the middle of a call. Calls run on the live voice worker (`live/voice`), a separate process on your GPU; start it with `npm start` there. It can answer with the local model, any OpenAI-compatible endpoint, or your own signed-in Claude Code (`LLM_PROVIDER=claude`, no API key). Voice only for now. See `live/README.md`.
- **Mirli in Discord.** `integrations/discord` is a bot that brings one of your characters into a Discord voice channel under the character's name: `/mirli join character:`, then switch character, voice or a one-off persona mid-call. It sees the same characters as the app and listens to one person at a time. See `integrations/discord/README.md`.
- **Agents can work in the studio you have open.** Three new MCP tools. `soundbox.studio_context` reads the open studio as it is on screen: tracks with their effects, every clip with its id and words, the playhead, the selection and the voices a line can be cast to. `soundbox.studio_apply` edits it with the same actions as the studio's own chat (mute, rename, move, fade, recast, write and read lines, effects, a generated take on a track, panels), and one action can cover many clips. Every edit goes through the studio's own controls, so it is on your undo stack. Ids the agent made up are dropped and reported, and deletes are held unless the agent passes `allow_delete`. `soundbox.search_docs` finds the parts of Mirli's own docs that answer a question. See "The open studio" in `docs/MCP.md`.
- **Mirli Cloud waitlist links on mirli.app.** The top nav, the home page and the download page point people without a graphics card to the Mirli Cloud waitlist at cloud.mirli.app.
- **Sandboxed mode for shared servers.** `MIRLI_SANDBOXED=1` runs Mirli for people who don't own the machine: folder browsing, profile folders, downloads, local models, custom endpoints, the update check, the server log and agent skill installs are off, and settings that name a path, an engine or a URL are locked. The guards match the route the server resolved, so an encoded path can't slip past them. `MIRLI_DISABLE` turns off single capabilities, and `GET /api/capabilities` reports what the server allows. See `docs/INSTALL.md`.
- **OpenAI-compatible speech routes.** Point anything with an OpenAI base URL setting at `http://127.0.0.1:17494/v1` and it can use Mirli for speech: `POST /v1/audio/speech` (WAV, 24 kHz PCM, and MP3 when ffmpeg is installed; streamed where the model can stream, or as `speech.audio.delta` events), `POST /v1/audio/transcriptions`, `GET /v1/models` and `GET /v1/audio/voices`. `voice` is a saved voice's name or id, or one of a model's own voices; a model name the server doesn't know, such as `tts-1`, falls back to the voice's model or a ready one. Reads are not kept in the library unless the request says `"keep": true`. With `MIRLI_API_TOKEN` set, the token is the API key. See `docs/API.md`.
- **Exit when idle.** `MIRLI_IDLE_EXIT_MINUTES` stops the server after that long with no requests, none still being answered and no jobs, for hosts that scale to zero. It shuts down the same way Ctrl+C does.
- **Model downloads resume, retry and check the disk first.** A download that is cut off continues from where it stopped (an HTTP `Range` request from the `.part` file) instead of starting again, also after a restart of Mirli. If the file changed upstream in between, or the server cannot continue it, it starts again from the beginning; size and SHA-256 are still checked before the file is put in place. A dropped connection, a stall, a 429 or a 5xx is retried up to five times with a growing wait, following `Retry-After`; a 401, 403 or 404 is not. Before any download starts, Mirli compares what is still to fetch plus 2 GB with the free space at the models folder, and says which sizes and folder are involved when it will not fit. The progress line shows the transfer rate and the time left. The reason a download failed is kept per model across restarts and shown on the Models page with **Retry**, or **Repair** for an incomplete model; `GET /api/models` returns it as `download_failure`. See "When a download is interrupted" in `docs/INSTALL.md`.
- **Checksums for the installers.** Each release now carries `SHA256SUMS.txt`, the SHA-256 of every installer, so you can check a download is the file the release built. `docs/DESKTOP.md` shows how on Windows, macOS and Linux.
- **A slim Docker image without audio.cpp** (`Dockerfile.slim`), for a server that only uses custom endpoints or other remote models; local models are off in it. CI builds it and checks that it starts. See `docs/INSTALL.md`.
- **Game music on /music.** A "Game music" table on mirli.app/music plays the themes, loops and choir stings from the /sfx pages (8-bit and chiptune scores, boss themes, a fanfare, chants) in the page's player, each linking to its sample page. ACE-Step 1.5 XL Turbo gets its own model page.
- **Hear an SFX prompt on more than one model.** Some samples on mirli.app's /sfx pages are now rendered on Stable Audio 3.0 SFX, Stable Audio 3.0 Small Music and ACE-Step 1.5 Turbo: a switch under the prompt plays each take, and a "By model" filter shows one model's takes.

- **A moving background behind the panels.** The app, the desktop launch screen and the Mirli Cloud pages now draw a faint moving ground in the gaps around the panels, behind the sidebar and under the player. Choose it in Settings → Interface → Background: **Smoke** (the default) rolls in from a corner and your pointer blows it away; **Liquid** is warm colour you can stir; **Gradient** is a quiet wash of the accent from the corners; **Pixel** is a grid of soft lights that shows the spectrum of what is playing; or **None**. Each one reacts to your pointer and a little to whatever is playing; **Reactive background** turns both off and leaves it drifting. The sidebar's current page and hover are frosted glass over it. It listens without rerouting audio, so the output device you chose in Settings still applies. It draws one still frame when the system asks for reduced motion, and the old flat background where WebGL is missing. Colours are the `--ambient-*` variables in `app/src/index.css`.

- **The desktop app draws its own title bar.** On Windows and Linux the window has no system frame any more: one 40px bar across the top holds the sidebar button, back and forward, where you are, the page's own controls, the queue, search, and Windows-style minimize, maximize and close. Drag it to move the window and double-click it to maximize. On macOS the real traffic lights sit over the left end of the bar. In a studio the sidebar is hidden completely; hover the window's left edge or press the menu button to slide it out over the page. Pop-out panel windows keep the system frame. `MIRLI_DESKTOP_PORT` picks the port the desktop app runs its server on.

### Fixed
- Asking the studio's chat to hide a panel ("hide the library") now hides it. The studio reopened the panel straight after closing it.

### Changed
- **The MCP page fits on one screen, with setup for 14 clients.** mirli.app/mcp opens with the pitch and a connect card: the server URL, a client picker and the one thing to copy, plus an install link for Cursor, VS Code, Goose and LM Studio. Below it is a guide for each of Claude Code, Claude Desktop, Cursor, VS Code, Codex, Antigravity (formerly Gemini CLI), Devin Desktop (formerly Windsurf), Zed, Cline, Goose, LM Studio, opencode and Continue, with steps, config paths, how to check it worked and a link to that vendor's docs. The same guides are in the API & MCP reference, and `docs/MCP.md` has a section for each.
- **Voice Lab opens on a cast grid.** Every voice is a square tile in its own tint, with its name, kind and a play button for a clone's clip, the model and notes underneath; a switch beside the filters turns it into the list, and the choice is remembered. The header is a voice count, **New voice** and a ⋯ menu with Import; All, Cloned and Built-in are tabs as in the Library, and a Model pill replaces the per-family chips. The "Your voices" shelf and the page's explanation are gone, the voices are sorted by most used, and the detail panel's test read and Compare share one line.
- **mirli.app looks like the app.** Every page now sits in the app's own frame: the moving smoke ground behind everything, a slim icon rail down the left for the rest of the site, and each page as a floating rounded panel with the app's bar along its top (back, forward and `Mirli / Sound effects / Video game`). On /sfx and /music the jump-link rail is a panel of its own beside the page, as the app's Create panel is, and the player strip sits frosted on the ground under both. The rail has a light/dark switch. Phones keep the top nav. On /music the twenty-act section is now just "More samples", without the fictional-label framing.
- New screenshots of the 0.6 app in the README, on the site and in the press kit, with the Studio timeline second in the README. `npm run capture:media` takes them again from the app's mock backend, so they can be kept current.
- **The /sfx collection pages share /music's layout.** A left rail with jump links, sibling collections and a "Make your own" card, and the tile shelves on /music and /sfx are carousels with arrow buttons instead of a scrollbar.
- **Two setups: on this computer, or elsewhere.** First-run setup now starts by asking where sounds should be made. "On this computer" is the app as before. "Elsewhere" is a simple setup with nothing to download: renders go to a server you run or a hosted API with your own key, the Models page and pickers list only those models, and the settings for running models locally are hidden. Settings → Setup switches between them, and can keep the models already installed here in the simple setup; switching to it unloads a model left in memory. "On this computer" is preselected, and a server that can't run models itself skips the question.
- Agents and the app no longer pick a model that may charge you per render unless you choose it. A custom endpoint outside your machine, your local network and a private overlay network such as Tailscale (a hosted API used with your own key) is marked as metered: the composer never lands on it by default, and `soundbox.generate` and `soundbox.speak` without a `model` skip it and say how to name one. A voice made on a metered model is still read on it, since choosing the voice chooses its model.

### Fixed
- **Claude Desktop setup.** The docs told you to put an HTTP `url` in `claude_desktop_config.json`, which Claude Desktop does not support. It now connects through `npx -y mcp-remote http://127.0.0.1:17494/mcp`, or Mirli's own stdio bridge without Node.js.
- **Recent opens the sound, not a chat.** Clicking an entry under **Recent** in the sidebar used to replay that session as a chat on the old Generate page. It now opens the session's newest sound on its own library page (Music, SFX or Speech) with its details panel open. The entry stays highlighted, and anything made from that page's composer still joins the session.
- **Blown-out sound effects on mirli.app re-rendered.** Stable Audio 3.0 SFX breaks at 1.5 and 2.5 second lengths: over half the samples asked for those lengths came back as a steady hum or a wall of clipped noise in place of the sound. 77 sound effects are re-rendered: those, plus clips with clipping baked into the render and dry clicks sitting on hiss. Samples asked for 1.5 or 2.5 s now ask for the next whole second. Each was picked from four to six takes for no clipping and a real event rather than hum, and its seed is pinned. 20 of the 21 game-music pieces on the /sfx pages (8-bit and chiptune themes, choir stings) move from the SFX model and ACE-Step 1.5 Turbo to ACE-Step 1.5 XL Turbo, and the page copy says so.
- **Sound effect samples on mirli.app play at one loudness, without the noisy ones.** Every sample on the /sfx pages is levelled to the same loudness with a true-peak ceiling, so the list no longer jumps from a whisper to a shout or clips in the browser. Seven synth and UI samples that the model had rendered as hiss or hum (insert coin, shield hit, save chime, token accepted, magic coin, success chime, bright ping) are re-rendered on a pinned seed, and three of their prompts are reworded to the phrasing that renders cleanly.

## [0.6.2] - 2026-11-20

### Fixed
- **Scrubbing the player works.** Dragging the yellow ball on the player's timeline now moves playback there. The server sent sound files without byte-range support, so the browser (and the desktop app's window) treated them as unseekable and every scrub snapped back. `/files/{name}` now answers `Range` requests with `206 Partial Content`.

### Changed
- **A sound plays once and stops.** The bottom player no longer runs on to the next sound in the list when one ends. Two toggles beside the transport turn on **Autoplay** (play the next sound) and **Repeat** (loop this one); both are off by default and remembered in this browser.
- **A livelier splash screen.** While the desktop app starts, the mark plays a loop: rain falls into a puddle, the ripples swell into a sound wave, the wave folds into the M, the M opens into a pulsing ring and sinks back into the puddle. A slow amber glow breathes from the window's edges. Under the mark there is now just one status line and one thin progress bar, which also shows an update's download; tips take turns at the bottom edge instead of stacking under the status. Both settle to a still M when the app is ready, and stay still with reduced motion.
- **Desktop updates install at launch.** A new version now installs on the splash screen before the app opens, with its progress shown, and Mirli reopens on it. No more "Update available" dialog over the app after it has started, and on Windows no installer window: the per-user installer runs silently. The check gives up after 5 seconds when offline, and **Settings → Updates → Check for updates** still turns it off.
- **New screenshots.** The README and the mirli.app home page show the 0.6.0 redesign: the dashboard, the library with the player, the Create panel, the docked details panel, Voice Lab and the voice clone page.

## [0.6.0] - 2026-11-20

### Added
- **Export a MIDI take as `.mid`.** The MIDI panel and the piano roll can save the current take as a Standard MIDI File, at the roll's tempo and with each note's velocity. Render the part on another instrument, in a DAW or elsewhere, and drag the WAV back onto a lane.
- **MIDI takes keep their notes.** A take placed from the MIDI panel or the piano roll now stores its notes, tempo, instrument and cover prompt with the clip. Right-click the dry clip or its cover and choose **Edit notes** to open the take in the piano roll, fix it, and **Re-render dry** or **Re-render instrument**. The new audio replaces the old in place, and Undo brings the old take back. Clips placed before this are unchanged and stay audio only. `soundbox.get_story` and the segments API return the notes as `midi`.
- **Sampled instruments for the MIDI dry take.** The piano roll and the MIDI panel can render a take with real orchestral recordings instead of the synth: solo violin, violin section, cello section, harp, flute, clarinet, trumpet and French horn, from VSCO 2 Community Edition (CC0). Each is a separate download of 25-75 MB from **Samples** next to the Instrument menu; nothing is bundled. Place dry and Generate instrument use the samples, and the cover pass keeps the notes better from a real instrument than from the synth. The synth presets stay the default, and a take whose samples are missing renders on the synth and says so.
- **Voice clips transcribe themselves.** On the clone page each clip (an upload, a recording or a library sound) gets its transcript filled in automatically when a transcription model is installed, and every clip has a **Transcribe** button; the words stay editable. Transcription runs on Qwen3-ASR 0.6B through audio.cpp (Apache 2.0, about 1.2 GB, opt-in from the Models page), and the API gains `POST /api/transcribe`, which returns the text and language.
- **Linux desktop packages.** Releases now include an AppImage and a `.deb` for x64 Linux, built on Ubuntu 22.04, so they run on glibc 2.35 and newer. They have not been tested on a real Linux desktop yet, so reports are welcome. `docs/DESKTOP.md` covers installing and the NVIDIA blank-window workarounds.

### Changed
- The header bar across the window is gone: the toggle, back and forward, the breadcrumb and a page's own controls are the first row of the page panel, and the logo stays at the top of the sidebar. The profile picker is an avatar at the foot of the sidebar, with the profile's initials.
- The sidebar runs the full height again with the logo at its top left, on the same line as the header bar, which now starts where the first panel starts and keeps the toggle, back and forward, the breadcrumb and a page's own controls such as the Studio's story title on one line. The project picker moves to the bottom of the sidebar.
- The Models page is one list with one search: a kind switch (SFX, Music, Speech, Separation) and Installed, Commercial use and Fits my GPU filters sit in one row, the extra audio.cpp models you can add are in the same list, downloads show progress in the row, and a click opens the model's details (licence, specs, settings, files, delete) in a panel on the right.
- **A slim header bar above the panels.** The logo, sidebar toggle, back and forward buttons, breadcrumb and project picker sit in one bar across the top of the window, and on Studio pages it carries the title, Export, the Columns/Canvas switch and the Panels menu. Every panel is the same height between the bar and the player, and the player lines up with the panels above it. Create and Library come first in the sidebar. Music uses the same list page as SFX and Speech, with Extend and Cover in each track's menu. Sound lists drop their column headings and inline waveforms, and right-clicking a row opens its menu.
- **Panels resize.** Drag the inner edge of the Create panel or a details panel to make it wider or narrower; Mirli remembers the width, and a double-click resets it. The Library splits All, Music, SFX and Speech into tabs, pages fill the window, the sidebar sits on the background without a frame, and the header loses the rule between the back buttons and the breadcrumb.
- Settings are grouped by what you are trying to do and searchable (Ctrl/Cmd+K or `/`). Each setting saves as you change it and says so on its row, marks when it differs from the default with a one-click reset, and can be linked to directly with `#/settings?s=<id>`. Clearing the Hugging Face token and re-running first-run setup sit together at the end and ask before they act.
- The music and sound effect pages on mirli.app look like the app: tracks and samples are listed as rows with a play-on-hover tile, length, model and licence; collections are shelves of square tiles; collection, track and sample pages open with a header and a Play button; and the player is a thin timeline with a yellow playhead you can drag while it plays.
- **Voice Lab reads like a voice library.** Chips filter by clone, built-in or model family; a "Your voices" shelf holds the most-read voices; every voice is a row with its kind, model and read count, and the avatar plays the reference clip. Clicking a voice opens a side panel with its test read, reference clip and recent reads; the rarer actions sit in a ··· menu.
- Adding a voice is now a page instead of a dialog. **Add voice** in the Voice Lab opens Voice Creation, with a card for each way to make one: clone, a model's built-in voice, or import a voice file. Cloning gathers several uploaded or recorded clips at once, each with its own transcript, and a ring shows how much audio you have against the 90-second limit. *Make a voice from this* on a sound lands there with the sound as the first clip.
- **The Library is a tracklist.** Each sound is one row with its tile, name, licence, model and length; the row that is playing is marked with a thin yellow line, and the window is two floating panels with the player running full width beneath them. On the Music page the Quantity and Create controls stay in reach as the form scrolls.
- **Soundbox is now Mirli.** The site, page titles, share cards, press kit, blog, README, docs and issue templates use the new name, and the README and docs link to https://mirli.app. Nothing you rely on moves: the `soundbox` command, the `soundbox.*` MCP tools, the Docker image, the GitHub repository and the installer file names keep the old name for now, and existing installs carry on as they were. The home page, the download page, the press kit and the README each say once that Mirli was formerly Soundbox.
- The app and the server now say Mirli: the sidebar, settings, onboarding, the MCP server name and instructions, tool descriptions, CLI help, log lines and the bundled skills. Environment variables are read as `MIRLI_*` first, and the old `SOUNDBOX_*` names are still accepted, so existing Docker and MCP client configs keep working. A new install keeps its data in `~/.mirli`, and an existing `~/.soundbox` is used as long as there is no `~/.mirli`. Browser settings carry over on their own. The `soundbox.*` MCP tool names and the `soundbox` command stay as they are.
- **The desktop installer and start-up screen are on brand.** The Windows installer has its own side and header art in place of the stock wizard, and its description reads "Sound, music and voice". The start-up screen uses the new palette, shows three steps as the app boots, and the mark morphs from the M into a sound wave while it works. The window title, start-up messages and update prompt say Mirli.

### Removed
- **Blog read-alouds, for now.** The Listen card, the docked player and the paragraph highlight are gone from blog posts, along with the recordings, their timing files and `scripts/blog-narration.mjs`. The recordings said the old name, and the feature can come back from git history when the posts are re-voiced.

## [0.5.0] - 2026-11-18

### Added
- **A daily update check, which you can turn off.** Once a day at most, a running Soundbox asks whether a newer version is out. The request carries the version and the platform and nothing else: no install ID, no account, no cookie. The project counts requests per day, version and platform to learn roughly how many copies run and on which versions. When there is a newer version, Settings and the sidebar say so and link to the release page; nothing is downloaded for you. Turn it off in Settings → Updates or with `SOUNDBOX_UPDATE_CHECK=0`, and no request is sent; the desktop app's installer prompt is skipped too. `docs/PRIVACY.md` lists everything the app sends on its own.
- **Hosted providers with your own key.** Custom endpoints have presets for ElevenLabs sound effects, music and speech, and for ACE-Step on fal, used with your own account. The provider bills you directly, and Soundbox takes no cut. Endpoints can send the key in any header with any prefix, download audio from a link in a JSON answer, and put `{{voice}}` or `{{language}}` in the URL.
- **An optional access token.** Set `SOUNDBOX_API_TOKEN` and every API, MCP and file request needs it, so a Soundbox on a rented GPU or a LAN box is no longer open to anyone who can reach its port. The web UI asks for the token once and stays signed in for 30 days; scripts and MCP clients send it as a bearer header, and the stdio bridge and CLI pick it up from the environment. The health check stays open, and wrong tokens are rate limited per address. Off by default, so a desktop install is unchanged.
- **Streaming speech.** `POST /api/speak/stream` speaks a line and sends the audio while it's still being generated, as server-sent events or raw 16-bit PCM, for game dialogue and chat agents. Closing the connection cancels it; nothing is saved unless you ask. Models that can stream report `supports.streaming`, read from the audio.cpp build's own model specs. See `docs/STREAMING.md`.
- **Render and wait.** `POST /api/render` runs one generation or speech job and answers with the WAV once it is done, so a single request gets a file back. If the caller hangs up, the job is cancelled. New **Another Soundbox** endpoint presets use it, so one Soundbox can send its renders to another one, such as a desktop with a bigger GPU.

### Changed
- The sounds the site lets you play are better matched and level-matched. The home page's example chips now play a sound made from exactly the prompt in the box (the old ones played a near match), there is a new sung song with its lyric sheet, two new instrumentals, a coin pickup and a voice clip that no longer says the product's name, and every clip sits at the same loudness (-18 LUFS, peaks under -1 dBTP) so none is suddenly louder than the last. `site/public/examples/renders.json` records how each new one was made, and `scripts/check-examples.ts` checks the list against it.
- The home page is reordered and shorter: the pitch and a system-aware Download button, five things it does (each with a playable real sound and a link to its page), the running app, a "Soundbox next to a hosted service" table, the models, agents and API, an FAQ, then the installers. The animated pillars and the Local, Prompting and Getting started sections are replaced by these; the comparison and FAQ text is shared with the search landing pages.
- The README and the install docs send people to https://mirli.app/download/, which picks the installer for their system, instead of the GitHub releases page.
- Five search landing pages, in the sitemap and linked from the home page footer but not the top nav: `/alternatives/elevenlabs`, `/alternatives/suno`, `/make/sound-effects`, `/make/game-audio` and `/make/voiceovers`. Each has a playable real example, a numbered list of what it does, a screenshot, an FAQ with structured data and the installers; the alternative pages carry the README's comparison table.
- Pages that talk about a sound now let you play one: the home page's example chips (one real render each, with its prompt), the model cards and model pages, the MCP page's vault door, and a new "Hear a voice" section on the voices page. A new `scripts/check-examples.ts` checks each example still matches the SFX and music catalogues.
- The home page's first screen has a Download button that names your system (Windows, Mac or Intel Mac) and links straight to that installer, with the version and size under it. A row of all three installers, with yours marked, sits in Getting started. A phone or Linux visitor gets a plain Download link to the download page.
- A new look for the app and the site: warm paper by day and dark grey at dusk, with one accent, a beak yellow that marks where sound is playing. The mark and app icon are a one-line M (a sound wave that turns into the letter). Titles are Big Shoulders Display in capitals, labels and readouts are typewritten in Courier Prime, corners are soft and buttons are pills.
- Every blog post can be listened to, read by a new, softer Soundbox voice (Bea, on Chatterbox). The post page has a Listen card, a player that docks to the bottom with 15-second skips and 0.75× to 2× speed, and a highlight that follows the paragraph being read; click a paragraph to jump to it.
- The site's download page has a new design: a full-width hero, the Soundbox film in a frame that flattens as you scroll, live GitHub numbers and a card per installer.

### Fixed
- The site opens each new page at the top instead of keeping the scroll position of the page you came from. A link with a `#section` still goes to that section, and the back button returns you to where you were.
- Fish Audio S2 Pro cloning: save a Reference Transcript for each voice clip, pass the selected voice's transcripts in combined-audio order in Speak and Script Builder, and report missing transcripts before synthesis. Translate request options to audio.cpp's HTTP `options` map so the runtime receives them.
- `soundbox ps` asked the server for `/models` instead of `/api/models`, so it always reported that no server was running.
- Security: updated dependencies with open advisories: the system information library, the HTTP server adapter, and the desktop updater's zip support (Dependabot alerts).

## [0.4.1] - 2026-10-29

### Added

- **Device tools for agents.** `soundbox.add_device`, `soundbox.set_device`
  and `soundbox.remove_device` put a device on a story track, turn its knobs or
  bypass it, and take it off, with the same eight kinds, knobs and ranges as the
  studio's rack. Over-range values land at the end of the knob and are reported;
  unknown knobs are an error. An open studio shows the change as it lands.
  `soundbox.get_story` now returns each track's chain. Devices are still heard
  on the timeline only; `export_story` mixes dry.

- **Docker images publish with each release.** When a release is tagged,
  `ghcr.io/hamsanders/soundbox:<version>` and `:<version>-cuda` are built and
  pushed automatically; a full release also moves `latest` and `cuda`.
- **A download page on the site.** `/download` links the latest release's
  installers directly, picks the visitor's OS, plays the 30-second Soundbox
  film and shows live GitHub stars, downloads and forks. Every Download CTA on
  the site points at it.
- **Prebuilt Docker images.** `ghcr.io/hamsanders/soundbox` is published per
  release (`:vX.Y.Z`, `:vX.Y.Z-cuda`, plus `:latest` and `:cuda`) by a manual
  `docker-publish` workflow. `docker compose up -d` now pulls the image instead
  of building; to build from the checkout, add `-f docker-compose.build.yml`
  (see docs/INSTALL.md). amd64 only.
- **`SOUNDBOX_LOG_LEVEL`.** Sets the server's log level (`debug`, `info`,
  `warning`, `error`, `critical`) when `--log-level` isn't given. Unlike the
  flag, it reaches `npm run dev`, Docker and the desktop app. The startup banner
  shows the level in force, and an unknown value warns instead of being
  silently ignored. `debug` now logs each request to the prompt assistant,
  artwork and custom endpoints (URL, status, timing; never keys or prompts).
  Before this there were no debug lines at all, so `--log-level debug` showed
  nothing extra. (#22)
- **Press kit on the website.** `/press/` collects quotable descriptions, a
  fact sheet, the launch films with direct MP4 downloads, screenshots, GIFs
  and the mark for anyone writing or filming about Soundbox, and the landing
  page footer links to it.

### Changed

- **Device racks are stored with the story.** Each track's chain is saved on
  the server next to its name, mute, solo and volume
  (`PATCH /api/stories/:id/tracks/:n` takes `devices`), instead of in the
  browser's localStorage, so it reaches other windows and machines and follows
  its lane when a lane below it is removed. A rack saved by 0.4 is moved up the
  first time its story is opened. A dial sweep is saved once the dial settles,
  not on every step.

### Security

- **Dependency updates for the open Dependabot alerts.** Vite, the MCP SDK,
  Fastify, Hono, js-yaml, brace-expansion, proxy-addr, source-map-js,
  postcss-selector-parser and the app's react-router move to patched releases.
  The server's zod moves to 4.6.7 (the 3.x line has no fix for the
  oversized-collection memory issue).
- **Code-scanning fixes.** The MCP endpoint's trailing-slash trim no longer
  backtracks on a long run of slashes, profile ids are checked before they are
  joined into a path that delete can remove recursively, HTML-tag stripping in
  the docs search and heading plugin repeats until nothing is left, and the
  release scripts escape every regular-expression character.

### Fixed

- Trackpad gestures work on the story timeline. Only a pinch (or Ctrl+wheel)
  zooms now; a two-finger swipe pans left and right and a two-finger scroll
  moves the lanes up and down, where before every scroll was read as a zoom.
- **macOS: the server starts again.** The ad-hoc signed app gave its bundled
  Node the hardened runtime without the JIT entitlements, so Node died with a
  trace trap before writing a log and the app said the server did not start in
  time (0.3.0 and 0.4.0). Ad-hoc builds now leave the hardened runtime off, and
  every build embeds Node's entitlements for when a Developer ID build turns it
  on. (#71)
- Soundbox starts again on libraries from the voice-profiles era. Their old
  `voice_samples` table stopped the server with "no such column: voice_id"
  before it could write a log. The table is now renamed to
  `voice_samples_legacy` and kept, not dropped.
- **Prompt assistant and artwork base URLs ending in `/v1`.** Soundbox added
  `/v1/chat/completions` or `/v1/images/generations` to the base URL as typed,
  so the `…/v1` form most servers document became `/v1/v1/…` and a 404. The
  path is now joined without doubling, so a root, `…/v1`, `…/sdapi/v1` or the
  full endpoint all work. Errors name the full URL tried, and a 404 explains
  what to check. (#22)

- **Studio assistant: add a device, then set it.** A plan that added a device
  and then turned its knobs applied the second step to the rack as it was
  before the plan, which wrote the new device back out again.

## [0.4.0] - 2026-10-25

### Added

- **Studio: canvas layout and pop-out windows.** The studio can lay its
  panels out as free cards on a grid instead of three columns: drag a card's
  header to move it, drag its edges to resize it, and Panels → Tidy puts it
  back. Positions are remembered per builder. Any panel can also leave the
  studio for a window of its own, so you can put it on another monitor. Drag
  its header past the edge of the window, or press its pop-out button. A
  popped-out panel shares the studio's state, opens its menus in its own
  window and passes keyboard shortcuts through. Closing the window puts the
  panel back, and docking or closing the panel, or leaving the studio, closes
  the window. The desktop app opens these as native windows.
- **Failure cards.** A generation or download that fails now says what
  happened, why, what to do and what is kept, with up to two fix links, Retry
  where a retry can help, the raw text under Details and a Copy diagnostic
  button, in place of a bare red line or a toast. The server classifies the
  common causes (GPU out of memory, system memory, paging file, missing
  runtime, model not downloaded, corrupt model file, stalled or truncated
  download, Hugging Face gated or unreachable, disk full, timeout) in
  `server/src/failure.ts`; jobs carry the result as `failure`. A failed
  generation also stays on the Library page as a card instead of vanishing.
- **Command palette.** Ctrl/⌘+K now finds sounds, stories, voices and models
  as well as pages: a sound opens, a story opens in its builder, a model
  loads, downloads or unloads from the row. Settings rows appear once you
  type. On a page with a composer the first row is Generate, or Cancel while
  a job runs. `?` opens a keyboard cheatsheet.
- **Script Builder: paste a script.** Paste a scene or a passage and
  Auto-cast reads the speaker cues and "said X" attributions, hands each
  character a voice (a voice of the same name if there is one, otherwise the
  next unused one) and adds the lines; or split prose into lines by
  sentence, paragraph or chapter with a longest-line limit. An empty script
  offers Add first line, Paste a script and Load sample.
- **Library.** Every row carries its recipe (model, length, seed, steps,
  CFG, and whether it was extended or covered) so two takes of one prompt
  can be told apart; the sound page has a "How it was made" list with Copy
  recipe. A sound's menu has Send to: add it to a story, open it in the
  studio, or make a voice from it in the Voice Lab. The tag, model,
  favourites and by-agents filters fold behind a Filters button whose
  summary shows each chosen value as a chip that clears itself.
- **Models page.** Packs: one Install for a sensible model each for sound
  effects, music and voice at Fast, Balanced, Quality or Max, with the size
  to download; the category tabs say how many of each are on this machine;
  a model whose download stopped shows as Incomplete with Repair, which
  fetches only what is missing; and a Self-test in a model's details renders
  one second through the normal path and reports the time and device without
  saving anything (`POST /api/models/:id/selftest`).
- **README.** Shorter and faster to scan: a Make / Arrange / Connect table,
  a hardware table, profiles, an "install with a prompt" block for coding
  agents, and the source, Docker and API sections folded. `docs/INSTALL-AGENT.md`
  is the runbook that prompt points at.

### Changed

- **Composer.** The Generate button keeps one width and names the running
  job's stage ("Loading model", "Generating 42%"), Cancel keeps its place
  instead of pushing the pills about, a progress strip runs along the card's
  bottom edge, and whatever stops a run is said in one sentence with the link
  that fixes it rather than a greyed-out button.
- **Sidebar.** Each area's icon carries its own hue, the sidebar folds to an
  icon rail on studio, Music and Voice Lab pages (with a "keep expanded"
  preference in Settings → Interface and on the rail itself), and the device
  row in the footer opens a panel with the GPU, VRAM in use, the loaded model
  and an Unload button that frees the memory without a trip to Models.

## [0.3.0] - 2026-10-24

### Added

- **Custom endpoints.** Settings → Endpoints sends sound effects, music or
  speech to a server you already run (LocalAI, an OpenAI-compatible speech
  server) instead of downloading the model. The request body is a JSON
  template with variables such as `{{prompt}}`, `{{lyrics}}`, `{{bpm}}` and
  `{{key}}`. Each endpoint appears in the model pickers. WAV and PCM are read
  directly; other formats need ffmpeg. Endpoints outside the local network
  are marked, since prompts leave the machine. See `docs/ENDPOINTS.md`. (#22)
- **Updates in the desktop app.** On launch, an installed copy checks for a
  newer release and offers to install it and restart. Models and projects are
  kept. Copies installed before this version need one manual download to get
  it.

### Fixed

- **GPU name and VRAM on NVIDIA.** `/api/health` reports the GPU's name and
  its total and free VRAM from `nvidia-smi`, for the first GPU in
  `CUDA_VISIBLE_DEVICES` or GPU 0, so the sidebar, Settings and onboarding show
  them instead of only "cuda". Other GPUs still report `null`. (#17)
- **`SOUNDBOX_ALLOWED_HOSTS` behind a reverse proxy.** The server's `Host`
  check now accepts the names in `SOUNDBOX_ALLOWED_HOSTS`, so `soundbox` on
  `127.0.0.1` behind Caddy or nginx no longer answers 403 "Forbidden host" to
  every request. Before, the variable only reached CORS and `/mcp`. A bare
  `host` matches any port and `host:port` only that port, the same in every
  check. (#22)
- **Dev mode from another machine.** `npm run dev` passes
  `SOUNDBOX_ALLOWED_HOSTS` to Vite's `server.allowedHosts`, and a new
  `SOUNDBOX_DEV_HOST` sets the address Vite listens on. Both are unset by
  default, which keeps the dev UI on localhost. (#22)

## [0.2.0] - 2026-10-23

### Added

- **Compare voices.** The Voice Lab reads one line in two to four voices side
  by side, so a cast can be chosen by ear.
- **A new look.** Graphite surfaces with a faint teal cast, teal kept for what
  is sounding, selected or focused, each sound's own envelope as its icon, and
  mono numerals for times, seeds and sizes. Applied through the shared
  components, in both themes.
- **MCP progress notifications.** Tools that wait on a job (`generate`,
  `speak`, `speak_story`, `separate`, `export_story` and the rest) send
  `notifications/progress` when the request carries a `progressToken`, so a
  client with a short tool-call timeout no longer drops a long music render.
- **Docker.** `docker compose up -d --build` runs the server and web UI
  headless with the audio.cpp runtime inside; CPU by default, CUDA with
  `docker-compose.cuda.yml`. See `docs/INSTALL.md#docker`.
- 19 opt-in catalog entries for models that audio.cpp 0.9.2 runs: MiDashengLM-Gen
  and ControlFoley (sound effects), ACE-Step 1.5 XL Turbo and SFT, HTDemucs
  6-stem, MeanVC2, and TTS from Chatterbox Turbo, Kokoro, CosyVoice 3, Maya1,
  BreezeTTS 2, FireRedTTS3, VoxCPM 1, KittenTTS, MagpieTTS, KugelAudio,
  Irodori v4.1 Anime and Soprano. MiDashengLM-Gen, HTDemucs 6-stem and
  Chatterbox Turbo were run end to end. See `docs/new-models-2026-10.md`.
- `duration_option` catalog field, for a `gen` family that takes its length
  under its own option name. A `gen` entry with `supports.steps` or
  `supports.cfg` false is no longer sent a step count or guidance scale.
- **Several clips per voice.** A cloned voice can hold up to five clips of the
  same speaker, added by upload or recording in the Voice Lab's Clips dialog or
  by `POST /api/voices/{id}/samples`. They are levelled and joined into the one
  reference the model reads.
- **Reference clip checks and tidying.** A clip under 1 s, over 60 s or almost
  silent is refused with a reason. "Tidy the clip" cuts silence off the ends and
  pulls back a clipping peak, without making the clip louder.
- **Per-voice history.** Each voice card shows how many sounds were read in it
  and opens them; `GET /api/sounds?voice_id=` and the MCP `list_sounds` tool
  filter by voice.
- **Voice export and import** as a `.soundbox-voice.json` file with the clips
  inside.

### Fixed

- A line cast to a cloned voice is read on the model that voice was made on
  when no model is passed, instead of whichever model happened to be ready.
  In a story with mixed voices, each line uses its own voice's model.
- After the audio.cpp server restarts, a model Soundbox thought was still
  loaded is reloaded instead of every request failing with "unknown model id".
- `soundbox model install audiocpp` handles audio.cpp 0.9.x releases. It
  fetches the `cudart` runtime package beside a CUDA build. It picks the CUDA
  build the driver supports, matches Linux's `ubuntu` assets, and skips the
  `lib`, config and Colab packages, which contain no CLI.

## [0.1.0] - 2026-10-07

Initial public release, MIT-licensed. Everything below is new.

### Added

- **Sound effects** from a text prompt, with duration, seed, steps, CFG and
  negative prompt exposed; every generation is saved with its parameters so it
  can be regenerated, varied or reused.
- **Music**, instrumental or sung from a `[verse]`/`[chorus]` lyric sheet, with
  extend, cover and repaint on models that support them, and stem separation
  into drums, bass, vocals and other.
- **Speech and voices**: text-to-speech, voice cloning from a clip or the
  microphone, voice conversion, and a Voice Lab whose voices are cast onto
  lines of a multi-character script.
- **Studio**: a multi-track timeline with per-track effects, MIDI input, a
  piano roll, recording and one-click mixdown, plus an assistant chat that
  proposes edits as a plan you confirm.
- **MCP server** (21 tools) for Claude Code, Cursor and other MCP clients, an
  Agents page showing every call each client made, and an **HTTP API**
  (see `docs/API.md`).
- **Local model runtime** via [audio.cpp](docs/AUDIOCPP.md): one managed
  native binary with CUDA/HIP/Metal/Vulkan/CPU backends, no Python required.
- **Licences up front**: each model's licence and commercial-use status is
  shown before download, and non-commercial weights need explicit confirmation.
- **Local library**: one SQLite file and a folder of WAVs under `~/.soundbox`;
  works offline once weights are downloaded.
- **Desktop app** for Windows and macOS (Apple silicon and Intel), built on
  Tauri 2: an installer that carries its own Node and server, starts and
  supervises the server, and stops it on exit. Not signed yet.
- Optional local **artwork** (cover art, voice avatars) via stable-diffusion.cpp.

### Security

- Native binaries (`audiocpp_cli`, `llama-server`, `sd-server`) are verified
  against a published SHA-256 before install; unverifiable downloads are refused
  unless `SOUNDBOX_ALLOW_UNVERIFIED_BINARIES=1` is set.
- The server binds to loopback by default, rejects non-loopback `Host` headers,
  trusts only an allowlist of browser origins (its own, the Vite dev server and
  `SOUNDBOX_ALLOWED_HOSTS`), and requires JSON or an `X-Soundbox` header on
  mutating API requests.

[Unreleased]: https://github.com/Dimfantasy/Audream/compare/v0.8.0...HEAD
[0.8.0]: https://github.com/Dimfantasy/Audream/compare/v0.7.4...v0.8.0
[0.7.4]: https://github.com/Dimfantasy/Audream/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/Dimfantasy/Audream/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/Dimfantasy/Audream/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/Dimfantasy/Audream/compare/v0.6.13...v0.7.1
[0.6.13]: https://github.com/Dimfantasy/Audream/compare/v0.6.12...v0.6.13
[0.6.12]: https://github.com/Dimfantasy/Audream/compare/v0.6.11...v0.6.12
[0.6.11]: https://github.com/Dimfantasy/Audream/compare/v0.6.10...v0.6.11
[0.7.0]: https://github.com/Dimfantasy/Audream/compare/v0.6.10...v0.7.0
[0.6.10]: https://github.com/Dimfantasy/Audream/compare/v0.6.9...v0.6.10
[0.6.9]: https://github.com/Dimfantasy/Audream/compare/v0.6.8...v0.6.9
[0.6.8]: https://github.com/Dimfantasy/Audream/compare/v0.6.7...v0.6.8
[0.6.8]: https://github.com/Dimfantasy/Audream/compare/v0.6.7...v0.6.8
[0.6.7]: https://github.com/Dimfantasy/Audream/compare/v0.6.6...v0.6.7
[0.6.6]: https://github.com/Dimfantasy/Audream/compare/v0.6.5...v0.6.6
[0.6.5]: https://github.com/Dimfantasy/Audream/compare/v0.6.4...v0.6.5
[0.6.4]: https://github.com/HamSanders/soundbox/compare/v0.6.3...v0.6.4
[0.6.3]: https://github.com/HamSanders/soundbox/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/HamSanders/soundbox/compare/v0.6.0...v0.6.2
[0.6.0]: https://github.com/HamSanders/soundbox/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/HamSanders/soundbox/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/HamSanders/soundbox/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/HamSanders/soundbox/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/HamSanders/soundbox/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/HamSanders/soundbox/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/HamSanders/soundbox/releases/tag/v0.1.0
