# Victor 3.0 — upgrade notes

This document records the repository audit, what phase 1–3 work is now in the
code, how the new repositories are used, and what is still open.

## 1. Repository audit (before changes)

- **Desktop shell**: Electron `electron/main.cjs` (window, IPC, local API on
  `127.0.0.1:47821`, global shortcut `Ctrl+Alt+X`), `preload.cjs` exposes
  `window.radha`.
- **Brain**: `electron/brain.cjs` handled navigation, system control, search
  and tasks. The model call was a single request with no history. It only used
  an OpenAI-compatible key. There was no local model and no memory context.
- **Voice**: `src/lib/voice.ts` recorded one utterance per microphone press
  with a level gate and local Whisper transcription via `electron/speech.cjs`
  (sherpa-onnx, Whisper small int8). `src/lib/wakeWord.ts` looped record →
  transcribe → check the word "Victor". It did not keep a conversation open
  after one reply, had no barge-in, and did not stream audio for keyword
  spotting.
- **Store**: `electron/store.cjs` saved users, tasks, prefs, feedback and
  automation history to `radha-data.json`. No conversation history, no
  approved memory and no writing profile.
- **Automation**: `electron/automation.cjs`, `planner.cjs`, `skills.cjs`,
  `commands.cjs`, `browser.cjs`, `desktop.cjs`, `freefall.cjs` provide typed
  skills, risk levels (safe / sensitive / high / blocked), approvals and an
  audit log. Kept unchanged.
- **Gesture control**: `src/lib/handsfree.ts`, `vision.ts`, `electron/pointer.cjs`
  (MediaPipe in the window, OS pointer through `pointer.cjs`). Kept unchanged.
- **Frontend**: React pages under `src/pages`. Left sidebar scroll was fixed
  earlier. No memory page. Close button exited the app; there was no tray.
- **Third-party archives**: `new repos/*.zip` (15 archives) were outside the
  build.

## 2. What changed in this upgrade

### Phase 1 — Continuous voice (delivered in code)

- **Streaming keyword spotting**: `electron/wake.cjs` runs `KeywordSpotter`
  from sherpa-onnx on streamed 16 kHz PCM. Model:
  `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` in
  `electron/models/kws`. Keywords: `VICTOR`, `HEY VICTOR`, built with
  `scripts/kws-keywords.py`.
  Verified with the model test audio and with TTS audio ("Victor", "Hey Victor").
- **Continuous loop**: `src/lib/voiceLoop.ts` + `src/lib/voiceLoopCore.mjs`.
  States: off → standby → activated → listening → thinking → speaking.
  Wake word → short acknowledgement → listen → answer → speak → **listen again**
  automatically. A silent 15 s window returns to standby.
- **Barge-in**: while Victor speaks, the always-open microphone stream checks
  the level. Sustained speech (about 320 ms) stops the audio at once,
  discards the unfinished reply and captures the new utterance.
- **Microphone state and recovery**: state is always shown in the dock and
  orb; microphone errors return the loop to standby and show the real message.
  Mute stops the tracks and the engine. `Ctrl+Alt+M` (global) and the tray menu
  send the mute toggle.
- **Fallback**: if the keyword model is missing, the old local Whisper wake
  loop starts automatically, with clear status.

### Phase 2 — Conversation engine (delivered in code)

- **`electron/llm.cjs`**: provider layer for local Ollama
  (`http://127.0.0.1:11434/v1`), local llama.cpp server
  (`http://127.0.0.1:8080/v1`) and any OpenAI-compatible API. No hardcoded key.
  Provider order, timeouts, usage and latency reporting, real error list.
  Default local model is chosen from system RAM (`recommendedModel`).
- **`electron/conversation.cjs`**: per-user history (up to 400 turns stored,
  last 12 sent), memory and writing style in the system prompt, explicit
  "remember that …" handling. Follow-up questions work because earlier turns
  are sent to the model.
- **Clear failures**: if no model answers, Victor says what failed and how to
  fix it (for example `ollama pull llama3.2:3b`). It does not invent an answer.

### Phase 3 — Personalisation and memory (delivered in code)

- **`electron/memory.cjs`**: approved memories (preference / fact / style /
  correction), writing samples, a measured writing-style profile and
  conversation summaries. Everything can be listed and deleted.
- **My Memory page**: `src/pages/Memory.tsx` — add/delete memories, add
  writing samples, see the learned style, clear history, see integrated
  sources.
- **Memory off**: when "Remember my preferences" is off, nothing is saved to
  disk; turns stay in memory for the session only.
- **Message drafts**: `electron/compose.cjs` writes a draft with the learned
  style and the exact meaning. Victor shows the draft and never sends it;
  sending stays with the personal WhatsApp handoff and the approval gate.

