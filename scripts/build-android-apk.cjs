"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const wrapper = process.platform === "win32"
  ? path.join(root, "android", "gradlew.bat")
  : path.join(root, "android", "gradlew");
const hasWrapper = fs.existsSync(wrapper);
const gradleCommand = hasWrapper ? wrapper : "gradle";
const variant = String(process.argv[2] || "debug").toLowerCase();
const tasks = variant === "release"
  ? [":app:assembleRelease"]
  : variant === "debug"
    ? [":app:assembleDebug"]
    : null;

if (!tasks) {
  console.error("Usage: node scripts/build-android-apk.cjs [debug|release]");
  process.exit(2);
}

if (hasWrapper && process.platform !== "win32") {
  const chmod = spawnSync("chmod", ["+x", wrapper], { cwd: root, stdio: "inherit" });
  if (chmod.error || chmod.status !== 0) {
    console.error("Could not make the Android Gradle wrapper executable.");
    process.exit(2);
  }
}
if (!hasWrapper) {
  console.log("[build-android-apk] No Gradle wrapper is checked in; using the Gradle version installed on PATH.");
}

console.log("[build-android-apk] Preparing the Victor wake-word model is part of Gradle preBuild.");
const result = spawnSync(gradleCommand, ["--no-daemon", ...tasks], {
  cwd: path.join(root, "android"),
  env: process.env,
  stdio: "inherit",
  windowsHide: true,
});

if (result.error) {
  console.error("[build-android-apk] Gradle could not start: " + result.error.message);
  console.error("[build-android-apk] Install Gradle 9.4.1 (required by Android Gradle Plugin 9.2.0), or add the Gradle wrapper to android/.");
  process.exit(2);
}
if (result.status !== 0) {
  console.error("[build-android-apk] Android build failed. The APK has not been marked as ready.");
  process.exit(result.status || 2);
}

const outputDir = path.join(root, "android", "app", "build", "outputs", "apk", variant);
if (!fs.existsSync(outputDir)) {
  console.error("[build-android-apk] Gradle succeeded but APK output directory is missing: " + outputDir);
  process.exit(2);
}
const apks = fs.readdirSync(outputDir).filter((name) => name.endsWith(".apk"));
if (apks.length === 0) {
  console.error("[build-android-apk] No APK file was produced in " + outputDir);
  process.exit(2);
}
console.log("[build-android-apk] APK output:");
for (const apk of apks) console.log("  " + path.join(outputDir, apk));
