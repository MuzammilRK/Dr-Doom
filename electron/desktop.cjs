const { spawn } = require("child_process");

/**
 * Small, allow-listed desktop action layer. Victor cannot run an open admin
 * shell. Every action is listed here, needs an explicit approval flag and is
 * written to the audit log by the caller.
 */
const APPS = {
  notepad: "notepad.exe",
  calculator: "calc.exe",
  paint: "mspaint.exe",
  explorer: "explorer.exe",
  clock: "ms-clock:",
  settings: "ms-settings:",
};

function openUrl(shell, url) {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) return { ok: false, error: "Only web links are allowed." };
    shell.openExternal(parsed.toString());
    return { ok: true, detail: `Opened ${parsed.hostname}` };
  } catch {
    return { ok: false, error: "That is not a valid web link." };
  }
}

function openApp(app) {
  const key = String(app || "").toLowerCase().trim();
  const exe = APPS[key];
  if (!exe) {
    return { ok: false, error: `App not on the allow list: ${app}` };
  }
  try {
    spawn("cmd.exe", ["/c", "start", "", exe], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return { ok: true, detail: `Opened ${key}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function run(shell, action) {
  if (!action || !action.type) return { ok: false, error: "No action given." };
  if (action.type === "open_url") return openUrl(shell, action.url);
  if (action.type === "open_app") return openApp(action.app);
  return { ok: false, error: `Action not allowed: ${action.type}` };
}

const ALLOWED_APPS = Object.keys(APPS);

module.exports = { run, ALLOWED_APPS };
