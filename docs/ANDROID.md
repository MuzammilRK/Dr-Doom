# Dr Doom Android companion

`android/` holds the native Android application. It uses Kotlin, Jetpack
Compose and Gradle Kotlin DSL. It is not a web page inside a shell.

- Application id: `com.drdoom.mobile`
- App name: Dr Doom
- Assistant name: Victor
- Minimum Android version: Android 8.0 (API 26)
- Target and compile SDK: Android 16 (API 36.1)
- Version: 1.1.0 (versionCode 2), Release 2

## What Release 2 includes

- Native Compose screens: Home, Victor, Tasks, Applications, Devices, Files,
  Memory, Notifications and Settings. The floating Victor button opens the
  Victor screen.
- Victor screen: text and voice input with Android speech recognition and
  Android text-to-speech replies. The microphone is active only while the
  user taps **Speak**. Voice replies can be turned off in Settings.
- Calls: contact lookup and calling with a SIM preference (system default,
  SIM 1, SIM 2 or ask every time). "System default" follows the Android
  default outgoing phone account (`TelecomManager.getDefaultOutgoingPhoneAccount`).
  A direct call needs `CALL_PHONE` and the user's Allow in the phone dialog;
  without the permission or with "ask", the dialler opens instead. The result
  says only that the dial request was made, not that a call connected.
- Files: approved folders only, chosen with Android's folder picker
  (`ACTION_OPEN_DOCUMENT_TREE`). Search (depth 3, up to 30 hits), open in
  another app, and read of small text files. Other storage stays private.
- Notifications: a Notification Listener service reads the newest 30
  notifications only after the user turns on Notification Access in Android
  settings. `notification.post` shows a notification if permission is granted.
- Shared memory: safe preferences (preferred name, response style, language)
  and approved facts are pushed from the PC over the encrypted channel and
  kept on the phone. `sync.request` asks the PC for a fresh copy.
- Approvals on the phone: sensitive and high-risk tasks from the PC show an
  Allow/Deny dialog on the phone before they run. The phone never runs a task
  outside its own capability list.
- Tasks screen: saved task history for tasks sent to the PC and tasks received
  from it, including `waiting-approval`, `denied` and `failed`.
- Devices screen: pair, reconnect, disconnect, forget the PC, and a form to
  send tasks to the PC (`app.open`, `file.search`, `chat.ask`, `device.status`).
- Settings screen: Permission Center with real Android permission state,
  Notification Access state, calling SIM preference, voice replies switch.

## What Release 2 does not include yet

- Wake-word detection, `VoiceInteractionService` assistant role and any
  background voice service (Release 3). The app does not listen in the
  background.
- SMS sending and WhatsApp flows (contact, draft, handoff, approval, send).
- Camera, MediaPipe gesture control, calendar, media management.
- Text input engine and Accessibility service.
- File copy, move, rename, delete, create folder, unzip. The current file
  module only searches, opens and reads.
- QR scanning for pairing. The PC already makes a `drdoom://pair?...` text;
  the phone still takes address, port and code by hand.
- A mobile language model. Commands the phone does not match get a short
  honest answer with examples.
- AAB bundle for Play. Release 2 makes APKs only.

## Capability registry

The phone registers: `device.status`, `app.open`, `app.list`, `contact.find`,
`call.dial`, `file.search`, `file.read`, `notification.list`,
`notification.post`. Risk levels come from
`shared/contracts/capabilities.json`. The phone sends a `device.update`
message after it connects, so the PC always shows the real list, battery and
permission state.

## Source layout

```
android/app/src/main/java/com/drdoom/mobile/
  MainActivity.kt          Activity and navigation shell
  AppState.kt              App state, task list, chat, approvals, voice
  devices/DeviceProtocol.kt      ECDH, ECDSA, HKDF, HMAC, AES-GCM
  devices/PairingStore.kt        Local device identity and pinned PC key
  devices/DeviceGatewayClient.kt WebSocket client and handshakes
  devices/TaskRouter.kt          Capability registry and local executor
  automation/AppLauncher.kt      Launcher app list and open intent
  contacts/ContactResolver.kt    Contacts lookup (READ_CONTACTS)
  contacts/CallManager.kt        SIM list, default account, dial/call
  files/FileStore.kt             Approved folders, search, read, open
  notifications/NotificationStore.kt       Local list and posted notices
  notifications/VictorNotificationListener.kt  Notification listener service
  data/SyncStore.kt              Safe profile and facts from the PC
  voice/VoiceController.kt       SpeechRecognizer and TextToSpeech
  ui/Theme.kt              Dr Doom colours and typography
  ui/Screens.kt            Compose screens
android/app/src/main/assets/contracts/  Copy of shared contracts
```

The copy of `capabilities.json` in assets is checked by a test in
`tests/devices.test.mjs`. Change `shared/contracts/capabilities.json` first,
then copy it to the assets folder.

## Build

```bash
cd android
./gradlew :app:assembleDebug    # debug APK
./gradlew :app:assembleRelease  # signed release APK (needs the signing file)
```

Output:

- `android/app/build/outputs/apk/debug/app-debug.apk`
- `android/app/build/outputs/apk/release/app-release.apk`

See `docs/APK_RELEASE.md` for signing and install steps.

## Build on another device

The build output and `android/local.properties` are not in git (they are
machine-specific). To build on a new device:

1. Install JDK 17 or newer (Android Studio JBR 21 works) and the Android SDK
   with platform `android-36.1` and build-tools.
2. Set `JAVA_HOME` to the JDK and `ANDROID_HOME` to the SDK, or create
   `android/local.properties` with `sdk.dir=/path/to/sdk` (forward slashes).
   See `android/local.properties.example`.
3. Run `powershell -ExecutionPolicy Bypass -File scripts/setup-android.ps1`
   (Windows) to create `local.properties` and check the tools.
4. Run the build commands above from `android/`.

The Gradle wrapper downloads Gradle 9.4.1 on the first run, so the first
build needs network access.
