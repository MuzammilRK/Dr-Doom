# Victor Vision: camera, gestures and voice

Victor can see you through the PC camera and follow your hands. The work runs
inside the app window with MediaPipe. No Python service and no cloud key are
needed for the camera.

## What the folder gave us

`computer vision/` holds five archives. We opened each one and marked the parts
we keep, adapt or replace.

| Archive | What it is | Decision |
| --- | --- | --- |
| `GestureHud-main` | Python, MediaPipe Hands, Win32 mouse input | **Adapt.** Keep the pinch state machine, the one-euro filter and the cooldown rules. Port them to `src/lib/vision.ts`. |
| `hand-gesture-controller-main` | Python, gesture poses and scroll poses | **Adapt.** Keep the pose tests and the thresholds in `config.py`. Port the scroll dead zone and the finger-shape tests. |
| `mediapipe-master` | MediaPipe source and Swift/Python tasks | **Keep as reference.** We use the official web package instead of building it. |
| `mediapipe-samples-web-main` | MediaPipe web samples | **Reference.** Shows the same web runtime we use. |
| `opencv-5.x` | OpenCV source | **Replace.** OpenCV is not needed for hand landmarks in the web runtime. |

The folder is Python, and the plan allows the in-window path: "If the folder is
written in JavaScript, run vision inside the app window instead of the Python
service." We use the same pose logic, in TypeScript, so the app needs no
separate process or Python install.

Files we ship for vision:

- `public/models/gesture_recognizer.task` — MediaPipe gesture model, 8.4 MB, runs offline.
- `public/mediapipe/wasm/*` — the MediaPipe runtime, copied from the npm package.

## Gestures

| Gesture | Action |
| --- | --- |
| Open palm, held 1 s | Start or pause gesture mode |
| Closed fist, held 0.6 s | Pause gesture mode |
| Open palm swipe left / right | Next or previous screen |
| Victory sign up / down | Scroll the page |
| Thumb and index pinch | Select the control under your hand |
| Thumb up / down | Rate the last finished task |

Smoothing (one-euro style low pass), a 0.8 s swipe cooldown and a 0.7 s pinch
cooldown stop one movement from firing twice. When your hand leaves the frame
for 3.5 s, Victor pauses and says you left. When you come back she greets you.
A gesture never approves a risky action. The mouse and the keys always work.

## Voice

Voice commands go through `electron/brain.cjs`. These map to the same actions as
the gestures:

- "camera on", "camera off", "stop"
- "use my hands", "pause gestures"
- "scroll down", "scroll up"
- "next screen", "go back"
- "Victor, look at this" — takes one picture and sends it to the model

Speech out uses ElevenLabs. No key is stored in the source code. Set
`ELEVENLABS_API_KEY` in the environment or enter a key in Settings. Without a
key Victor uses the Windows voice. An older key that was once in
`electron/config.cjs` must be revoked or rotated in the ElevenLabs account,
and the old saved build key is cleared from profiles automatically. Speech-to-text (the microphone button) runs on this PC with sherpa-onnx
and the Whisper small model in `electron/models/whisper-small`. It uses no
cloud service and no credits, and it only fills the input box. A model picture
needs a model key (Settings → AI model). Without one, Victor says so and the
picture stays local.

## Local backend

The Electron main process is the backend. It also serves a loopback-only HTTP
API on `127.0.0.1:47821` so a helper service can send gesture events:

| Route | Body | Use |
| --- | --- | --- |
| `GET /api/health` | — | Is the app running |
| `GET /api/state` | — | Same data the UI loads |
| `POST /api/chat` | `{ "text": "..." }` | Ask Victor in words |
| `POST /api/task` | `{ "instruction": "...", "files": [] }` | Start a task |
| `POST /api/voice` | `{ "text": "..." }` | ElevenLabs speech as base64 |
| `POST /api/gesture` | `{ "gesture": "Swipe_Left", "confidence": 0.92 }` | Push an outside gesture into the app |

The server binds to loopback only. It stops when the app closes.

## Preview in a browser

`src/lib/webBridge.ts` is a small stand-in backend. When `vite` serves the UI
in a browser it answers with demo data, so the screens and the camera panel can
be reviewed without the Electron shell. The Windows app never uses it.

## Safety

- The camera starts only after you turn it on, and the button shows a live dot.
- Video is processed in memory and is not written to disk.
- Only "look at this" sends one picture, and only to the model you chose.
- Escape or the Stop button turns the camera off at once.

## One finger moves the system arrow

The camera panel only reports the hand. The pointer has one master control in
the hands-free panel (hand button at the bottom right, or `Ctrl+Shift+H`). See
`docs/HANDSFREE.md`.

When hands-free is on, the index fingertip steers the real Windows arrow
through `electron/pointer.cjs`, and a thumb and index pinch presses, drags and
releases the left button. Because the Windows arrow itself moves, the hand
controls every app on the PC. The camera panel legend says this in one line, so
no second pointer switch exists.

The camera frame is mirrored, so the hand x value is flipped before it is sent.
Hand travel in the frame is mapped through the saved calibration box, then
smoothed with a jump guard so a bad landmark cannot throw the arrow.

## WebAssembly policy

The camera model compiles WebAssembly. The page policy is now set once, in
`electron/main.cjs`, as a response header on the `app://` protocol, and the meta
tag was removed. That policy allows `'wasm-unsafe-eval'`, `'unsafe-eval'` and
blob workers, so the model starts in the packaged app. The build check compiles
`vision_wasm_internal.wasm` in the running window.
