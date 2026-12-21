const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * Thin Windows helper for the automation skills.
 *
 * PowerShell runs with -EncodedCommand, so no quoting or escaping problem can
 * turn a file name into a command. Nothing here accepts free-form scripts from
 * the renderer or from a web page: only the fixed scripts in skills.cjs.
 */

const RUN_OPTS = { windowsHide: true, timeout: 25000, maxBuffer: 16 * 1024 * 1024 };

function ps(script, opts = {}) {
  const encoded = Buffer.from(String(script), "utf16le").toString("base64");
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { ...RUN_OPTS, ...opts },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          out: String(stdout || "").trim(),
          err: String(stderr || "").trim() || (err ? err.message : ""),
        });
      },
    );
  });
}

function runFile(file, args = [], opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { ...RUN_OPTS, ...opts }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        out: String(stdout || "").trim(),
        err: String(stderr || "").trim() || (err ? err.message : ""),
      });
    });
  });
}

/** Single quotes for a PowerShell literal. */
function q(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function home() {
  return os.homedir();
}

function knownFolders() {
  const base = home();
  const list = ["Desktop", "Documents", "Downloads", "Videos", "Pictures", "Music"];
  const extra = [];
  try {
    const entries = fs.readdirSync(base, { withFileTypes: true });
    entries.forEach((entry) => {
      if (entry.isDirectory() && /^OneDrive/i.test(entry.name)) {
        list.forEach((name) => extra.push(path.join(base, entry.name, name)));
      }
    });
  } catch {
    /* ignore */
  }
  return [...list.map((name) => path.join(base, name)), ...extra].filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

function uniquePath(target) {
  if (!fs.existsSync(target)) return target;
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const name = path.basename(target, ext);
  for (let i = 1; i < 500; i += 1) {
    const candidate = path.join(dir, `${name} (${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return target;
}

function ffmpegPath() {
  try {
    // Packaged builds keep the binary outside the asar archive.
    return require("ffmpeg-static").replace("app.asar", "app.asar.unpacked");
  } catch {
    return null;
  }
}

function desktopPath() {
  const dir = path.join(home(), "Desktop");
  return fs.existsSync(dir) ? dir : home();
}

module.exports = { ps, runFile, q, home, knownFolders, uniquePath, ffmpegPath, desktopPath };
