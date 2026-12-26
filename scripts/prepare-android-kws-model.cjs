"use strict";

/**
 * Prepare the Android sherpa-onnx wake-word assets.
 *
 * Reuses the official GigaSpeech archive cached by prepare-kws-model.cjs,
 * but copies the Android sample's full-precision model filenames because
 * the Kotlin KWS config targets those exact assets. The model is generated
 * during the build and is not committed to Git.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const MODEL_NAME = "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01";
const ARCHIVE = path.join(ROOT, "node_modules", ".cache", "drdoom-kws", MODEL_NAME + ".tar.bz2");
const SOURCE = path.join(ROOT, "electron", "models", "kws", MODEL_NAME);
const DEST = path.join(ROOT, "android", "app", "src", "main", "assets", MODEL_NAME);
const REQUIRED = [
  "encoder-epoch-12-avg-2-chunk-16-left-64.onnx",
  "decoder-epoch-12-avg-2-chunk-16-left-64.onnx",
  "joiner-epoch-12-avg-2-chunk-16-left-64.onnx",
  "tokens.txt",
  "keywords-victor.txt",
  "README.md",
];

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: ROOT, encoding: "utf8", windowsHide: true,
    maxBuffer: 16 * 1024 * 1024, ...options,
  });
}

function valid(dir) {
  return REQUIRED.every((name) => {
    try {
      const s = fs.statSync(path.join(dir, name));
      return s.isFile() && s.size > (name === "keywords-victor.txt" ? 4 : 128);
    } catch { return false; }
  });
}

function findFile(root, filename, maxDepth = 5) {
  const todo = [{ dir: root, depth: 0 }];
  while (todo.length) {
    const current = todo.pop();
    let entries;
    try { entries = fs.readdirSync(current.dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(current.dir, entry.name);
      if (entry.isFile() && entry.name === filename) return full;
      if (entry.isDirectory() && current.depth < maxDepth) todo.push({ dir: full, depth: current.depth + 1 });
    }
  }
  return "";
}

function extract(archive, target) {
  fs.mkdirSync(target, { recursive: true });
  const tar = run(process.env.DRDOOM_TAR || "tar", ["-xjf", archive, "-C", target]);
  if (!tar.error && tar.status === 0) return;
  const code = [
    "import os,sys,tarfile",
    "archive,target=sys.argv[1],os.path.abspath(sys.argv[2])",
    "with tarfile.open(archive,'r:bz2') as tf:",
    "  for member in tf.getmembers():",
    "    out=os.path.abspath(os.path.join(target,member.name))",
    "    if os.path.commonpath([target,out]) != target: raise RuntimeError('Unsafe archive path')",
    "  tf.extractall(target)"
  ].join("\n");
  const candidates = process.platform === "win32" ? [["py", ["-3"]], ["python", []]] : [["python3", []], ["python", []]];
  for (const [cmd, prefix] of candidates) {
    const result = run(cmd, prefix.concat(["-c", code, archive, target]));
    if (!result.error && result.status === 0) return;
  }
  throw new Error("Could not extract the KWS archive. Install tar with bzip2 support or Python 3.");
}

function main() {
  if (valid(DEST)) {
    console.log("[prepare-android-kws] Android wake-word assets already prepared.");
    return;
  }

  if (!fs.existsSync(ARCHIVE)) {
    console.log("[prepare-android-kws] Preparing the shared official model archive...");
    const prepared = run(process.execPath, [path.join(__dirname, "prepare-kws-model.cjs")], { stdio: "inherit" });
    if (prepared.error || prepared.status !== 0 || !fs.existsSync(ARCHIVE)) {
      throw new Error("The official KWS archive could not be prepared for Android.");
    }
  }

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-android-kws-"));
  try {
    extract(ARCHIVE, temp);
    const sourceNames = [
      "encoder-epoch-12-avg-2-chunk-16-left-64.onnx",
      "decoder-epoch-12-avg-2-chunk-16-left-64.onnx",
      "joiner-epoch-12-avg-2-chunk-16-left-64.onnx",
      "tokens.txt",
      "README.md",
    ];
    const found = {};
    for (const name of sourceNames) {
      found[name] = findFile(temp, name);
      if (!found[name]) throw new Error("Official Android KWS model asset is missing: " + name);
    }

    const staged = DEST + ".staging";
    fs.rmSync(staged, { recursive: true, force: true });
    fs.mkdirSync(staged, { recursive: true });
    for (const name of sourceNames) fs.copyFileSync(found[name], path.join(staged, name));

    const keywordSource = path.join(SOURCE, "keywords-victor.txt");
    if (!fs.existsSync(keywordSource)) throw new Error("Prepared Victor keyword tokens are missing: " + keywordSource);
    fs.copyFileSync(keywordSource, path.join(staged, "keywords-victor.txt"));

    if (!valid(staged)) throw new Error("One or more Android KWS assets failed validation.");
    fs.rmSync(DEST, { recursive: true, force: true });
    fs.renameSync(staged, DEST);
    console.log("[prepare-android-kws] Android wake-word assets prepared:");
    for (const name of REQUIRED) {
      console.log("  " + name + ": " + (fs.statSync(path.join(DEST, name)).size / 1024).toFixed(1) + " KB");
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error("[prepare-android-kws] ERROR:", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