### Background lifecycle

- Tray icon with menu (Open, Mute/Unmute microphone, Quit).
- Close button hides to tray when "Keep running in the tray" is on.
- Optional Windows startup (`app.setLoginItemSettings`).
- "Always listen for Victor" pref starts the voice loop after sign-in.
- `before-quit` stops the wake engine, tray, pointer, browser and stores.

### New repositories

All 15 archives are unpacked under `vendor/<name>` (ignored by git).
Runtime status is reported honestly in **My Memory → Integrated sources**:

| Source | State | Use |
| --- | --- | --- |
| sherpa-onnx | active | Local STT and keyword spotting (`sherpa-onnx-node`) |
| Silero VAD | active | `silero_vad.onnx` in `electron/models/vad/`; loaded through `sherpa-onnx-node` Vad in `electron/audio/vad.cjs` |
| Ollama | active | Local LLM through its OpenAI-compatible API |
| llama.cpp | active | Local LLM server through its OpenAI-compatible API |
| openWakeWord | reference | No trained model in the archive; KWS used instead |
| Piper TTS | reference | Not built; Windows SAPI or ElevenLabs is used |
| FFmpeg | reference | App already uses `ffmpeg-static` |
| MoviePy | reference | Media edits use ffmpeg skills |
| Mem0 | reference | Native approved-memory store is used |
| LiveKit Agents | reference | Voice loop is native Electron |
| Pipecat | reference | Same reason |
| browser-use, Playwright, pywinauto, xa11y | reference | Built-in browser/skills are used |

## 3. Files

New: `electron/wake.cjs`, `electron/llm.cjs`, `electron/memory.cjs`,
`electron/conversation.cjs`, `electron/compose.cjs`,
`electron/integrations.cjs`, `src/lib/voiceLoop.ts`,
`src/lib/voiceLoopCore.mjs`, `src/lib/voiceLoopCore.d.mts`,
`src/pages/Memory.tsx`, `scripts/kws-keywords.py`,
`docs/VICTOR3.md`, `tests/victor3.test.mjs`.

Changed: `electron/main.cjs`, `electron/preload.cjs`, `electron/brain.cjs`,
`electron/store.cjs`, `src/components/RadhaDock.tsx`,
`src/components/Sidebar.tsx`, `src/pages/Settings.tsx`, `src/App.tsx`,
`src/lib/bridge.ts`, `src/lib/types.ts`, `.gitignore`, `README.md`.

No new npm dependency was added.

## 4. Setup

1. `npm install`
2. Local STT model (existing PC): `electron/models/whisper-small/`.
3. Wake word model (already installed here):
   download `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2` from
   the sherpa-onnx `kws-models` release into `electron/models/kws/`.
   The keyword file `keywords-victor.txt` is built by:
   `python scripts/kws-keywords.py <tokens.txt> <bpe.model> <out.txt> VICTOR "HEY VICTOR"`
   (needs `sentencepiece` at build time only).
4. For local conversation without cloud credits: install Ollama, run a model
   (`ollama pull llama3.2:3b` on 8–16 GB RAM), then choose **Local Ollama** or
   **Auto** in Settings → AI model. A llama.cpp server on port 8080 also works.
   A cloud key stays optional.

## 5. Not done yet (honest limits)

- The full 10-minute live conversation test with a human voice and real
  microphone was not run here. The loop logic and keyword model were tested,
  and TTS audio woke the engine.
- The model's streaming keyword spots "Victor" in the audio it hears; if the
  user says "Victor, open Chrome" without a short pause, the start of the
  instruction can be missed. Say "Hey Victor", wait for the reply, then speak.
- LLM response streaming is not shown in the UI yet; Victor speaks after the
  full answer arrives.
- No prebuilt Piper binary, no compiled llama.cpp/ollama, no Python runtimes
  for LiveKit/Pipecat/mem0/pywinauto are wired. Those sources are in
  `vendor/` for reference only.
- Browser automation (browser-use/Playwright) and accessibility automation
  (xa11y/pywinauto) are still the built-in `browser.cjs` and `skills.cjs`.
- Task checkpoints between restarts and binding approvals to exact actions
  were not extended in this pass; existing approval and audit rules remain.
- Gesture engine tuning (Phase 6) and a full navigation merge were not done;
  the new My Memory and Victor Conversation entries were added without
  removing existing pages.

## 6. Voice intelligence update

Goal: focus on the enrolled user's voice, reject background noise, and stop
other speakers or background audio from running commands. Processing stays
local. No new npm dependency was added.

### What runs now

