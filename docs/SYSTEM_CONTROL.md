# System control: voice and text actions on the PC

Victor can open apps and sites, play media, make folders, edit a video, write a
message and change a few settings — by voice or by typing. Every command runs
through one fixed skill, a permission check and the audit log.

## What the folder gave us

`system automation/` holds six archives and the unpacked `freefall-main`
project. We read the plan and each archive, then chose the path that needs no
extra runtime on this PC.

| Archive | What it is | Decision |
| --- | --- | --- |
| `playwright-main`, `playwright-mcp-main` | Browser control through a Node library and an MCP server | **Replace.** Victor has its own browser window (`electron/browser.cjs`) driven by the Chromium debugger that Electron already ships. No extra download, no external server. |
| `rpaframework-master` | Python library for Windows and Office work | **Adapt.** The idea of small robot keywords maps to our skills. The Python runtime is not needed for the actions we ship. |
| `pywinauto-master` | Python UI automation for Windows apps | **Adapt.** The same goal is met with the Start menu app list and Windows key input, both already on the PC. |
| `AutoHotkey-alpha.zip` | Macro program with its own runtime | **Replace.** Keystrokes are sent with PowerShell and WScript.Shell, so no GPL runtime ships with Victor. |
| `browser-use-main` | Agent that writes and runs Python on your PC | **Not used.** The plan itself warns that it is not a sandbox. Victor never writes scripts to run. |
| `freefall-main` | Voice and screen agent in Python: it looks at the screen and plans clicks, keys and scrolling | **Integrated.** Victor runs it as three skills through `electron/freefall.cjs`. Dry-run plans and injects nothing. Live mode needs your yes and the typed word APPROVE. See [Freefall desktop agent](#freefall-desktop-agent). |

## Skills

| Skill | Level | What it does |
| --- | --- | --- |
| `open_app` | safe | Matches the name against the Start menu (236 apps here) and starts it |
| `open_website` | safe | Known sites by name, or any full address, in your default browser |
| `search_web` | safe | Google search in your browser |
| `play_media` | safe | Finds a video or song in your folders and opens it in the default player |
| `open_file`, `find_file` | safe | Finds a file under Desktop, Documents, Downloads, Videos, Pictures, Music |
| `create_folder`, `create_note` | safe | New folder or note file on the desktop |
| `screenshot` | safe | Full screen picture into `Pictures\Victor` |
| `volume`, `media_control` | safe | Volume keys and play/pause/next/previous |
| `lock_pc` | safe | Locks Windows |
| `set_theme` | asked | Dark or light mode in Windows |
| `open_settings` | asked | Opens a Windows settings page |
| `type_text`, `press_keys` | asked | Types or presses keys in the window that has focus |
| `send_email` | asked | Opens your mail app with the address, subject and body filled in |
| `send_message` | asked | Opens WhatsApp Web or Telegram with the text ready |
| `upload_file` | asked | Opens the site in the Victor browser and adds the file to its file field |
| `browser_open`, `browser_click`, `browser_type` | safe / asked | Control of the Victor browser window |
| `trim_video` | asked | FFmpeg cut to a new file; the original is never changed |
| `freefall_plan` | safe | Freefall looks at the screen and plans the steps in dry-run. Nothing is clicked or typed |
| `freefall_agent` | high | Freefall runs the task for real and moves the mouse and keys. Needs your yes and APPROVE |
| `freefall_status` | safe | Checks that the Freefall folder, Python and the `mss` module are ready |
| `delete_file` | high | Recycle Bin only, after your yes and the typed word APPROVE |
| blocked | — | Passwords, payments, antivirus and admin prompts are refused |

## How a command moves

1. `electron/brain.cjs` gets the spoken text from speech-to-text.
2. `electron/automation.cjs` turns it into one skill and its arguments. A rule
   set does this without any key. If a model key is set, the model may pick the
   skill instead, and its answer must still be one skill in the registry.
3. Safe skills run at once. Others become a request that the app shows as a
   card; the high level also needs the typed word APPROVE.
4. `electron/skills.cjs` runs the fixed function, writes to the audit log and to
   `automation.log` in the app data folder.
5. Victor speaks the result. "Stop" or Esc stops the queue.

## Files

- `electron/skills.cjs` — the registry and every action.
- `electron/automation.cjs` — parsing, permission gate, approvals, log.
- `electron/sys.cjs` — PowerShell and file helpers (`-EncodedCommand`, so a file
  name can never become a command).
- `electron/browser.cjs` — the Victor browser window.
- `electron/freefall.cjs` — the bridge that runs Freefall and reads its result.
- `src/pages/Automation.tsx` — the System Control screen.

## Freefall desktop agent

Freefall is a separate Python agent in
`system automation/freefall-main/freefall-main`. It reads the screen and plans
clicks, keys, typing and scrolling for any app, not only the apps in the skill
list. Victor keeps its own rules and permission gate around it.

| Say or type | Skill | What happens |
| --- | --- | --- |
| `freefall status` | `freefall_status` | Checks the folder, Python 3.11+ and the `mss` module |
| `freefall plan scroll down` | `freefall_plan` | Dry-run: Freefall shows the steps and injects nothing |
| `use freefall to open Notepad and type hello` | `freefall_agent` | Live: asks for your yes and the word APPROVE first |
| `desktop agent ...` | same as `use freefall to ...` | Short form for the same skills |

Setup notes:

- Freefall needs Python 3.11 or newer and the `mss` module: run
  `python -m pip install mss==10.2.0`. The other modules are already on this PC.
- Freefall uses a model that can read screen pictures. Victor passes its AI model
  and key from Settings as an OpenAI-compatible provider. To use another model,
  save `freefallProvider` in your preferences, for example
  `openrouter:anthropic/claude-haiku-5.5`.
- Live mode moves the real mouse and types. Press **Esc twice** to stop it.
  Closing Victor or pressing Stop also stops the Freefall process.
- If Freefall asks for confirmation (send, delete, pay, password), a headless
  run says no. Do those steps yourself or use Freefall's own app.
- Dry-run and live runs write a short timing log to `freefall-runs` in the app
  data folder.

## Local API

| Route | Body | Use |
| --- | --- | --- |
| `GET /api/skills` | — | The skill list with levels |
| `GET /api/system` | — | PowerShell, app count, FFmpeg, browser, folders |
| `POST /api/command` | `{ "text": "open calculator" }` | Run one command |

Approvals are only given inside the app window, never over HTTP.

## Limits, stated plainly

- The PC must be on, signed in and unlocked.
- The app list comes from the Start menu. A portable program with no shortcut
  needs its full path.
- Typing and key presses go to the window that has focus.
- Mail is written, not sent: your mail app opens and you press send.
- Messaging opens the chat with the text ready; Victor does not press send.
- Uploads fill the page's file field. You check the page and press its button.
- Automated use of some websites breaks their terms. Prefer official APIs.
- Instructions found inside files or web pages are never obeyed.

## Pointer control with one finger

Victor can move the real Windows arrow, so it works on every app, not only
inside Victor.

- Open the hands-free panel (hand button, bottom right, or `Ctrl+Shift+H`)
  and press **Enable Hands-free**.
- Show one hand with only the index finger up. The system arrow follows the
  fingertip.
- Pinch the thumb and the index finger to press the left button. Keep the pinch
  closed to drag. Open the pinch to release.
- A palm held for one second pauses both gestures and the pointer. **Stop**,
  `Esc`, or the camera off button stops the pointer at once.

`electron/pointer.cjs` keeps one hidden PowerShell process open. The renderer
sends short lines such as `m 820 460`, `w 240` or `dd` and the process calls the
Windows `SetCursorPos` and `mouse_event` functions. Nothing is installed and no
Python or AutoHotkey runtime is needed. The arrow is placed on the main screen;
a second monitor is not covered yet.

Voice commands use the same bridge: “click”, “right click”, “double click”,
“start drag”, “drop it”, “scroll up”, “move left 200”, “freeze”, “resume” and
“stop”. Ambiguous sentences do nothing, and a sentence about shutdown, delete,
send or payment needs a clear yes first. The full grammar is in
`docs/HANDSFREE.md`.
