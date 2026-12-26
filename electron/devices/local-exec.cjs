"use strict";

/**
 * Narrow local executor for tasks received from paired Android devices.
 * It accepts only explicit capabilities from shared/contracts/capabilities.json.
 * It never accepts arbitrary shell commands, arbitrary file paths, or scripts.
 */
const { execFile } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);

const MEDIA_KEYS = Object.freeze({
  "play-pause": 0xB3,
  "next-track": 0xB0,
  "previous-track": 0xB1,
  mute: 0xAD,
  "volume-down": 0xAE,
  "volume-up": 0xAF,
});

const SHORTCUTS = Object.freeze({
  copy: "^c",
  paste: "^v",
  "select-all": "^a",
  undo: "^z",
  save: "^s",
  enter: "{ENTER}",
  escape: "{ESC}",
  "alt-tab": "%{TAB}",
});

function result(ok, detail, data) {
  return { ok, status: ok ? "done" : "failed", detail, data: data || null };
}

async function runPowerShell(script) {
  if (process.platform !== "win32") {
    return { ok: false, error: "This action is available only on Windows." };
  }
  try {
    const output = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 },
    );
    return { ok: true, stdout: String(output.stdout || "").trim(), stderr: String(output.stderr || "").trim() };
  } catch (err) {
    return {
      ok: false,
      error: err && err.stderr ? String(err.stderr).trim() : err instanceof Error ? err.message : String(err),
    };
  }
}

function mediaScript(vk) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class DrDoomMediaKeys { [DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'",
    "[DrDoomMediaKeys]::keybd_event(" + vk + ", 0, 0, [UIntPtr]::Zero)",
    "[DrDoomMediaKeys]::keybd_event(" + vk + ", 0, 2, [UIntPtr]::Zero)",
  ].join("; ");
}

function shortcutScript(sequence) {
  // sequence comes from the immutable SHORTCUTS table, never from user input.
  const escaped = sequence.replace(/'/g, "''");
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Windows.Forms",
    "[System.Windows.Forms.SendKeys]::SendWait('" + escaped + "')",
  ].join("; ");
}

function resolveShell(injected) {
  if (injected && typeof injected.openExternal === "function") return injected;
  try {
    const electron = require("electron");
    return electron && electron.shell ? electron.shell : null;
  } catch {
    return null;
  }
}

function createLocalExecutor({ apps, brain, files, store, userId, version, shell: injectedShell }) {
  function uid() {
    return typeof userId === "function" ? userId() : userId;
  }

  return async function executeLocal(task) {
    if (!task || typeof task !== "object") return result(false, "The PC received an invalid task.");
    const parameters = task.parameters && typeof task.parameters === "object" ? task.parameters : {};

    if (task.capability === "device.status") {
      return {
        ok: true,
        status: "done",
        detail: "Windows PC is online.",
        data: { platform: process.platform, appVersion: String(version || "") },
      };
    }

    if (task.capability === "app.open") {
      const wanted = String(parameters.app || "").trim();
      if (!wanted) return result(false, "Tell me which application to open.");
      const found = await apps.resolve(wanted);
      if (!found.ok) {
        if (found.reason === "ambiguous" && found.options && found.options.length) {
          return result(false, "More than one app matches " + wanted + ": " + found.options.join(", ") + ".");
        }
        return result(false, "I did not find " + wanted + " on this PC.");
      }
      const res = await apps.launch(found.app);
      return {
        ok: !!res.ok,
        status: res.ok ? "done" : "failed",
        detail: res.ok ? (res.detail || ("Opened " + (found.app.title || wanted))) : (res.error || "Windows could not start that app."),
        data: { app: found.app.title || found.app.name || wanted },
      };
    }

    if (task.capability === "file.search") {
      if (!files || typeof files.search !== "function") return result(false, "File search is not available on this PC.");
      const user = uid();
      if (!user) return result(false, "No user is signed in on this PC.");
      const query = String(parameters.query || "").trim();
      if (!query) return result(false, "Tell me what file to find.");
      let res;
      try {
        res = await files.search(store, user, query, { limit: 10, content: false });
      } catch (err) {
        return result(false, err instanceof Error ? err.message : "File search failed.");
      }
      if (!res || res.ok === false) return result(false, (res && res.error) || "File search failed.");
      const hits = Array.isArray(res.files) ? res.files.slice(0, 8) : [];
      if (!hits.length) {
        return { ok: true, status: "done", detail: "No files match " + query + " in the approved folders on this PC.", data: { files: [] } };
      }
      return {
        ok: true,
        status: "done",
        detail: hits.length + " files match " + query + " on the PC: " + hits.map((h) => h.name).join(", ") + ".",
        data: { files: hits.map((h) => ({ name: h.name, dir: h.dir || "", ext: h.ext || "" })) },
      };
    }

    if (task.capability === "chat.ask") {
      const user = uid();
      if (!user) return result(false, "No user is signed in on this PC.");
      const res = await brain.reply(store, user, String(parameters.text || ""));
      return { ok: true, status: "done", detail: String(res.reply || "").slice(0, 1200) };
    }

    if (task.capability === "pc.url.open") {
      const raw = String(parameters.url || "").trim();
      if (!raw || raw.length > 2048) return result(false, "Provide a valid website address.");
      let parsed;
      try { parsed = new URL(raw); } catch { return result(false, "That website address is not valid."); }
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
        return result(false, "Only HTTP or HTTPS website addresses without embedded credentials can be opened.");
      }
      const shell = resolveShell(injectedShell);
      if (!shell) return result(false, "Windows browser launching is unavailable in this process.");
      try {
        await shell.openExternal(parsed.toString());
        return result(true, "Opened " + parsed.hostname + " on the Windows PC.", { url: parsed.toString() });
      } catch (err) {
        return result(false, err instanceof Error ? err.message : "Windows could not open that website.");
      }
    }

    if (task.capability === "pc.media.control") {
      const action = String(parameters.action || "").trim().toLowerCase();
      const vk = MEDIA_KEYS[action];
      if (!vk) return result(false, "Unsupported media action. Use play-pause, next-track, previous-track, mute, volume-up or volume-down.");
      const ran = await runPowerShell(mediaScript(vk));
      return ran.ok ? result(true, "Sent " + action + " to Windows media controls.", { action: action }) : result(false, ran.error);
    }

    if (task.capability === "pc.keyboard.shortcut") {
      const action = String(parameters.action || "").trim().toLowerCase();
      const sequence = SHORTCUTS[action];
      if (!sequence) return result(false, "Unsupported keyboard shortcut.");
      const ran = await runPowerShell(shortcutScript(sequence));
      return ran.ok ? result(true, "Sent the " + action + " shortcut to the Windows PC.", { action: action }) : result(false, ran.error);
    }

    return result(false, "This PC does not support that capability.");
  };
}

module.exports = {
  createLocalExecutor,
  MEDIA_KEYS,
  SHORTCUTS,
  mediaScript,
  shortcutScript,
};
