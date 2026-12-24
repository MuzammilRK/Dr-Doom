# APK release and install guide

## Versions

| Field | Value |
| --- | --- |
| App | Dr Doom (Victor companion) |
| Package id | `com.drdoom.mobile` |
| Version name | 1.1.0 |
| Version code | 2 |
| Minimum Android | 8.0 (API 26) |
| Target SDK | 36 (Android 16) |
| Compile SDK | 36.1 |
| JDK for Gradle | 17 or newer (Android Studio JBR 21 is used here) |
| Gradle | 9.4.1 (wrapper) |
| Android Gradle Plugin | 9.2.0 |

## Build commands

Run from `android/`:

```bash
./gradlew :app:assembleDebug
./gradlew :app:assembleRelease
./gradlew :app:bundleRelease   # optional AAB for Play, not built in Release 2
```

Output paths:

- Debug: `android/app/build/outputs/apk/debug/app-debug.apk`
- Release: `android/app/build/outputs/apk/release/app-release.apk`

## Signing

The release APK must be signed with one key. Keep the keystore and the
passwords outside the repository. The Gradle file reads them from:

`~/.drdoom-keys/signing.properties` (or the file named by the
`DRDOOM_SIGNING_PROPERTIES` environment variable).

The properties file has these entries:

```
storeFile=/absolute/path/to/drdoom-release.jks
storePassword=...
keyAlias=drdoom
keyPassword=...
```

The `.gitignore` excludes `*.jks` and `*.keystore`. If the signing file is
not found, `assembleRelease` makes an unsigned APK
(`app-release-unsigned.apk`) that an installer will refuse.

Create a key once:

```bash
keytool -genkeypair -v -keystore ~/.drdoom-keys/drdoom-release.jks \
  -alias drdoom -keyalg RSA -keysize 2048 -validity 10000
```

Losing this key means a new APK cannot update an existing install. Keep a
backup of the keystore and its passwords.

## Install on a phone

1. Build the APK or copy `app-release.apk` to the phone.
2. On the phone, allow install from unknown apps for the file manager or
   browser you use.
3. Open the APK and install it. The app asks for internet access only at
   install time; runtime permissions are requested in the Permission Center.
4. Open Dr Doom. Go to **Devices**. Type the PC address, port `47822` and
   the 8-character code shown on the Windows Devices screen. Tap **Pair**.
5. Both devices must be on the same Wi-Fi network. On Windows, allow Dr Doom
   through the firewall for private networks if Windows asks.
6. For notifications: **Settings → Notification access settings**, turn on
   Dr Doom. For files: **Files → Add folder** and pick a folder.
7. For calls: grant **Phone calls** and **Phone state** in the Permission
   Center. Choose the calling SIM in **Settings → Calling**.

## Upgrade from 1.0.0

Install the 1.1.0 APK with the same package id and the higher version code.
It must be signed with the same key. App data (device identity, pinned PC key,
approved folders, saved preferences) stays. If the key changes, the phone
must pair again.

## Permissions in the manifest

| Permission | Reason | Used in Release 2 |
| --- | --- | --- |
| `INTERNET` | Device gateway connection to the PC | yes |
| `ACCESS_NETWORK_STATE` | Show connection state | yes |
| `ACCESS_WIFI_STATE` | Local network information | yes |
| `RECORD_AUDIO` | Voice input in the Victor screen | yes (only while Speak is active) |
| `READ_CONTACTS` | Contact lookup for calls | yes |
| `CALL_PHONE` | Place a call after approval in the phone dialog | yes |
| `READ_PHONE_STATE` | List SIMs and read the default calling account | yes |
| `POST_NOTIFICATIONS` | Task results and Victor notifications (Android 13+) | yes |
| `CAMERA` | Camera and gesture control | declared only; no code uses it in Release 2 |
| Notification Listener service | Read the newest 30 notifications after the user enables Notification Access | yes |

No root access, device-owner status or access to other apps' private data is
requested or claimed. Cleartext network traffic is enabled because the local
gateway uses `ws://` with encrypted messages. See `docs/DEVICE_PAIRING.md`.