- **Capture (`src/lib/audio/capture.ts`, `public/audio/victor-audio-worklet.js`)**:
  one microphone session at a time. The chosen microphone is requested by
  device id; the real settings come from `track.getSettings()` (sample rate,
  channels, echo cancellation, noise suppression, automatic gain). An
  AudioWorklet removes DC offset and rumble below 80 Hz and sends 100 ms
  frames at 16 kHz. ScriptProcessor is only a fallback if the worklet fails.
  Microphone disconnect is reported and recovered.
- **Adaptive voice activity (`src/lib/audio/vadCore.mjs`)**: each frame is
  scored by level above a learned noise floor, spectral flatness and
  zero-crossing rate, with hysteresis and an 800 ms pause rule. The noise
  floor rises slowly while nobody speaks, so loud background talk cannot
  quickly widen the gate. This replaces the old fixed RMS threshold for
  dictation and barge-in, and feeds the live values in Voice Center.
- **Silero VAD (`electron/audio/vad.cjs`)**: `sherpa-onnx-node` Vad with
  `electron/models/vad/silero_vad.onnx`. `electron/speech.cjs` runs it on
  every recording before Whisper and returns `reason: "no-speech"` for
  silence, clicks and noise. Whisper never sees those recordings, so it
  cannot invent words from static or music.
- **Noise suppression (`electron/audio/denoise.cjs`)**: local GTCRN model
  `electron/models/denoise/gtcrn_simple.onnx` at 16 kHz. It cleans the
  recording before Whisper when **Noise suppression** is on. If the model is
  missing or fails, the original audio is used. The microphone track also
  requests echo cancellation and noise suppression from Windows.
- **Voice profile (`electron/audio/speaker.cjs`)**: a WeSpeaker CAM++ speaker
  vector model (`electron/models/speaker/wespeaker_en_voxceleb_CAM++_LM.onnx`)
  through `sherpa-onnx-node` SpeakerEmbeddingExtractor. The user records 2–3
  clean samples. The app checks sample consistency, averages the 512-number
  vectors and stores one normalised vector in `victor-voice-profile.dat` in
  the app data folder. Electron `safeStorage` encrypts it with Windows DPAPI
  when available. No voice recording is stored. Delete removes the file.
- **Voice focus**: when a profile exists and Voice focus is on, the live
  loop checks the last 4 s of microphone audio when the keyword fires, and
  every recording is checked before its text is used. `match` runs normally;
  `uncertain` asks the user to repeat; `none` drops the speech and writes an
  audit entry. The sensitivity slider maps to the cosine threshold. A voice
  match is a quality signal only and never approves a sensitive action.
- **Wake event wiring**: `src/lib/voiceLoop.ts` now subscribes to the main
  process `voice:wake` event from keyword spotting and calls `triggerWake`.
  Before this change the event was sent but not handled by the loop.
- **Victor Voice Center (`src/pages/Voice.tsx`)**: new sidebar page and tray
  item. It shows live microphone level, noise floor, signal-to-noise, speech
  confidence, VAD state, real track settings, capture path, engine readiness,
  the last verified transcript, last transcription time, and the last real
  speaker score. Until a measurement exists it says **Not measured yet**.
  Controls: microphone selection, 5 s microphone test, speech test, noise
  suppression, voice focus, sensitivity, language, always-listening,
  recording and saving the voice profile, deleting it, restoring defaults,
  and disabling always-listening.

### The `voice recognition` folder

Sources in the project-root `voice recognition` folder are listed by
`electron/integrations.cjs` as `voiceSources` and shown in **My Memory →
Integrated sources** with their real state:

| Source | State | Use |
| --- | --- | --- |
| Silero VAD | active | `silero_vad.onnx` copied to `electron/models/vad`; run by `electron/audio/vad.cjs` |
| `@workadventure/noise-suppression` | reference | Source and DTLN/DeepFilterNet models kept for study. The app uses its own AudioWorklet and GTCRN denoise instead. |
| RNNoise | reference | Not compiled (needs MSVC). GTCRN is used. |
| DeepFilterNet | reference | Not built (Rust/Python, 48 kHz). GTCRN is used. |
| SpeechBrain (ECAPA-TDNN) | reference | Not loaded (needs Python/PyTorch). WeSpeaker CAM++ ONNX speaker vectors are used. |
| pyannote.audio | reference | Not loaded. Multi-speaker diarisation is a future step. |
| pywebrtc-audio | reference | Not loaded. Track echo cancellation and the local pipeline are used. |

### Measurements from this session

All values below come from real runs on this PC, not estimates:

