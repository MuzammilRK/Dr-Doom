"use strict";

/**
 * Pre-pack cleanup for Windows.
 *
 * Dr Doom stays in the tray after the window closes, so a running Dr Doom
 * process can keep release/win-unpacked/resources/app.asar open. Then
 * electron-builder fails with EBUSY when it replaces the old build folder.
 *
 * This script asks the Windows Restart Manager which process holds app.asar,
 * stops only that process, and removes the stale win-unpacked folders.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const release = path.join(root, "release");
const asar = path.join(release, "win-unpacked", "resources", "app.asar");

function wait(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* ignore */
  }
}

function lockingPids(file) {
  if (!fs.existsSync(file)) return [];
  try {
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "find-lock.ps1"), "-Path", file],
      { encoding: "utf8", windowsHide: true },
    );
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^\d+\s/.test(line))
      .map((line) => Number(line.split(/\s+/)[0]))
      .filter((pid) => Number.isFinite(pid) && pid > 0);
  } catch {
    return [];
  }
}

function stopPid(pid) {
  try {
    execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function removeDir(dir) {
  for (let i = 0; i < 12; i++) {
    try {
      if (!fs.existsSync(dir)) return true;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
      return !fs.existsSync(dir);
    } catch {
      wait(500);
    }
  }
  return !fs.existsSync(dir);
}

if (process.platform !== "win32") process.exit(0);
if (!fs.existsSync(release)) process.exit(0);

let stopped = 0;
for (const pid of lockingPids(asar)) {
  if (pid === process.pid) continue;
  if (stopPid(pid)) {
    stopped += 1;
    console.log(`prepack: stopped Dr Doom (pid ${pid}) because it held app.asar open.`);
  }
}
if (stopped) wait(800);

for (const name of ["win-unpacked", "win-unpacked.tmp"]) {
  const target = path.join(release, name);
  if (!fs.existsSync(target)) continue;
  if (!removeDir(target)) {
    console.error(`prepack: ${target} is still locked. Quit Dr Doom from the tray icon, then run npm run pack again.`);
    process.exit(1);
  }
}

console.log("prepack: release folder is ready.");
