"use strict";

/**
 * Download and validate the local speech assets before packaging.
 *
 * Model files stay out of Git because they are large binary artifacts. This
 * script makes a clean checkout reproducible and fails the package step rather
 * than creating an installer that silently has no wake word or OCR.
 */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { gunzipSync } = require("zlib");

const ROOT = path.resolve(__dirname, "..");
const KWS_DIR = path.join(
  ROOT,
  "electron",
  "models",
  "kws",
  "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01",
);
const OCR_DIR = path.join(ROOT, "electron", "ocr-data");
const OCR_FILE = path.join(OCR_DIR, "eng.traineddata.gz");

const KWS_ARCHIVE_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2";
const KWS_ARCHIVE_BYTES = 17626723;
const KWS_ARCHIVE_SHA256 =
  "f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a";
const OCR_DATA_URL =
  "https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int/eng.traineddata.gz";

const MIN_MODEL_BYTES = { encoder: 4096, decoder: 4096, joiner: 4096, tokens: 128, keywords: 4 };

function readableFile(file, minBytes) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size >= minBytes && (fs.accessSync(file, fs.constants.R_OK), true);
  } catch {
    return false;
  }
}

function modelFile(dir, prefix) {
  let files = [];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return "";
  }
  const int8 = files.find((name) => name.startsWith(prefix) && name.endsWith(".int8.onnx"));
  const full = files.find((name) => name.startsWith(prefix) && name.endsWith(".onnx"));
  return path.join(dir, int8 || full || "");
}

/** Mirrors the runtime resolver's required-file checks. */
function checkKwsModelDir(dir = KWS_DIR) {
  const encoder = modelFile(dir, "encoder");
  const decoder = modelFile(dir, "decoder");
  const joiner = modelFile(dir, "joiner");
  const tokens = path.join(dir, "tokens.txt");
  const keywords = ["keywords-victor.txt", "keywords.txt"]
    .map((name) => path.join(dir, name))
    .find((file) => readableFile(file, MIN_MODEL_BYTES.keywords)) || "";
  const files = { encoder, decoder, joiner, tokens, keywords };
  const missing = Object.entries(files)
    .filter(([key, file]) => !file || !readableFile(file, MIN_MODEL_BYTES[key]))
    .map(([key]) => key);
  return { ok: missing.length === 0, missing, files };
}

/** Validate the gzip header and CRC by fully inflating the language model. */
function checkOcrFile(file = OCR_FILE) {
  try {
    const compressed = fs.readFileSync(file);
    if (compressed.length < 100000 || compressed[0] !== 0x1f || compressed[1] !== 0x8b) return false;
    return gunzipSync(compressed).length > 1000000;
  } catch {
    return false;
  }
}