- Silero VAD on a 2.3 s speech sample: 1682 ms of speech, 1 segment,
  about 34 ms processing. On a 3 s pure-noise recording: 0 ms speech,
  `no-speech`, no Whisper call.
- Speaker vectors on two samples of the same speaker: consistency 0.643;
  verifying the same speaker scored 0.906 (match); another speaker scored
  0.246 (none). Default thresholds: match 0.50, uncertain 0.36.
- GTCRN denoise (after model load): 9.77 s recording cleaned in 647 ms;
  the transcript stayed correct. With denoise off, same text in 4161 ms;
  with denoise on, 4397 ms on the first run (model load included).
- Adaptive VAD test signals: quiet hiss (−64 dB) and a loud broadband fan
  (−27 dB) were not classed as speech; a speech-like voiced signal reached
  confidence 1.0 and ended after the pause. 6/6 audio tests pass.

### Honest limits

- Real microphone tests (quiet room, fan, keyboard, television, music,
  overlapping speakers, quiet speech, different distances) and WER/CER,
  false-wake, false-speaker-accept numbers were **not measured** here.
- The Electron window, live microphone, wake keyword and Voice Center UI were
  not run in this session. Only the engines, pipeline and build were checked.
- A single laptop microphone cannot reliably separate two overlapping
  voices. Voice focus is probabilistic; an uncertain result asks for a
  repeat.
- The renderer adaptive VAD is a signal heuristic. Silero VAD validates each
  finished recording, not every live frame.
- Streaming speech recognition is not implemented. The app keeps offline
  Whisper-small; no streaming ASR model was added.
- Noise suppression adds about 0.1–0.7 s per recording. Turn it off in Voice
  Center if speed matters more than cleaning.
- Hindi and Indian English accuracy was not benchmarked.

### Model files (gitignored)

`electron/models` is ignored by git. Restore or download:

- `electron/models/denoise/gtcrn_simple.onnx` from the sherpa-onnx
  `speech-enhancement-models` release.
- `electron/models/speaker/wespeaker_en_voxceleb_CAM++_LM.onnx` from the
  sherpa-onnx `speaker-recongition-models` release.
- `electron/models/vad/silero_vad.onnx` from the same Silero VAD folder.

### New files in this pass

`electron/audio/vad.cjs`, `electron/audio/denoise.cjs`,
`electron/audio/speaker.cjs`, `public/audio/victor-audio-worklet.js`,
`src/lib/audio/vadCore.mjs`, `src/lib/audio/vadCore.d.mts`,
`src/lib/audio/capture.ts`, `src/lib/audio/voiceProfile.ts`,
`src/lib/audio/telemetry.ts`, `src/pages/Voice.tsx`, `tests/audio.test.mjs`.

Changed: `electron/speech.cjs`, `electron/main.cjs`, `electron/preload.cjs`,
`electron/store.cjs`, `electron/integrations.cjs`, `src/lib/voice.ts`,
`src/lib/voiceLoop.ts`, `src/lib/bridge.ts`, `src/lib/types.ts`,
`src/lib/webBridge.ts`, `src/state/AppContext.tsx`, `src/App.tsx`,
`src/components/Sidebar.tsx`, `src/components/RadhaDock.tsx`,
`src/pages/Memory.tsx`.

---

## Victor 3.1 — Desktop intelligence and automation repair

This pass repairs the gaps in the Complete Desktop Intelligence and
Automation Repair Plan. The app keeps the Dr Doom name, the Victor name,
the `radha-data.json` file, the existing IPC names, `window.radha` and the
`RADHA_*`/`DRDOOM_*` environment names. No new npm package was added.

### 1. Local model manager

`electron/modelManager.cjs` is new. It checks Ollama's native API, tests for
the requested model, warms a model up, passes `keep_alive`, streams tokens,
supports cancellation, and keeps connection, model-load, first-token, idle
and total timeouts separate. A failed model is tried with the installed
fallback (smallest installed model, or `llmFallbackModel`). Every failure
has a code (`not-running`, `model-missing`, `load-timeout`,
`first-token-timeout`, `generation-timeout`, `total-timeout`, `cancelled`,
`empty`, `http-error`).

`electron/llm.cjs` streams `chat` deltas (`chat:delta`, `chat:reset`) and
returns the attempts list. The dock shows the live reply and the model
health line; Stop or Escape cancels the request. Conversation history is
kept per user and sent as a message array on each turn.

Basic commands, files, web and writing do not depend on the model. If the
model fails or is stopped, the reply explains the real reason (missing
model, Ollama not running, timeout) instead of saying the task was not
understood.

### 2. Web research

