"use strict";

const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const gradle = process.platform === "win32"
  ? path.join(root, "android", "gradlew.bat")
  : path.join(root, "android", "gradlew");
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
if (process.platform !== "win32") {
  const chmod = spawnSync("chmod", ["+x", gradle], { cwd: root, stdio: "inherit" });
  if (chmod.error || chmod.status !== 0) {
    console.error("Could not make the Android Gradle wrapper executable.");
    process.exit(2);
  }
}

console.log("[build-android-apk] Preparing the Victor wake-word model is part of Gradle preBuild.");
const result = spawnSync(gradle, ["--no-daemon", ...tasks], {
  cwd: path.join(root, "android"),
  env: process.env,
  stdio: "inherit",
  windowsHide: true,
});

if (result.error) {
  console.error("[build-android-apk] Gradle could not start: " + result.error.message);
  process.exit(2);
}
if (result.status !== 0) {
  console.error("[build-android-apk] Android build failed. The APK has not been marked as ready.");
  process.exit(result.status || 2);
}

const fs = require("fs");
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
