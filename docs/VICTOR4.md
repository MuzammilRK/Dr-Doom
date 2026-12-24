# Victor 4.0 — lifecycle and background service

This file records the Victor 4.0 work in this branch. It is a small, tested
step of the full 4.0 blueprint, not the full blueprint.

## What changed

### Single instance

`electron/main.cjs` now calls `app.requestSingleInstanceLock()`. A second
launch does not start a second store, tray, task runner or voice service.
The first window is restored, shown and focused through the existing
`showWindow()` function.

### Lifecycle module

New file `electron/lifecycle.cjs` holds the background rules. It has no
Electron dependency, so Node tests can check it:

- `hideOnClose()` — the close button hides the window only when the tray
  setting is on and the app is not quitting.
- `quitOnAllClosed()` — the last window ends the app only when the tray
  setting is off. macOS keeps the usual behaviour.
- `backgroundState()` — reports the real state: `wakeWordAfterClose` is true
  only when Always Listening and Keep running in the tray are both on.
- `closeWarning()` — gives a clear warning for Always Listening ON plus tray
  OFF.

### Independent settings

Always Listening stays in the user preferences. Keep running in the tray stays
in app settings. The two settings do not change each other. The Settings page
now shows the real wake state and a warning when the pair cannot work after
the window closes.

### Window close

`window-all-closed` no longer calls `app.quit()` without a check. It asks the
lifecycle module. `second-instance` restores a minimised window.

## Checked

- `node --test tests/victor4.test.mjs` — lifecycle rules and main wiring.
- `npm test` — the full suite.
- `npm run build` — TypeScript check and Vite build.

## Phase 1 step: main-process wake service

Always Listening no longer depends on the React dock. The main process now
owns the wake service:

- `electron/audio/wake-service.cjs` is the controller. It has no Electron
dependency, so Node tests can check it. States: `disabled`, `starting`,
`standby`, `wake`, `paused`, `error`. The microphone worker runs only in
`standby`. One clear hit moves to `wake` and then `paused`, stops the worker
and sends `voice:wake`. `resume()` puts the service back in `standby` after
a conversation turn.
- `electron/audio/wake-worker.cjs` is a hidden Electron window owned by the
main process (not shown, no taskbar button). `stop()` destroys it, so the
Windows microphone is released at once.
- `electron/audio/wake-worker.js` and `wake-worker.html` capture mono 16 kHz
audio with echo cancellation and noise suppression and send 40 ms PCM chunks.
- `electron/main.cjs` creates the service, starts or stops it when the
`alwaysListening` preference or the signed-in user changes, and starts it at
boot when the preference is on. New IPC channels: `voice:wake-service-status`,
`voice:wake-service-start`, `voice:wake-service-resume`,
`voice:wake-service-pause`, `voice:wake-service-stop`. The five old
`voice:wake*` channels remain for the wake test and the old fallback.
- `src/lib/voiceLoop.ts` uses the main service when it is present. In standby
the window holds no microphone lease. After a wake event the window takes the
microphone for the acknowledgement, the turn and barge-in. At the end of the
turn it releases the lease and calls `wakeServiceResume`.
- `src/components/RadhaDock.tsx` waits for the main worker to stop before
tap-to-talk opens the microphone.

Limits in this step:

- The worker is a hidden Electron window, not a separate native process.
- Speaker verification at the wake instant is skipped in main-owned mode.
The speaker check still runs on every transcribed command.
- There is no automatic retry after a microphone error. Turn Always Listening
off and on to try again.

## Not done

The full Victor 4.0 blueprint has eight phases. These parts are not in this
change:

- The conversation loop, transcription and playback still run in the window.
The main process owns wake standby only.
- Android companion app, Gradle project and APK.
- Playwright browser control, Gmail and Outlook OAuth, WhatsApp send flow.
- Windows UI Automation (FlaUI) sidecar, screen-reader element search.
- Background task executor with checkpoints and parallel agents.
- Performance targets were not measured on this machine.

The existing modules for conversation, memory, streaming LLM, file search,
contacts, text engine and integrations are kept. New work must extend them,
not duplicate them.
