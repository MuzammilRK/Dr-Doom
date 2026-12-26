"use strict";

const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const electronExe = process.platform === "win32"
  ? path.join(ROOT, "node_modules", "electron", "dist", "electron.exe")
  : path.join(ROOT, "node_modules", "electron", "dist", "electron");
const checker = path.join(__dirname, "packaged-wake-check.cjs");
const resources = path.join(ROOT, "release", "win-unpacked", "resources");

if (process.platform !== "win32") {
  console.log("[verify-packaged-wake] Skipping Windows packaged check on " + process.platform + ".");
  process.exit(0);
}
if (!require("fs").existsSync(electronExe)) {
  console.error("[verify-packaged-wake] Electron runtime is missing: " + electronExe);
  process.exit(2);
}
if (!require("fs").existsSync(path.join(resources, "app.asar"))) {
  console.error("[verify-packaged-wake] Packaged app not found: " + resources);
  process.exit(2);
}

console.log("[verify-packaged-wake] Testing model files and native KeywordSpotter in the Electron runtime...");
const result = spawnSync(electronExe, [checker, resources], {
  cwd: ROOT,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  encoding: "utf8",
  windowsHide: true,
  stdio: "inherit",
});

if (result.error) {
  console.error("[verify-packaged-wake] Could not start Electron smoke check:", result.error.message);
  process.exit(2);
}
if (result.status !== 0) {
  console.error("[verify-packaged-wake] Packaged wake-word validation failed. Do not distribute this installer.");
  process.exit(result.status || 2);
}
console.log("[verify-packaged-wake] PASS.");