`electron/web.cjs` now has real search providers: a SearXNG JSON adapter
(set the instance address in Settings → Web research, or `DRDOOM_SEARXNG_URL`),
DuckDuckGo HTML parsing, and a Wikipedia API fallback. It removes duplicate
results, ranks them, reads the top pages with a local HTML reader
(article text and publication date, scripts/nav/footer dropped), and returns
numbered sources with links. Research works without Ollama: with a healthy
model it asks the model to summarise from the numbered sources; otherwise it
returns an extractive summary with `[n]` citations. Web content is treated
as untrusted text, and URLs pointing to localhost, private networks or file
schemes are blocked.

The `search_web` skill uses this engine instead of opening Google. Natural
requests such as "Tell me about Elon Musk", "What's the latest in
technology?", "Explain how quantum computers work" and "Find the official
documentation for React" route to research.

### 3. File intelligence

`electron/files.cjs` and `electron/office.cjs` are new. The engine indexes
the standard folders plus user-approved folders and drives. Recursion is up
to 12 folders deep (no old depth-3 limit), with a 60,000-file ceiling and a
20,000 ceiling per root. Roots are served in turn so one large folder (for
example Downloads) cannot take the whole limit from an approved folder.
Approved folders are indexed first and content indexing reads text and
Office files before PDFs.

The index stores names, paths, sizes, dates and extracted text snippets
(bounded per run). Search covers names, content, dates and file type. Files
that match several results are all returned; Victor does not pick one
silently. Reading keeps page, sheet and slide references. Excel cells
(`.xlsx`) and PowerPoint slides and notes (`.pptx`) are read natively with a
ZIP/XML reader. PDF, Word, CSV, JSON, HTML, code, text and OCR image reading
use the extended `electron/extract.cjs`.

Path checks use real paths and approved roots. Windows internals, AppData,
`node_modules`, `.ssh`, `.aws`, credential stores and files named like
passwords/credentials/secrets/tokens/keys are always refused. Approving the
whole system drive is refused. Protected folder and file checks were tested.

Skills now use this engine for find, open, latest, read, summarise, section,
page and compare requests. A folder picker button adds approved folders in
Settings → File access.

### 4. Notepad and text interaction

`electron/textEngine.cjs` is new. Writing requests create a verified text
document in `Documents/Victor Writer`, open it in Notepad, and can then be
edited by voice: make a paragraph longer or shorter, replace words, change
tone, copy, select text, undo and save. Edits are written back to the same
file and verified by reading it again. Simple requests use a template when
no model is healthy, so writing does not wait for Ollama.

Text selection and clipboard actions (select all, select paragraph,
select sentence, copy, cut, paste, undo, save) act on the target window only
after a window check. Terminals (`cmd`, PowerShell, Windows Terminal) and
Explorer are blocked; Notepad and user windows pass. Clipboard access is
only on explicit request; nothing monitors the clipboard in the background.

### 5. WhatsApp and communication

`electron/comms.cjs` is new. Contacts are stored locally per user
(Settings → WhatsApp contacts). Victor resolves the exact contact; a partial
name with more than one match asks the user to say the full name. Drafting
uses the approved writing style samples and the person's name. A style check
covers length, contractions, emoji, exclamation marks, tone, greeting and
capitalisation. Meaning is checked separately from style. At most two
revisions are made; a revision that loses the meaning is rejected. The
preview shows recipient, message, style check, meaning check, recipient
verification and "Message approval: Required". Nothing is sent until the
user explicitly approves. After approval Victor opens the official
`https://wa.me/<phone>?text=...` link; it does not press send and reports the
result as awaiting confirmation, not as sent.

### 6. Task execution and no dashboard redirects

The old `draft-task` redirect to the New Task page was removed from the
brain, renderer bridge and AppContext. Requests execute in the conversation:
writing in Notepad, file reading, research, multi-step commands ("then"),
and follow-up edits. Approvals are queued and persisted in
`store.data.pendingAutomation`, restored at startup, and duplicate requests
are not queued twice.

### 7. Security

The exposed ElevenLabs build key was removed from `electron/config.cjs`.
The old saved build key is cleared from profiles on load. Set
`ELEVENLABS_API_KEY` in the environment or enter a key in Settings; without a
key Victor uses the Windows voice. **Revoke or rotate the old key in the
ElevenLabs account.** It was in source code and must be treated as exposed.

Sensitive actions still need approval: sending messages, deleting files,
uploads and similar actions. No admin shell or arbitrary script execution
was added.

### 8. `controlling/` folder integration

The archives from the `controlling/` folder in the project root were
unpacked to `vendor/controlling/` (gitignored, with `controlling/` itself).
They are listed in Settings → Memory sources as `controlSources` with their
real state:

