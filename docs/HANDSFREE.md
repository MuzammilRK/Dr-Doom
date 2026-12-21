# Victor Hands-free Pointer

One switch starts two input engines: the webcam hand tracker and the microphone
command listener. Both send **pointer intents** to one router. The router owns
the system mouse button, so the two engines cannot fight.

Everything runs on this PC. The arrow moves through the typed
`window.radha.pointer*` bridge. No shell command runs.

## Use it

1. Press the hand button at the bottom right, or `Ctrl+Shift+H`.
2. Press **Enable Hands-free**. Victor asks for the camera and starts the
   microphone listener.
3. Move the index fingertip to steer the arrow. Pinch the thumb and index
   finger to click. Keep the pinch closed to drag, open it to drop.
4. Press the same button again to pause both engines. The panel shows
   **paused** and the arrow stays where it is.
5. **Stop** (panel or top bar) is the emergency stop. It releases the button,
   closes the camera, stops the microphone and shuts the pointer helper.
   `Ctrl+Alt+X` does the same from any window, even when Victor is not in front.

Advanced settings: engine mode (hand + voice, voice only, hand only),
sensitivity, cursor smoothing, speech confidence, click threshold, hold
duration, pinch threshold, the right-click and scroll gestures, hand
calibration and **Defaults**. Settings are saved in the user profile
(`prefs.handsfree`).

## Pointer actions in the panel

The **Pointer actions** block sends real Windows mouse events at the arrow
position: Left click, Right click, Double click, Press and hold, Release,
Right hold, Start drag, Drop, Scroll up and Scroll down. **Stop** ends every
pointer action and releases all buttons. The buttons need hands-free on, so a
stray press cannot reach the desktop. `Pressed` / `Released` is always shown.

## Press, hold and release

`electron/pointer.cjs` keeps one hidden PowerShell helper open and sends it one
short line per action. `d` presses the left button, `u` lets it go, `rd` / `ru`
do the same for the right button, `ra` releases both, `c`, `r`, `dd` and `w`
click, right click, double click and turn the wheel.

- The helper remembers which button is down. A second down for the same button
  is refused, so Windows never gets a mouse-down twice.
- A click while a button is held is refused; the button must be released first.
- Pause, freeze, a lost hand, a lost camera, emergency stop and app quit all
  send a release. No button can stay down after the engine stops.
- A watchdog checks every 0.5 s. If no hand is seen for 1.5 s while a button
  is held, the button is released.

## Reference review

The zips in `cursor control/` were read, not merged.

| Repository | Language and dependencies | Licence | Platform | Decision |
| --- | --- | --- | --- | --- |
| `ratwet/gesture-cursor-control` | Python, OpenCV, MediaPipe, NumPy, `evdev` | No licence file found in the zip | Linux only (`/dev/uinput`, Wayland) | Ideas only: weighted average with a jump cap, screen margin, split of config / classifier / smoother. The Linux input device cannot run on Windows. |
| `AA7306/gesture-mouse-control` | Python, MediaPipe, PyAutoGUI, pynput, Vosk | MIT | Windows and Linux | Ideas only: index tip steering, thumb/middle pinch, a short hold before a drag starts, scroll anchor. PyAutoGUI and a hard-coded microphone device id do not fit an Electron app. |
| `jerindhas-cmd/Voice-Controlled-Mouse` | Python, `speech_recognition` (Google), PyAutoGUI | MIT | Any with a microphone | Ideas only: the short command grammar (“move left 300”, “scroll up”, “double click”). The recogniser needs a cloud call and a Python process. |
| `talonhub/community` | Talon (proprietary runtime), Python, large DSL corpus | MIT | Windows, macOS, Linux | Not embeddable. Reused the discipline: a confidence gate and no action on an ambiguous phrase. |
| `parameshAI/Gesture-voice-controller` | Python, MediaPipe, PyAutoGUI, `speech_recognition`, pyttsx3 | No licence file found in the zip | Windows | Rejected. It opens apps by pressing Win and typing text, which is arbitrary keystroke injection. No code was copied. |

Nothing was copied from the two repositories without a licence. From the MIT
projects the ideas were re-implemented in TypeScript; no Python file is shipped.

## Shared pointer intent router

`src/lib/handsfreeCore.mjs` has no DOM and no Electron use, so the app and the
tests run the same rules.

- **Stop** always works, in every state, from either engine or the panel.
- **Freeze** holds the arrow still; **resume** releases the freeze. An emergency
  stop needs a new **Enable**.
- One engine owns the mouse button while it drags. The other engine may not
  move, click or scroll until the drop.
- A click, double click, right click, drag, drop or scroll has a cooldown, and
  the second engine is locked out for a short time after the first one acts.
- Voice-only and hand-only modes block the other engine.
- Unknown intent types and unknown sources are refused, never guessed.

## Hand states

The hand engine keeps three states (`createHandGate` in
`src/lib/handsfreeCore.mjs`):

| State | When | What happens |
| --- | --- | --- |
| Pointing | The index finger is the only finger out | The arrow follows the fingertip |
| Gesture | Any other hand shape | The arrow holds still and the gesture runs at that spot |
| Idle | No hand in view | The arrow stays exactly where it stopped |

