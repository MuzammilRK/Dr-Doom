"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");
const http = require("http");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const MODEL_NAME = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01";
const MODEL_URL = process.env.DRDOOM_KWS_MODEL_URL ||
  ("https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/" + MODEL_NAME + ".tar.bz2");
const MODEL_ROOT = path.join(ROOT, "electron", "models", "kws");
const MODEL_DIR = path.join(MODEL_ROOT, MODEL_NAME);
const PREPARED = [
  "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
  "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
  "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
  "tokens.txt",
  "keywords-victor.txt",
  "README.md",
];

function log(message) { console.log("[prepare-kws] " + message); }

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: ROOT, encoding: "utf8", windowsHide: true,
    maxBuffer: 16 * 1024 * 1024, ...options,
  });
}

function completeModel(dir = MODEL_DIR) {
  return PREPARED.every((name) => {
    try {
      const stat = fs.statSync(path.join(dir, name));
      return stat.isFile() && stat.size > (name === "keywords-victor.txt" ? 4 : 128);
    } catch { return false; }
  });
}

function download(url, destination, redirects = 0) {
  if (redirects > 8) return Promise.reject(new Error("Too many redirects downloading the wake-word model."));
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const getter = parsed.protocol === "https:" ? https.get : parsed.protocol === "http:" ? http.get : null;
    if (!getter) return reject(new Error("Unsupported model URL protocol: " + parsed.protocol));
    const request = getter(parsed, {
      headers: { "User-Agent": "Dr-Doom-KWS-Model-Setup" }, timeout: 120000,
    }, (response) => {
      const status = Number(response.statusCode || 0);
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        response.resume();
        download(new URL(response.headers.location, parsed).toString(), destination, redirects + 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error("Model download failed with HTTP " + status + "."));
        return;
      }
      const partial = destination + ".partial";
      try { fs.rmSync(partial, { force: true }); } catch { /* ignore */ }
      const output = fs.createWriteStream(partial);
      let received = 0;
      response.on("data", (chunk) => {
        received += chunk.length;
        if (received > 250 * 1024 * 1024) response.destroy(new Error("Wake-word archive exceeded the 250 MB safety limit."));
      });
      response.on("error", (err) => output.destroy(err));
      output.on("error", (err) => {
        try { fs.rmSync(partial, { force: true }); } catch { /* ignore */ }
        reject(err);
      });
      output.on("finish", () => output.close(() => {
        if (received < 1024 * 1024) {
          try { fs.rmSync(partial, { force: true }); } catch { /* ignore */ }
          reject(new Error("Downloaded archive is unexpectedly small (" + received + " bytes)."));
        } else {
          try {
            fs.rmSync(destination, { force: true });
            fs.renameSync(partial, destination);
            resolve({ bytes: received });
          } catch (err) { reject(err); }
        }
      }));
      response.pipe(output);
    });
    request.on("timeout", () => request.destroy(new Error("Timed out downloading the wake-word model.")));
    request.on("error", (err) => {
      try { fs.rmSync(destination + ".partial", { force: true }); } catch { /* ignore */ }
      reject(err);
    });
  });
}

function extractArchive(archive, destination) {
  fs.mkdirSync(destination, { recursive: true });
  const tar = run(process.env.DRDOOM_TAR || "tar", ["-xjf", archive, "-C", destination]);
  if (!tar.error && tar.status === 0) return;

  const pyCode = [
    "import os, sys, tarfile",
    "archive, target = sys.argv[1], os.path.abspath(sys.argv[2])",
    "with tarfile.open(archive, 'r:bz2') as tf:",
    "  for member in tf.getmembers():",
    "    out = os.path.abspath(os.path.join(target, member.name))",
    "    if os.path.commonpath([target, out]) != target: raise RuntimeError('Unsafe archive path')",
    "  tf.extractall(target)"
  ].join("\n");
  const candidates = process.platform === "win32" ? [["py", ["-3"]], ["python", []]] : [["python3", []], ["python", []]];
  for (const item of candidates) {
    const result = run(item[0], item[1].concat(["-c", pyCode, archive, destination]));
    if (!result.error && result.status === 0) return;
  }
  throw new Error("Cannot extract the .tar.bz2 model. Install tar with bzip2 support or Python 3. " +
    (tar.error ? tar.error.message : (tar.stderr || "tar exit code " + tar.status)));
}