- **Active:** Ollama runtime (the app calls the installed Ollama API through
  the new model manager).
- **Reference only, not installed or bundled:** ollama-js (native fetch used
  instead), SearXNG (adapter exists; needs your instance URL), Mozilla
  Readability (local reader used instead), fast-glob (native fs index),
  Chokidar (index refreshed on start/on demand), FlaUI (window checks use
  PowerShell Win32 calls; .NET not built), MarkItDown (native extractors
  used), PyMuPDF (pdfjs and Tesseract used).

Each row explains what the app uses instead and why.

### New files in this pass

`electron/modelManager.cjs`, `electron/web.cjs` (rewritten),
`electron/files.cjs`, `electron/office.cjs`, `electron/state.cjs`,
`electron/textEngine.cjs`, `electron/comms.cjs`, `tests/system.test.mjs`.

Changed: `electron/llm.cjs`, `electron/brain.cjs`, `electron/compose.cjs`,
`electron/extract.cjs`, `electron/automation.cjs`, `electron/planner.cjs`,
`electron/skills.cjs`, `electron/main.cjs`, `electron/preload.cjs`,
`electron/config.cjs`, `electron/store.cjs`, `electron/conversation.cjs`,
`electron/integrations.cjs`, `src/lib/types.ts`, `src/lib/bridge.ts`,
`src/lib/webBridge.ts`, `src/state/AppContext.tsx`,
`src/components/RadhaDock.tsx`, `src/pages/Settings.tsx`,
`src/pages/Memory.tsx`, `.gitignore`, `docs/VISION.md`.

### Test evidence from this pass

- `npm test`: **108 tests passed, 0 failed** (102 previous + 6 new system
  tests).
- New tests cover: model tags, warm-up and keep-alive, load timeout,
  streaming, first-token timeout, cancellation, missing model, installed
  fallback, all-models-missing error, server-not-running error, OpenAI SSE,
  two-turn conversation history; web results, duplicate removal, page text
  and date, source links, URL safety, search failure; deep file search,
  content search, approved-folder enforcement, protected paths, latest
  file, `.xlsx` cells and `.pptx` slides/notes, CSV and HTML; template
  document writing, verified edits and replace, target-window blocking;
  contact ambiguity, style and meaning checks, two-revision limit, approval
  queue, duplicate prevention and denial; intent routing, planner routes,
  no `draft-task` redirect, no embedded key, old key cleanup and the nine
  controlling sources.
- `npm run build` (`tsc --noEmit && vite build`): passed.

### Honest limits and what was not verified

- The Electron window, Notepad typing and selection, clipboard actions,
  live WhatsApp opening, F-key/undo key behaviour, live microphone, wake
  word and the new Settings panels were **not run in this session**. Only
  engines, wiring, build and tests were checked. Try these on the Windows
  desktop.
- WhatsApp uses the official `wa.me` handoff. Victor cannot confirm that
  the message was sent; you press send in WhatsApp. Personal WhatsApp and
  the Business Cloud API are separate; no Business API is connected.
- SearXNG is not bundled. Without a SearXNG URL, web search uses DuckDuckGo
  HTML and Wikipedia, which can fail if those sites are blocked or change
  their markup.
- OCR, PDF text extraction and Office parsing run locally and keep the
  previous size and page limits. OCR speed and accuracy on scanned files
  were not measured here.
- File indexing of very large folders runs in the background. The first
  index on a PC with a very large Downloads folder can take time; results
  shrink to the stated limits and `truncated` is reported.
- `vendor/controlling/` holds the unpacked reference sources (about 267 MB)
  and is ignored by git. Only the listed native engines are active.
- The exposed ElevenLabs key must be revoked or rotated by you; removing it
  from the code does not make the old key safe.

---

## Victor 3.2 — Voice engine overhaul

This pass repairs the four voice problems reported with the Settings
screenshot: repeated "No microphone was found" toasts, ElevenLabs falling
back to a Windows voice, wake word needing several attempts, and the missing
voice-controlled pointer. The app name (Dr Doom), `radha-data.json`, IPC
names, `window.radha`, `RADHA_*`/`DRDOOM_*`, the white/orange palette and the
internal `coordinator` id are unchanged. **No npm package was added.**

### Root causes found

1. **Repeated microphone toasts**: `voiceLoop.ts` had a 1-second
   `micRetryTimer` that re-ran `startMic`; every failure called
   `handlers.onError` and showed a new toast with a unique id. `voice.ts`,
   `voiceLoop.ts`, tests and voice profile also called `createMicCapture`
   separately, so each feature opened its own stream.