The hand engine reads the fingers from the landmarks, so a victory sign or an
open palm never drags the arrow. A shake of a few pixels is ignored, and the
arrow only moves again when the index finger comes back.

## Gestures

| Input | Action |
| --- | --- |
| Index finger only | Move the arrow |
| Thumb + index pinch, short | Left click |
| Two short pinches within 0.42 s | Double click |
| Thumb + index pinch, held past the drag delay | Press and hold, then drop on release |
| Thumb out, held 0.32 s | Right click, once per hold |
| Victory sign, move up / down | Scroll |
| Closed fist, held 0.7 s | Freeze |
| Open palm, held 0.7 s | Resume |

The right-click and scroll gestures can be changed in Advanced settings, or set
to **None**. A pinch must be clear for two frames before it counts, so one
uncertain frame never fires a click.

## Pointer state machine

The hand engine names its state on every frame and keeps the last 26 changes
with a reason (`gate.log`):

`IDLE` → `POINTING` → `PRESSING` (pinch) → `HOLDING` / `DRAGGING` → `IDLE`,
plus `GESTURE_DETECTED`, `SCROLLING`, `PAUSED` and `ERROR`. The panel shows the
current name in the **Mode** row.

Each gesture is one event, not one per camera frame. A closed fist with the
thumb near the folded index finger is not read as a pinch.

## Smoothness and frame rate

- The camera asks for 60 fps at 640 × 480. A camera that cannot do it falls back
  on its own, and the panel shows the rate the camera really delivers.
- `requestVideoFrameCallback` gives one newest frame per inference. Old frames are
  dropped, never queued.
- The arrow runs on its own animation loop, so its rate is free of the camera
  rate. `One Euro` smoothing is weak while the hand moves and strong while it is
  still, which removes shake without adding lag.
- The panel shows three measured numbers: camera fps, tracking fps and arrow fps.
  Nothing on that line is estimated.
- The scroll gesture does not send one wheel jump per camera frame. The hand
  speed becomes a smooth wheel speed, and an animation loop sends small wheel
  steps at the display rate. A slow hand moves the page slowly, a fast hand
  moves it faster, and the page eases to a stop when the hand stops. Hand down
  scrolls the page down; hand up scrolls it up. A still hand sends nothing.
- In the camera panel, without hands-free, the victory sign also sends small
  page scroll steps about 20 times a second, not one jump on a threshold.

## Voice

Commands are matched as a whole sentence. “click the thing on the left” is
reported as ambiguous and does nothing.

| Say | Action |
| --- | --- |
| “click”, “left click” | Left click |
| “double click” | Double click |
| “right click” | Right click |
| “start drag”, “drop it” | Press and hold, release |
| “scroll up 4”, “scroll down” | Scroll |
| “move left 200”, “move the mouse up 50” | Nudge by pixels |
| “move to center”, “go to top right corner” | Jump |
| “freeze”, “resume” | Hold still, continue |
| “stop” | Emergency stop |

Speech below the confidence threshold is ignored. A phrase about shutdown,
delete, send, payment or closing every window is a **confirm** request: Victor
shows it in the panel and waits for a clear yes. Nothing runs from an ambiguous
phrase.

The listener uses the Web Speech API when it works. When Chrome cannot reach its
speech service, Victor switches to the existing ElevenLabs Scribe turn listener;
that path trusts an exact command match at 92 percent.

## Device checks

- `navigator.mediaDevices.enumerateDevices()` reports camera and microphone
  counts; the panel shows them before you enable anything.
- Voice-only mode refuses to start when Windows reports no microphone.
- Hand-only mode does not ask for the microphone.
- `pointerInfo()` reports whether the system pointer helper is ready and the
  screen size in physical pixels.

## Developer test feed

Advanced settings has a small **Developer: test feed** switch. It sends fake
hand frames to the same engine that the camera uses, so the arrow and the
gestures can be tried without a camera.

- The switch turns hands-free on and does not open the camera.
- The pose buttons send Pointing, Pinch, Fist, Thumb, Palm, Two fingers or
  No hand.
- The fake hand moves on a slow figure of eight, so the arrow crosses the
  screen.
- Pick Pinch, wait, then Point to fire one click. Hold Pinch to start a drag,
  then Point to drop it.
- Pick No hand to check that the arrow stops and stays where it is.
- Clear the switch to stop the feed. If no camera runs, hands-free pauses.

The feed goes straight to the hand gate. It does not test camera start, camera
frames or tracking speed.

## Tests

```
npm test
```

`tests/handsfree-core.test.mjs` covers the router states, the drag owner, the
cooldowns, the cross-engine lock, mode gating, the voice grammar, confidence,
confirmation, calibration limits, mapping, smoothing and the synthetic hand
that the test feed uses. No DOM is needed.

## Known limits

- The arrow is placed on the main screen only. A second monitor is not covered.
- Pinch thresholds and the calibration box may need a small change for a
  different hand size or camera.
- The panel and the gesture mapping were checked in the Windows app with the
  camera on; a real hand test and a microphone test must still be done on the
  user's own PC, because this machine reports no audio input.