function findFile(root, filename, maxDepth = 5) {
  const pending = [{ dir: root, depth: 0 }];
  while (pending.length) {
    const current = pending.pop();
    let entries;
    try { entries = fs.readdirSync(current.dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(current.dir, entry.name);
      if (entry.isFile() && entry.name === filename) return full;
      if (entry.isDirectory() && current.depth < maxDepth) pending.push({ dir: full, depth: current.depth + 1 });
    }
  }
  return "";
}

function findDir(root, dirname, maxDepth = 5) {
  const pending = [{ dir: root, depth: 0 }];
  while (pending.length) {
    const current = pending.pop();
    let entries;
    try { entries = fs.readdirSync(current.dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(current.dir, entry.name);
      if (entry.isDirectory() && entry.name === dirname) return full;
      if (entry.isDirectory() && current.depth < maxDepth) pending.push({ dir: full, depth: current.depth + 1 });
    }
  }
  return "";
}

function findPythonWithSentencePiece() {
  const candidates = process.platform === "win32" ? [["py", ["-3"]], ["python", []]] : [["python3", []], ["python", []]];
  for (const item of candidates) {
    const check = run(item[0], item[1].concat(["-c", "import sentencepiece"]));
    if (!check.error && check.status === 0) return { command: item[0], prefix: item[1] };
  }
  if (process.env.DRDOOM_SKIP_PIP_INSTALL === "1") {
    throw new Error("Python package sentencepiece is missing. Run: python -m pip install sentencepiece");
  }
  for (const item of candidates) {
    const probe = run(item[0], item[1].concat(["--version"]));
    if (probe.error || probe.status !== 0) continue;
    log("Installing build-only dependency sentencepiece...");
    const installed = run(item[0], item[1].concat(["-m", "pip", "install", "--user", "sentencepiece"]));
    if (!installed.error && installed.status === 0) {
      const check = run(item[0], item[1].concat(["-c", "import sentencepiece"]));
      if (!check.error && check.status === 0) return { command: item[0], prefix: item[1] };
    }
  }
  throw new Error("Python 3 with pip and sentencepiece is required. Install Python 3, then run: python -m pip install sentencepiece");
}

function generateKeywords(tokensFile, bpeFile, outputFile) {
  const python = findPythonWithSentencePiece();
  const helper = path.join(__dirname, "kws-keywords.py");
  if (!fs.existsSync(helper)) throw new Error("Missing keyword generator: " + helper);
  const result = run(python.command, python.prefix.concat([helper, tokensFile, bpeFile, outputFile, "VICTOR", "HEY VICTOR"]));
  if (result.error || result.status !== 0) {
    throw new Error("Failed to generate Victor keyword tokens. " + (result.stderr || (result.error && result.error.message) || ("exit code " + result.status)));
  }
  if (!fs.existsSync(outputFile) || fs.statSync(outputFile).size < 4) {
    throw new Error("Keyword generation did not produce a valid keywords-victor.txt.");
  }
}

async function main() {
  if (completeModel() && process.env.DRDOOM_FORCE_KWS_DOWNLOAD !== "1") {
    log("Model already prepared: " + MODEL_DIR);
    return;
  }
  fs.mkdirSync(MODEL_ROOT, { recursive: true });
  const cache = path.join(ROOT, "node_modules", ".cache", "drdoom-kws");
  fs.mkdirSync(cache, { recursive: true });
  const archive = path.join(cache, MODEL_NAME + ".tar.bz2");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-kws-"));

  try {
    if (!fs.existsSync(archive) || fs.statSync(archive).size < 1024 * 1024) {
      log("Downloading the official sherpa-onnx GigaSpeech keyword model...");
      const downloaded = await download(MODEL_URL, archive);
      log("Downloaded " + (downloaded.bytes / 1024 / 1024).toFixed(1) + " MB.");
    } else {
      log("Using cached model archive.");
    }

    log("Extracting model archive...");
    extractArchive(archive, temp);

    const sourceNames = [
      "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
      "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
      "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
      "tokens.txt", "bpe.model", "README.md",
    ];
    const sourceFiles = {};
    for (const name of sourceNames) {
      sourceFiles[name] = findFile(temp, name);
      if (!sourceFiles[name]) throw new Error("Official model archive is missing: " + name);
    }

    const staged = MODEL_DIR + ".staging";
    fs.rmSync(staged, { recursive: true, force: true });
    fs.mkdirSync(staged, { recursive: true });
    for (const name of sourceNames.slice(0, 4)) {
      fs.copyFileSync(sourceFiles[name], path.join(staged, name));
    }
    generateKeywords(path.join(staged, "tokens.txt"), sourceFiles["bpe.model"], path.join(staged, "keywords-victor.txt"));
    fs.copyFileSync(sourceFiles["README.md"], path.join(staged, "README.md"));

    // Keep upstream sample audio for offline keyword-spotter regression tests.
    // These files are not included in the packaged EXE or APK runtime filters.
    const testWavs = findDir(temp, "test_wavs");
    if (testWavs) fs.cpSync(testWavs, path.join(staged, "test_wavs"), { recursive: true });

    for (const name of PREPARED) {
      const full = path.join(staged, name);
      if (!fs.existsSync(full) || fs.statSync(full).size < (name === "keywords-victor.txt" ? 4 : 128)) {
        throw new Error("Prepared model asset is missing or invalid: " + name);
      }
    }

    fs.rmSync(MODEL_DIR, { recursive: true, force: true });
    fs.renameSync(staged, MODEL_DIR);
    log("Wake-word model prepared:");
    for (const name of PREPARED) {
      log("  " + name + ": " + (fs.statSync(path.join(MODEL_DIR, name)).size / 1024).toFixed(1) + " KB");
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[prepare-kws] ERROR: " + (err instanceof Error ? err.message : String(err)));
  console.error("[prepare-kws] Windows packaging is stopped so an installer without a working wake-word model is not produced.");
  process.exitCode = 1;
});