2. **ElevenLabs**: the frontend returned a fallback to Windows whenever
   ElevenLabs produced no audio; the backend retried the default voice
   silently; the model and voice settings were hardcoded; speech used the
   non-streaming endpoint; the key was stored in profile prefs and sent to
   the renderer.
3. **Wake word**: wake audio arrived in 100 ms blocks, `wakePending` could
   swallow an early hit, and the speaker check rejected `uncertain` matches,
   asking the user to say "Victor" again.
4. **Voice pointer**: no dedicated controller existed in the current UI
   build; only the MediaPipe hand engine reached the pointer bridge, and
   hands-free voice dictation competed with the always-listening loop for
   the single microphone stream.

### Architecture now (one of each)

- **One Microphone Manager** — `src/lib/audio/micManager.ts` with pure state
  in `micCore.mjs`. Discovers devices at start without asking permission,
  opens one shared stream lazily, ref-counts leases for the wake loop,
  dictation, mic test, voice profile and hands-free commands, fans frames to
  all leases, reacts to `devicechange`, and releases the stream when the
  last lease ends. Handles unavailable, permission denied, busy, disconnected
  and unsupported states, plus recovery when a device returns.
- **One notification manager** — `src/lib/notifications.mjs`, wired in
  `AppContext`. Every voice/microphone error has a stable id
  (`microphone-device-unavailable`, `microphone-permission-denied`,
  `microphone-device-busy`, `microphone-device-disconnected`,
  `microphone-unsupported`, `voice-elevenlabs`, `voice-fallback`). Repeats
  update the same row; a new row appears only after the old one is resolved
  or dismissed and a new failure happens. Toasts have a dismiss button;
  sticky errors stay until dismissed or solved.
- **One central TTS engine** — `electron/voice.cjs` + `src/lib/voice.ts`.
  ElevenLabs streams from
  `/v1/text-to-speech/{voice_id}/stream?output_format=mp3_44100_128&optimize_streaming_latency=2`
  with `xi-api-key`, the selected voice and model, and saved stability,
  similarity, style and speed. The renderer plays chunks through MediaSource
  (blob playback as a safety fallback). Cancellation stops both the main
  stream and playback; a new speech request stops the old one first. 401,
  402, 403, 404, 429 and 5xx map to separate messages. There is no silent
  default-voice retry. Windows fallback runs only when
  `voiceFallbackEnabled` is explicitly on; otherwise the state becomes
  "silent" and one sticky error is shown. An explicitly selected `win:`
  voice is offline speech, not fallback.
- **Secure key vault** — `electron/voiceKey.cjs` uses Electron
  `safeStorage` (base64 fallback only in plain Node tests) in
  `victor-eleven-key.dat`. Preload/settings expose only `keyStatus`,
  `keySet`, `keyClear`, a mask and `hasKey`. `publicProfile` strips the raw
  key; legacy prefs keys migrate to the vault at start. The Settings input is
  never prefilled.
- **One wake-word engine** — the existing local sherpa-onnx KeywordSpotter
  (`electron/wake.cjs`). Picovoice Porcupine was **not** added: it needs an
  AccessKey and a new native package, which breaks the no-new-npm-libraries
  rule for this pass. The local engine is already bundled and tested. Wake
  audio now uses 640-sample (40 ms) frames, sensitivity maps to keyword
  score/threshold, an 850 ms debounce prevents a double activation, and a
  clear non-match is the only speaker rejection at wake time (uncertain
  wakes; the transcript check still protects actions).
- **One conversation controller** — `voiceLoop.ts` keeps one shared mic
  lease for standby and barge-in and borrows the same stream for dictation.
  A wake plays one acknowledgement ("Yes boss, I'm listening."), listens for
  the instruction, answers through central TTS, and keeps listening for
  follow-ups without another wake word. A silent follow-up returns to
  standby with no toast. Barge-in stops speech at once. `RadhaDock` claims
  the voice conversation so hands-free voice commands yield while
  always-listening is active. Turning always-listening off releases the loop
  lease, which stops the shared stream when no other feature needs it.
- **Dedicated Voice Pointer Controller** — `src/lib/voicePointerCore.mjs` +
  `src/lib/voicePointer.ts`. Parses activate, disable, move up/down/left/
  right (optional distance), stop, click, double click, right/context click,
  scroll up/down, drag/start dragging, release, increase/decrease speed.
  Movement is eased over rAF and sent through `pointerMoveBy`; speed, move
  distance, smooth time, scroll step, priority and spoken on/off feedback are
  saved in prefs. Stop cancels the motion loop; disable releases a button
  only when this controller owns it; `handsfree:stop` disables it.
