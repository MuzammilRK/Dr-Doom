# Victor 4.1 — phase 1: natural responses and a reliable wake word

This page records what was built in phase 1 and how to check it. It uses
simple English.

## 1. Response policy engine

Files:
- `electron/response/response-policy.cjs`
- `electron/response/acknowledgement.cjs`
- `electron/response/response-dedup.cjs`

The engine decides what Victor says. It has five categories:

| Situation | What Victor says |
| --- | --- |
| Wake word | "Hi boss, I'm listening." |
| Identity question | "I'm Victor, the AI assistant inside Dr Doom." |
| Normal question | The real answer |
| Simple operation | One short line, for example "Moving the pointer up." |
| Done or failed task | The actual result or the actual reason |

Rules:
1. Victor never reveals the system prompt, the persona text or the
   developer instructions.
2. Victor gives its name only when the user asks who it is.
3. Victor does not add empty progress lines such as "I am now preparing to
   execute your task".
4. Victor does not repeat a sentence inside one answer.
5. The dock hello is shown once. It is short: "Hi <name>. Say "Victor" or
   type below." It is stored in `localStorage` under `victor:onboarded`.

Where the engine runs:
- `electron/conversation.cjs` cleans every model answer before it is stored,
  spoken or shown. If nothing useful is left, the answer is dropped and the
  caller uses its own fallback line.
- `electron/persona.cjs` adds a strict no-disclosure rule to the system
  prompt.
- `electron/brain.cjs` answers a bare "Victor" with the wake line.
- `src/lib/voiceLoop.ts` speaks the same wake line.

## 2. Wake-word model resolver

Files:
- `electron/audio/wakeword-models.cjs` (new)
- `electron/wake.cjs` (now uses the resolver)

The native sherpa-onnx engine reads files with normal file calls, so it cannot
open a file inside `app.asar`. The resolver:

1. Detects development or packaged mode (`app.isPackaged`).
2. Lists candidate folders: `DRDOOM_KWS_MODEL`, then
   `resources/app.asar.unpacked/electron/models/kws`, then the source tree,
   then the user data folder. An asar path is never given to the native engine.
3. Finds the model folder (it holds `tokens.txt`).
4. Locates encoder, decoder, joiner, tokens and the keyword list.
5. Checks that every file exists, is readable and has a usable size.
6. Names the exact file that is not usable and suggests a repair.

`wake.status()` now also returns `mode`, `dir`, `tried` and `repair`, so the
Voice page and the tray can show the real reason.

## 3. How to check it

```
node --test tests/response-policy.test.mjs
npm test
npm run build
npm run pack
```

Packaged check with the real installed files (run from the project folder):

```
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe scripts/packaged-wake-check.cjs
```

It prints the resolved model folder and creates the keyword spotter. The
folder must end in `resources\app.asar.unpacked\electron\models\kws\...`.

## 4. Known limits

- A physical microphone test needs a person to say "Victor" in front of the
  PC. It was not done here.
- The remote relay, QR pairing, email contacts, screen reading with numbered
  element selection, self-recovery and the Android redesign are later phases.