async function downloadBuffer(url, label) {
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(180000),
    headers: { "User-Agent": "DrDoom-asset-setup/1.0" },
  });
  if (!response.ok) throw new Error(`${label} download failed (HTTP ${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error(`${label} download returned an empty file.`);
  return bytes;
}

function findModelFolder(root, depth = 0) {
  if (depth > 4) return "";
  try {
    const names = fs.readdirSync(root, { withFileTypes: true });
    const hasEncoder = names.some((entry) => entry.isFile() && /^encoder.*\\.onnx$/i.test(entry.name));
    const hasTokens = names.some((entry) => entry.isFile() && entry.name === "tokens.txt");
    if (hasEncoder && hasTokens) return root;
    for (const entry of names) {
      if (!entry.isDirectory()) continue;
      const found = findModelFolder(path.join(root, entry.name), depth + 1);
      if (found) return found;
    }
  } catch {
    // Not a directory or not readable.
  }
  return "";
}

function generateVictorKeywords(modelDir) {
  const bpe = path.join(modelDir, "bpe.model");
  const tokens = path.join(modelDir, "tokens.txt");
  if (!readableFile(bpe, 16) || !readableFile(tokens, MIN_MODEL_BYTES.tokens)) {
    throw new Error("The downloaded wake-word archive is missing bpe.model or tokens.txt.");
  }
  const output = path.join(modelDir, "keywords-victor.txt");
  const helper = path.join(ROOT, "scripts", "kws-keywords.py");
  const pythonCandidates = process.env.PYTHON ? [process.env.PYTHON] : ["python", "py", "python3"];
  let lastError = "";
  for (const executable of pythonCandidates) {
    const result = spawnSync(
      executable,
      [helper, tokens, bpe, output, "VICTOR", "HEY VICTOR"],
      { cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: 60000 },
    );
    if (!result.error && result.status === 0 && readableFile(output, MIN_MODEL_BYTES.keywords)) {
      return output;
    }
    lastError = result.error?.message || result.stderr || result.stdout || `exit code ${result.status}`;
  }
  throw new Error(
    "Could not build the Victor keyword list. Install Python and run " +
      "`python -m pip install sentencepiece`, then run `npm run setup:assets` again. " +
      `Details: ${String(lastError).trim()}`,
  );
}

function copyModelFiles(sourceDir, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  const names = fs.readdirSync(sourceDir);
  const keep = names.filter((name) =>
    /^(encoder|decoder|joiner).*\\.onnx$/i.test(name) ||
    name === "tokens.txt" ||
    name === "bpe.model" ||
    name === "keywords-victor.txt",
  );
  for (const name of keep) fs.copyFileSync(path.join(sourceDir, name), path.join(targetDir, name));
}

async function prepareKws() {
  const existing = checkKwsModelDir();
  if (existing.ok) {
    console.log("assets: wake-word model is present and valid.");
    return;
  }

  console.log("assets: downloading the pinned sherpa-onnx wake-word model…");
  const archive = await downloadBuffer(KWS_ARCHIVE_URL, "Wake-word model");
  if (archive.length !== KWS_ARCHIVE_BYTES) {
    throw new Error(`Wake-word archive size mismatch: expected ${KWS_ARCHIVE_BYTES}, got ${archive.length} bytes.`);
  }
  const digest = crypto.createHash("sha256").update(archive).digest("hex");
  if (digest !== KWS_ARCHIVE_SHA256) {
    throw new Error("Wake-word archive SHA-256 verification failed. No model files were installed.");
  }

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-kws-"));
  try {
    const archivePath = path.join(temp, "model.tar.bz2");
    const extracted = path.join(temp, "extracted");
    fs.mkdirSync(extracted, { recursive: true });
    fs.writeFileSync(archivePath, archive);
    const tar = spawnSync("tar", ["-xjf", archivePath, "-C", extracted], {
      cwd: ROOT,
      encoding: "utf8",
      windowsHide: true,
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (tar.error || tar.status !== 0) {
      throw new Error(
        "Could not extract the wake-word archive. Ensure the system 'tar' command is available. " +
          String(tar.error?.message || tar.stderr || tar.stdout || ""),
      );
    }
    const sourceDir = findModelFolder(extracted);
    if (!sourceDir) throw new Error("The downloaded archive did not contain the expected sherpa-onnx model files.");
    generateVictorKeywords(sourceDir);
    copyModelFiles(sourceDir, KWS_DIR);
    const verified = checkKwsModelDir();
    if (!verified.ok) {
      throw new Error(`Wake-word model is incomplete after extraction: ${verified.missing.join(", ")}.`);
    }
    console.log("assets: wake-word model installed and validated.");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function prepareOcr() {
  if (checkOcrFile()) {
    console.log("assets: English OCR data is present and valid.");
    return;
  }
  console.log("assets: downloading the pinned Tesseract English OCR data…");
  const bytes = await downloadBuffer(OCR_DATA_URL, "English OCR data");
  if (bytes.length < 100000 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    throw new Error("The OCR download is not a valid gzip language-data file.");
  }
  let plain;
  try {
    plain = gunzipSync(bytes);
  } catch {
    throw new Error("The OCR language-data gzip file failed its integrity check.");
  }
  if (plain.length < 1000000) throw new Error("The OCR language data is unexpectedly small; refusing to install it.");
  fs.mkdirSync(OCR_DIR, { recursive: true });
  const tempFile = `${OCR_FILE}.download`;
  fs.writeFileSync(tempFile, bytes);
  fs.renameSync(tempFile, OCR_FILE);
  if (!checkOcrFile()) throw new Error("English OCR data did not pass its final validation.");
  console.log("assets: English OCR data installed and validated.");
}

async function main() {
  if (process.argv.includes("--check")) {
    const kws = checkKwsModelDir();
    const ocr = checkOcrFile();
    console.log(`assets: KWS ${kws.ok ? "OK" : `MISSING (${kws.missing.join(", ")})`}; OCR ${ocr ? "OK" : "MISSING/INVALID"}.`);
    if (!kws.ok || !ocr) process.exitCode = 1;
    return;
  }
  await prepareKws();
  await prepareOcr();
  console.log("assets: all local voice and OCR assets are ready for packaging.");
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`assets: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { checkKwsModelDir, checkOcrFile, prepareKws, prepareOcr };