- **Input arbitration** — `src/lib/inputArbiter.mjs` is shared by both
  pointer controllers. With voice priority and voice pointer on, gesture
  move/click/scroll requests are refused; with gesture priority and an
  active hand, voice requests wait. Stop and release always pass, and a
  held mouse button has one owner only. The Dock, Settings and Voice Center
  show which controller is active.

### UI changes

- **Settings → Victor's voice**: secure key input (save/remove, never
  prefilled), model select, stability/similarity/style sliders, Windows
  fallback switch (off by default), Test ElevenLabs, Test voice, Test
  microphone, Test wake word, wake sensitivity, voice pointer status and
  Activate/Disable buttons. Chips separate ElevenLabs connected,
  unavailable, Windows fallback active and local silent standby.
- **Victor Dock**: pointer toggle and status chip, TTS status line, voice
  pointer commands handled before the normal brain, one notification row per
  problem with dismiss, always-listening switch now stops loop capture and
  persists the pref.
- **Victor Voice Center**: shared-manager microphone status, Test wake word,
  Test ElevenLabs, voice pointer card with Activate/Disable, stop and
  directional test buttons, speed/distance/smooth/scroll controls, priority
  select and feedback switch; sensitivity slider.
- **New Task / hands-free**: both use the shared local dictation stream (the
  browser SpeechRecognition path is no longer used by them).

### Files

- New: `electron/voiceKey.cjs`, `electron/wake.cjs`,
  `src/lib/notifications.mjs` + `.d.mts`,
  `src/lib/audio/micCore.mjs` + `.d.mts`,
  `src/lib/audio/micManager.ts`, `src/lib/inputArbiter.mjs` + `.d.mts`,
  `src/lib/voicePointerCore.mjs` + `.d.mts`,
  `src/lib/voicePointer.ts`, `src/lib/wakeTest.ts`,
  `tests/voice-engine.test.mjs`.
- Changed: `electron/voice.cjs`, `electron/main.cjs`,
  `electron/preload.cjs`, `electron/store.cjs`, `src/lib/voice.ts`,
  `src/lib/voiceLoop.ts`, `src/lib/voiceLoopCore.mjs` + `.d.mts`,
  `src/lib/audio/capture.ts`, `src/lib/audio/voiceProfile.ts`,
  `src/lib/handsfree.ts`, `src/lib/types.ts`, `src/lib/bridge.ts`,
  `src/lib/webBridge.ts`, `src/state/AppContext.tsx`,
  `src/components/RadhaDock.tsx`, `src/components/UI.tsx`,
  `src/pages/Settings.tsx`, `src/pages/Voice.tsx`, `src/pages/NewTask.tsx`,
  `src/styles/polish.css`, `docs/VICTOR3.md`.

### Test evidence from this pass

- `tests/voice-engine.test.mjs`: **23 tests passed, 0 failed.** Covers
  notification dedupe/update/resolve; mic error mapping, state dedupe,
  recovery and shared-manager wiring; all pointer commands, settings
  clamps, smooth move distance and speed, arbiter conflicts; conversation
  core ack/follow-ups/silent turn/barge-in/standby; wake sensitivity,
  debounce and first-attempt rejection rule; mock ElevenLabs server tests
  for streaming URL/headers/body, selected voice with no default retry,
  cancellation, 401/402/403/404/429/500/503 messages, voice/model
  validation, connection + speech test, no-key and no silent fallback;
  secure key vault masking/migration/no disk plaintext; TTS payload;
  UI/wiring checks.
- `npm test`: **131 tests passed, 0 failed** (108 previous + 23 new).
- `npm run build` (`tsc --noEmit && vite build`): passed.

### Honest limits and what was not verified

- The Electron window, real microphone hot-plug, audible ElevenLabs
  streaming playback and real wake-word accuracy were **not run in this
  session**. The mock-server tests prove request/error/stream wiring only;
  try a real "Victor" and a real voice in the Windows app.
- Voice pointer movement/click/scroll/drag was verified at the parser,
  motion-math, arbiter and bridge-call level, not by moving the real Windows
  cursor here. Preview/browser mode reports the pointer as unavailable.
- Porcupine is not integrated; the local sherpa-onnx engine is used instead.
  Wake accuracy in noise and the best sensitivity for your room still need
  a live check.
- Always-listening off stops the voice loop's lease. If the separate
  hands-free pointer is also on, that engine keeps its own microphone for
  voice commands until it is turned off too.
- MediaSource mp3 streaming in Electron was not exercised with real audio
  bytes; if a stream fails to append, the code falls back to blob playback.
- ElevenLabs voice lists are male-only as before; the key and quota remain
  on the user's account, and the old exposed key should be rotated if it was
  ever committed.

