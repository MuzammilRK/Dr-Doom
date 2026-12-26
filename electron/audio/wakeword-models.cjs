/**
 * Wake-word model resolver.
 *
 * Native sherpa-onnx reads model files with normal file calls, so it cannot
 * open a file inside app.asar. This module finds the real, unpacked model
 * folder, checks every required file, and returns a clear diagnostic when a
 * file is missing or not readable.
 *
 * It never hardcodes an install folder. The caller passes the Electron paths
 * (or this module reads them from `electron` when it is available).
 */
const fs = require("fs");
const path = require("path");

const REQUIRED = ["encoder", "decoder", "joiner", "tokens", "keywords"];
/** Smallest usable size for each file. A keyword list is only a few lines. */
const MIN_BYTES = { encoder: 4096, decoder: 4096, joiner: 4096, tokens: 128, keywords: 4 };
const DEFAULT_MIN_BYTES = 128;

function electronApp() {
  try {
    // Only present inside the Electron main process.
    const electron = require("electron");
    if (electron && electron.app) return electron;
  } catch {
    /* plain Node, for tools and tests */
  }
  return null;
}

/**
 * Candidate model roots, best first.
 * A root may be the model folder itself, the `kws` folder, or a folder that
 * holds one model subfolder.
 */
function candidateRoots(options = {}) {
  const el = options.electron || electronApp();
  const isPackaged = options.isPackaged ?? (el ? !!el.app.isPackaged : false);
  const appPath = options.appPath || (el ? el.app.getAppPath() : path.resolve(__dirname, "..", ".."));
  const resourcesPath = options.resourcesPath || (typeof process !== "undefined" && process.resourcesPath ? process.resourcesPath : "");
  const here = options.dirname || __dirname;
  const out = [];

  if (options.modelDir) out.push(options.modelDir);
  if (process.env.DRDOOM_KWS_MODEL) out.push(process.env.DRDOOM_KWS_MODEL);

  // Real files of a packaged app.
  if (resourcesPath) {
    out.push(path.join(resourcesPath, "app.asar.unpacked", "electron", "models", "kws"));
    out.push(path.join(resourcesPath, "app.asar.unpacked", "electron", "models"));
    out.push(path.join(resourcesPath, "models", "kws"));
  }
  // Development and source runs.
  out.push(path.join(appPath, "electron", "models", "kws"));
  out.push(path.join(appPath, "models", "kws"));
  out.push(path.join(here, "..", "models", "kws"));
  // The app path inside an asar; used only as a last resort in development.
  if (appPath.includes("app.asar")) out.push(path.join(appPath, "electron", "models", "kws"));

  if (el && el.app) {
    try {
      out.push(path.join(el.app.getPath("userData"), "models", "kws"));
    } catch {
      /* userData may not exist yet */
    }
  }

  const dead = isPackaged ? /app\.asar[\\/](?!unpacked)/ : null;
  const clean = [];
  for (const root of out) {
    if (!root) continue;
    if (dead && dead.test(root)) continue;
    if (!clean.includes(root)) clean.push(root);
  }
  return clean;
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function hasTokens(dir) {
  return fs.existsSync(path.join(dir, "tokens.txt"));
}

/** One model folder from a root, or "" when the root has no model. */
function modelDirIn(root) {
  if (!root || !isDir(root)) return "";
  if (hasTokens(root)) return root;
  try {
    const names = fs.readdirSync(root);
    // Prefer a sherpa-onnx keyword folder.
    const sorted = names.slice().sort((a, b) => Number(!/kws|zipformer/i.test(a)) - Number(!/kws|zipformer/i.test(b)));
    for (const name of sorted) {
      const dir = path.join(root, name);
      if (isDir(dir) && hasTokens(dir)) return dir;
    }
    // The archive may keep the model one level deeper.
    for (const name of sorted) {
      const dir = path.join(root, name);
      if (!isDir(dir)) continue;
      for (const inner of fs.readdirSync(dir)) {
        const deep = path.join(dir, inner);
        if (isDir(deep) && hasTokens(deep)) return deep;
      }
    }
  } catch {
    /* unreadable root */
  }
  return "";
}

function pickFile(dir, prefix) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return "";
  }
  const int8 = names.find((f) => f.startsWith(prefix) && f.endsWith(".int8.onnx"));
  if (int8) return path.join(dir, int8);
  const full = names.find((f) => f.startsWith(prefix) && f.endsWith(".onnx"));
  return full ? path.join(dir, full) : "";
}

function fileInfo(file, key = "") {
  const min = MIN_BYTES[key] || DEFAULT_MIN_BYTES;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { ok: false, reason: "not a file", bytes: 0 };
    if (st.size < min) return { ok: false, reason: `only ${st.size} bytes, ${min} needed`, bytes: st.size };
    fs.accessSync(file, fs.constants.R_OK);
    return { ok: true, bytes: st.size };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err), bytes: 0 };
  }
}

/** Find the model and check all five files. */
function resolve(options = {}) {
  const tried = candidateRoots(options);
  let dir = "";
  for (const root of tried) {
    dir = modelDirIn(root);
    if (dir) break;
  }
  if (!dir) {
    return {
      ok: false,
      reason: "model-missing",
      mode: options.isPackaged ?? electronApp()?.app?.isPackaged ? "packaged" : "development",
      dir: "",
      files: {},
      missing: ["the wake-word model folder"],
      tried,
      error: `The wake-word model folder is missing. I looked in: ${tried.join(" ; ")}.`,
    };
  }

  const files = {
    dir,
    encoder: pickFile(dir, "encoder"),
    decoder: pickFile(dir, "decoder"),
    joiner: pickFile(dir, "joiner"),
    tokens: fs.existsSync(path.join(dir, "tokens.txt")) ? path.join(dir, "tokens.txt") : "",
    keywords: ["keywords-victor.txt", "keywords.txt"]
      .map((f) => path.join(dir, f))
      .find((f) => fs.existsSync(f)) || "",
  };

  const missing = [];
  const bad = [];
  for (const key of REQUIRED) {
    const file = files[key];
    const label = key === "tokens" ? "tokens.txt" : key === "keywords" ? "the keyword list" : `the ${key}`;
    if (!file) {
      missing.push(label);
      continue;
    }
    const info = fileInfo(file, key);
    if (!info.ok) bad.push(`${label} (${info.reason})`);
  }

  if (missing.length || bad.length) {
    const parts = [...missing, ...bad];
    return {
      ok: false,
      reason: "model-incomplete",
      mode: options.isPackaged ?? electronApp()?.app?.isPackaged ? "packaged" : "development",
      dir,
      files,
      missing: parts,
      tried,
      error: `The wake-word model is not complete in ${dir}. Not usable: ${parts.join(", ")}.`,
    };
  }

  return {
    ok: true,
    reason: "",
    mode: (options.isPackaged ?? electronApp()?.app?.isPackaged) ? "packaged" : "development",
    dir,
    model: path.basename(dir),
    files,
    missing: [],
    tried,
    error: "",
  };
}

/** Human repair hint for the reliability panel. */
function repairHint(result) {
  if (!result || result.ok) return "";
  if (result.reason === "model-missing") {
    return "The wake-word model was not packaged. Rebuild Dr Doom with `npm run pack` so the official model is prepared and copied to resources/models/kws, then reinstall the new build. Do not copy model files into app.asar.";
  }
  return `Replace the unusable files in ${result.dir}: ${(result.missing || []).join(", ")}.`;
}

module.exports = { resolve, candidateRoots, modelDirIn, repairHint, REQUIRED, MIN_BYTES };
