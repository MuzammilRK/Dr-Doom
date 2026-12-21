# Dr Doom

**Your Personal AI System** — a Windows desktop app with **Victor**, the AI assistant inside it.

Dr Doom is the product. Victor is the assistant: the voice, the chat identity and the wake word.

## What it does

- Plans tasks, runs seven agents, checks the result against your files and asks before risky actions.
- Speaks with a male voice (ElevenLabs when a key works, a male Windows voice otherwise).
- Listens locally: speech-to-text and the "Victor" wake word run on this PC with no AI credits.
- Sees your hand gestures through the PC camera for hands-free pointer control.
- Controls apps, sites, files, media and reminders through one command engine for voice and text.
- Ships with the Freefall desktop agent for screen-based tasks (dry-run plan, or live with approval).

## Wake word

Say **"Victor"** to activate the assistant. Say **"Victor, open Chrome"** to wake and ask in one sentence.
The wake check is local. A wake word only opens a listening session. It never approves a payment, message or system change.

## Run

```bash
npm install
npm run dev      # Vite window + Electron
npm test         # node --test tests/
npm run build    # type check + Vite build
npm pkg set ...  # see package.json
npm run pack     # Windows installer into release/
```

## Design

White first (`#FFFFFF`, canvas `#F7F8FA`). Orange is the main accent (`#EF862F`).
Purple (`#7957B5`) and green (`#36986B`) are small accents only.

## Branding

Branding values live in `electron/branding.cjs` and `src/lib/branding.ts`:

```
APP_NAME = "Dr Doom"
ASSISTANT_NAME = "Victor"
WAKE_WORD = "Victor"
APP_TAGLINE = "Your Personal AI System"
```

`DRDOOM_*` environment variables override these values in the backend. Old `RADHA_*` variables still work as a fallback.
The data file `radha-data.json`, IPC channel names and `window.radha` stay the same so existing installations keep their data.

## Docs

- [docs/BRANDING.md](docs/BRANDING.md) — branding, migration and voice rules
- [docs/SYSTEM_CONTROL.md](docs/SYSTEM_CONTROL.md) — command engine and Freefall
- [docs/HANDSFREE.md](docs/HANDSFREE.md) — hands-free pointer and scroll
- [docs/INTELLIGENCE.md](docs/INTELLIGENCE.md) — task understanding, checks and corrections
- [docs/VISION.md](docs/VISION.md) — camera, gestures and voice
- [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) — sources and services

## Architecture

Victor runs every request through one flow: read the memory and the conversation, check the available capabilities,
ask for a missing detail, build a plan, check permissions, pause for approval when it is needed, select the specialist
agents, run the task steps, verify the result, repair it when it is wrong, report completion and stay in the conversation.

The same flow is in the Agent Vault under **System Architecture**, where each box links to the agent that runs it.

![Victor workflow](docs/architecture/victor-workflow.webp)

## Brand note

"Dr Doom" and "Victor von Doom" are strongly linked to a Marvel character. Use this as an internal development name. Check trademark and branding clearance before public or commercial release, and do not use Marvel logos or character artwork.
