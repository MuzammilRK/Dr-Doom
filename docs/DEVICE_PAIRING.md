# Device pairing and the Device Gateway

This document describes the Release 2 pairing, approval, sync and task
protocol between Dr Doom on Windows and the Dr Doom Android companion.

## What exists now

- `electron/devices/gateway.cjs` – a separate WebSocket gateway on port `47822`.
  It is separate from the local API in `electron/server.cjs`, which stays on
  `127.0.0.1`.
- `electron/devices/protocol.cjs` – the cryptography used by both handshakes
  and by every later message.
- `electron/devices/ws-server.cjs` – a small WebSocket server built on Node's
  `http` module. No npm package was added.
- `electron/devices/route.cjs` – picks an Android target from sentences such
  as "open WhatsApp on my phone", "call Rahul using my phone" and "find the
  report on my phone".
- `electron/devices/local-exec.cjs` – runs the small set of tasks that the
  phone may send to the PC: `device.status`, `app.open`, `file.search` and
  `chat.ask`.
- `shared/contracts/capabilities.json` – the one list of capabilities, risk
  levels and parameters. The Android app ships the same file in its assets.
- `shared/schemas/approval.schema.json` – approval audit record fields.

## Pairing steps

1. On Windows, open **Devices** and select **Add Android**.
   The PC makes a short-lived invitation: an 8-character code, the PC LAN
   address and the port. The code expires after 5 minutes and works once.
2. On Android, open **Devices**, type the PC address, the port and the code,
   then tap **Pair**.
3. The phone sends its device identity, its capability list, a long-term
   public key (EC P-256) and a one-time public key.
4. Both sides make a shared key with ECDH (P-256). The phone proves that it
   knows the pairing code with HMAC-SHA256 over the handshake text.
5. The PC answers with its identity public key, its one-time public key and
   an HMAC proof made with the new session key and the pairing code.
   The phone checks the proof and pins the PC public key.
6. Every message after this point is AES-256-GCM with the session key and the
   device id as additional authenticated data.
7. Right after pairing the PC pushes safe preferences and approved memory
   facts to the phone (`sync.push`).

## Reconnect

The phone sends a new one-time public key and an ECDSA signature made with
its long-term device key. The PC checks the signature against the stored
public key. The PC answers with its own one-time public key, an HMAC proof
of the session key and an ECDSA signature with its pinned identity key.
No pairing code is needed again. The PC pushes sync data again after every
connect, and the phone can ask for it with `sync.request` (encrypted).

## Revoke

**Remove** on the Windows Devices screen deletes the device record and its
stored public key, and closes the connection. A removed phone cannot connect
again until it pairs with a new code.

## Task message

Every task has the fields in `shared/schemas/task.schema.json`:

`taskId`, `sourceDeviceId`, `targetDeviceId`, `capability`, `parameters`,
`riskLevel`, `requiredPermissions`, `approvalId`, `expiresAt`,
`idempotencyKey`, `correlationId`.

The receiver checks:

- the capability exists in the shared contract and is valid for its platform;
- the risk level matches the contract;
- sensitive and high risk capabilities have an approval id;
- the task has not expired;
- the capability is in the device's own registered capability list;
- the idempotency key has not been seen before.

Tasks that fail a check get a `denied` result with the reason.

## Approvals (Release 2)

Sensitive and high-risk capabilities need an explicit Allow:

- **PC to phone.** Without `approved: true`, the Windows Devices screen and
  the conversation route do not send the task; the user must confirm it in
  Devices. With approval, the PC sends the task with an `approvalId` bound to
  that device, task, capability and parameters, valid for 90 seconds. The
  phone shows its own Allow/Deny dialog before it runs a sensitive or
  high-risk capability, so an approval on the PC does not give the phone any
  privilege by itself. A denial on the phone returns `denied` to the PC.
- **Phone to PC.** A sensitive or high-risk task from the phone is stored as
  `waiting-approval`. The Windows Devices screen shows an approval card.
  **Allow** runs the PC action once and marks the approval `used`; **Deny**
  returns `denied` to the phone. Expired approvals are marked `expired` and
  answer `timeout`.

Approval records are stored in `radha-data.json` under `deviceApprovals`
(capability, parameters hash, device, task, status, expiry) so the audit is
kept. An approval is single-use and cannot be replayed.

## Sync push

`sync.push` carries only: `prefs` (`callMe`, `responseStyle`, `language`,
`answerStyle`, `format`), `memory` (up to 50 approved facts with id, text and
kind) and a timestamp. Device permissions, keys, contacts, raw audio, files
and clipboard contents never go through this path. The phone stores the
copy in its own private preferences and can clear it in the Memory screen.

## Transport note

On a local network the WebSocket connection uses `ws://` on port `47822`.
The message layer is encrypted and authenticated (AES-256-GCM, ECDH, ECDSA),
so a passive listener on Wi-Fi cannot read or change messages. TLS with a
certificate is not used in Release 2. An internet relay is not included.

## Implemented capabilities (Release 2)

| Capability | Windows | Android | Risk |
| --- | --- | --- | --- |
| `device.status` | yes | yes | routine |
| `app.open` | yes | yes | routine |
| `app.list` | – | yes | routine |
| `contact.find` | – | yes | sensitive |
| `call.dial` | – | yes | high |
| `file.search` | yes | yes | sensitive |
| `file.read` | – | yes (text files) | sensitive |
| `notification.list` | – | yes | sensitive |
| `notification.post` | – | yes | routine |
| `chat.ask` | yes | – | routine |

Android registers all nine ids above. On Windows, `file.search` and
`chat.ask` are reachable from the phone; `file.search` needs PC approval.
