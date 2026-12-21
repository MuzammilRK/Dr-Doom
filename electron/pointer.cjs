"use strict";

/**
 * System pointer control.
 *
 * RADHA moves the real Windows mouse arrow. A single hidden PowerShell process
 * stays open and reads one short command per line, so the pointer can be moved
 * many times per second without starting a process each time.
 *
 * Commands: "m x y" move, "d" left down, "u" left up, "rd" right down,
 * "ru" right up, "ra" release every button, "c" click, "r" right click,
 * "dd" double click, "w delta" wheel. Coordinates are physical pixels on the
 * main screen.
 *
 * The module keeps the real button state, so a second down without an up is
 * refused and a button can never stay pressed after a crash or a stop.
 */

const { spawn } = require("child_process");
const { screen } = require("electron");

let child = null;
let ready = false;
let queued = null;
let lastError = "";
/** Real button state. Windows must never be left with a button down. */
let held = { left: false, right: false };

const sideOf = (button) => (button === "right" ? "right" : "left");

const SCRIPT = `
Add-Type -Namespace RADHA -Name Mouse -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, System.UIntPtr dwExtraInfo);'
[Console]::Out.WriteLine("READY")
$quit = $false
while (-not $quit) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $line = $line.Trim()
  if ($line.Length -eq 0) { continue }
  $p = $line.Split(' ')
  try {
    if ($p[0] -eq 'm') { [RADHA.Mouse]::SetCursorPos([int]$p[1], [int]$p[2]) | Out-Null }
    elseif ($p[0] -eq 'd') { [RADHA.Mouse]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero) }
    elseif ($p[0] -eq 'u') { [RADHA.Mouse]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) }
    elseif ($p[0] -eq 'rd') { [RADHA.Mouse]::mouse_event(0x0008, 0, 0, 0, [UIntPtr]::Zero) }
    elseif ($p[0] -eq 'ru') { [RADHA.Mouse]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero) }
    elseif ($p[0] -eq 'ra') { [RADHA.Mouse]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero); [RADHA.Mouse]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero) }
    elseif ($p[0] -eq 'c') { [RADHA.Mouse]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [RADHA.Mouse]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) }
    elseif ($p[0] -eq 'r') { [RADHA.Mouse]::mouse_event(0x0008, 0, 0, 0, [UIntPtr]::Zero); [RADHA.Mouse]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero) }
    elseif ($p[0] -eq 'dd') { [RADHA.Mouse]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [RADHA.Mouse]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [RADHA.Mouse]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); [RADHA.Mouse]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero) }
    elseif ($p[0] -eq 'w') { [RADHA.Mouse]::mouse_event(0x0800, 0, 0, [int]$p[1], [UIntPtr]::Zero) }
    elseif ($p[0] -eq 'q') { $quit = $true }
  } catch { }
}
`;

function encoded() {
  return Buffer.from(SCRIPT, "utf16le").toString("base64");
}

function start() {
  if (child && !child.killed) return true;
  if (process.platform !== "win32") {
    lastError = "Pointer control works on Windows only.";
    return false;
  }
  try {
    child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded()],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    child.stdout.on("data", (buf) => {
      if (String(buf).includes("READY")) {
        ready = true;
        if (queued) {
          const q = queued;
          queued = null;
          write(`m ${q.x} ${q.y}`);
        }
      }
    });
    child.stderr.on("data", (buf) => {
      // PowerShell writes progress noise here; keep only a real message.
      const text = String(buf).trim();
      if (!text || text.includes("CLIXML") || text.includes("<Objs")) return;
      lastError = text.slice(0, 300);
    });
    child.on("exit", () => {
      child = null;
      ready = false;
      // The helper took the pressed state with it. Nothing is held now.
      held = { left: false, right: false };
    });
    return true;
  } catch (err) {
    lastError = err instanceof Error ? err.message : "The pointer helper did not start.";
    child = null;
    return false;
  }
}

function write(line) {
  if (!child || !child.stdin || child.stdin.destroyed) return false;
  try {
    child.stdin.write(`${line}\n`);
    return true;
  } catch {
    return false;
  }
}

