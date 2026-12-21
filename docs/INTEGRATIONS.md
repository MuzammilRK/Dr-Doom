# Integration map

This app uses the two source folders in this project where they fit. It does not
copy whole projects, because most of them are separate Python tools with their
own runtimes and keys.

## repo/

| Source | Used for | Where in Victor |
| --- | --- | --- |
| `ultron-by-sagar-builds-main/lib/orbScene.ts` | The 3D orb UI. Copied and adapted with an audio amplitude so the ball vibrates with Victor's voice, plus a lower bloom for a softer look. | `src/lib/orbScene.ts`, `src/components/Orb.tsx` |
| `Ari-VoiceCommand-main` | Reference for the ElevenLabs voice, wake word and turn-taking design. No code copied. | `electron/voice.cjs`, `src/lib/voice.ts`, `src/components/RadhaDock.tsx` |
| `PersonalJarvis-main`, `AskRex-Assistant-master` | Reference for desktop assistant screens and tool layouts. No code copied. | screens in `src/pages/` |

## user ai agents/

| Source | Used for | Where in Victor |
| --- | --- | --- |
| `browser-use-main`, `firecrawl-main` | These describe web reading and scraping. Victor implements the same role as a small, key-free web search tool instead of running those Python stacks. | `electron/web.cjs` |
| `agents-main`, `AutoGPT-master` | Reference for the agent loop: plan, act, verify, retry, save state. Victor's engine is a smaller local version of that loop. | `electron/engine.cjs` |
| `langchain-master` | Reference for structured agent outputs and checkpoints. | `electron/engine.cjs`, task records in `electron/store.cjs` |
| `awesome-llm-apps-main`, `taste-skill-main` | Reference for UI patterns and prompt structure. | `electron/brain.cjs`, `src/pages/` |

The other folders (`NeMo-Relay`, `orca`, `aerial-*`, `gemini-cli`, `hermes-agent`,
`superpowers`, and so on) are separate products with their own runtimes. They are
not linked into this build.

## What is local and what needs a key

- Planning, agents, verification, recovery, file output and audit logs run locally in the Electron main process.
- The AI model is optional. Without a key, Victor uses an offline extractive writer.
- OCR runs locally with Tesseract (`electron/ocr.cjs`). The English model is in `electron/ocr-data`, so scanned PDFs and images need no key and no internet. PDF pages are rendered with `@napi-rs/canvas`; each OCR page keeps its page number, so verification evidence still shows "file p.N".
- ElevenLabs is used only for the optional voice (text-to-speech). This build carries the team key in `electron/config.cjs`; the voice list in Settings comes from the real ElevenLabs account (`/v1/voices`), and Settings shows the remaining free credits (`/v1/user/subscription`). If the chosen voice is not in the account, Victor retries once with the default voice. Only male voices are listed (ElevenLabs voices with gender male, and the offline Windows male voices such as David, Mark and Ravi). On quota, auth or network errors it does not retry; Victor reports why and speaks with the male offline voice David through `electron/tts.ps1`. If the selected voice is a Windows voice, ElevenLabs is not called at all.
- Speech-to-text runs on this PC with sherpa-onnx and the Whisper small int8 model (`electron/speech.cjs`, `electron/models/whisper-small`). It uses no API key, no credits, no LLM and no network. The microphone only puts text in the input box; the user presses Send or Enter.
- Camera and hand gestures run locally with MediaPipe (`src/lib/vision.ts`). The gesture model and wasm are in `public/models` and `public/mediapipe`, so no key and no internet are needed. See `docs/VISION.md`.
- "Victor, look at this" needs a model key in Settings. It sends one picture and nothing else.
- The local backend listens on `127.0.0.1:47821` (`electron/server.cjs`). It is loopback only and stops with the app. It also serves `/api/skills`, `/api/system` and `/api/command` for the system-control layer.
- System control runs through fixed skills in `electron/skills.cjs`. See `docs/SYSTEM_CONTROL.md` for the archive decisions, the levels and the limits.