/** Screen area in physical pixels. RADHA aims at the main screen. */
function frame() {
  try {
    const display = screen.getPrimaryDisplay();
    const scale = display.scaleFactor || 1;
    return {
      width: Math.round(display.bounds.width * scale),
      height: Math.round(display.bounds.height * scale),
      scale,
    };
  } catch {
    return { width: 1920, height: 1080, scale: 1 };
  }
}

function move(nx, ny) {
  const x = Math.max(0, Math.min(1, Number(nx) || 0));
  const y = Math.max(0, Math.min(1, Number(ny) || 0));
  const area = frame();
  const point = {
    x: Math.round(x * (area.width - 1)),
    y: Math.round(y * (area.height - 1)),
  };
  if (!ready) {
    queued = point;
    if (!start()) return { ok: false, error: lastError };
    return { ok: true, pending: true };
  }
  write(`m ${point.x} ${point.y}`);
  return { ok: true, ...point };
}

/** Press one button and keep it pressed. A second down is refused. */
function down(button) {
  const side = sideOf(button);
  if (held[side]) return { ok: true, skipped: true, held: { ...held } };
  if (!start()) return { ok: false, error: lastError };
  const ok = write(side === "right" ? "rd" : "d");
  if (ok) held[side] = true;
  return { ok, held: { ...held } };
}

/** Release one button. A release of a button that is not held does nothing. */
function up(button) {
  const side = sideOf(button);
  if (!child) {
    held[side] = false;
    return { ok: false };
  }
  if (!held[side]) return { ok: true, skipped: true, held: { ...held } };
  const ok = write(side === "right" ? "ru" : "u");
  held[side] = false;
  return { ok, held: { ...held } };
}

/** Release every button at once. Used by stop, pause and the emergency stop. */
function releaseAll() {
  const wasHeld = held.left || held.right;
  held = { left: false, right: false };
  if (!child) return { ok: true, released: wasHeld };
  return { ok: write("ra"), released: wasHeld };
}

function click() {
  if (held.left || held.right) return { ok: false, error: "A button is held. Release it first." };
  if (!start()) return { ok: false, error: lastError };
  return { ok: write("c") };
}

function rightClick() {
  if (held.left || held.right) return { ok: false, error: "A button is held. Release it first." };
  if (!start()) return { ok: false, error: lastError };
  return { ok: write("r") };
}

function doubleClick() {
  if (held.left || held.right) return { ok: false, error: "A button is held. Release it first." };
  if (!start()) return { ok: false, error: lastError };
  return { ok: write("dd") };
}

/** Wheel steps. Positive is up, the same sign Windows uses. */
function wheel(delta) {
  const steps = Math.round(Math.max(-2400, Math.min(2400, Number(delta) || 0)));
  if (!steps) return { ok: false, error: "No wheel step." };
  if (!start()) return { ok: false, error: lastError };
  return { ok: write(`w ${steps}`) };
}

/** Relative move from the current arrow position, in physical pixels. */
function moveBy(dx, dy) {
  if (!start()) return { ok: false, error: lastError };
  let cursor = { x: 0, y: 0 };
  try {
    cursor = screen.getCursorScreenPoint();
  } catch {
    /* keep the origin */
  }
  const area = frame();
  const x = Math.max(0, Math.min(area.width - 1, Math.round(cursor.x + (Number(dx) || 0))));
  const y = Math.max(0, Math.min(area.height - 1, Math.round(cursor.y + (Number(dy) || 0))));
  write(`m ${x} ${y}`);
  return { ok: true, x, y };
}

function info() {
  return {
    ok: process.platform === "win32",
    ready,
    running: !!child,
    screen: frame(),
    held: { ...held },
    error: lastError,
  };
}

function stop() {
  releaseAll();
  if (!child) return;
  write("q");
  const proc = child;
  child = null;
  ready = false;
  queued = null;
  setTimeout(() => {
    try {
      proc.kill();
    } catch {
      /* ignore */
    }
  }, 400);
}

module.exports = { move, moveBy, down, up, releaseAll, click, rightClick, doubleClick, wheel, info, start, stop };
