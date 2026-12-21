const fs = require("fs");
const os = require("os");
const path = require("path");

// Tesseract runs fully on this computer. The English model ships with the app,
// so OCR needs no API key and no internet connection.

let workerPromise = null;
let dataDir = null;

function localDataDir() {
  if (dataDir) return dataDir;
  const source = path.join(__dirname, "ocr-data", "eng.traineddata.gz");
  const dir = path.join(os.tmpdir(), "radha-ocr");
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "eng.traineddata.gz");
  try {
    if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(source).size) {
      fs.copyFileSync(source, target);
    }
  } catch {
    // If the copy fails, use the packaged folder directly.
    dataDir = path.dirname(source);
    return dataDir;
  }
  dataDir = dir;
  return dataDir;
}

// Worker threads cannot start from inside app.asar, so point them at the
// unpacked copy when the app is installed.
function fromDisk(target) {
  return target.includes("app.asar") ? target.replace("app.asar", "app.asar.unpacked") : target;
}

function modulePaths() {
  const jsRoot = path.dirname(path.dirname(require.resolve("tesseract.js")));
  const coreEntry = require.resolve("tesseract.js-core");
  return {
    workerPath: fromDisk(path.join(jsRoot, "src", "worker-script", "node", "index.js")),
    corePath: fromDisk(path.dirname(coreEntry)),
  };
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = require("tesseract.js");
      const dir = localDataDir();
      const worker = await createWorker("eng", 1, {
        ...modulePaths(),
        langPath: dir,
        cachePath: dir,
        gzip: true,
        logger: () => {},
        errorHandler: () => {},
      });
      return worker;
    })();
    workerPromise.catch(() => {
      workerPromise = null;
    });
  }
  return workerPromise;
}

/** Read text from a PNG/JPEG buffer or file path. Returns clean text. */
async function recognizeImage(input) {
  let filePath = input;
  if (Buffer.isBuffer(input)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "radha-ocr-page-"));
    filePath = path.join(tmp, "page.png");
    fs.writeFileSync(filePath, input);
  }
  try {
    const worker = await getWorker();
    const result = await worker.recognize(filePath);
    const text = String(result?.data?.text || "")
      .replace(/\r/g, "")
      .replace(/[ \t]+/g, " ")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n")
      .trim();
    return { text, confidence: Math.round(result?.data?.confidence || 0) };
  } finally {
    if (Buffer.isBuffer(input) && filePath) {
      try {
        fs.rmSync(path.dirname(filePath), { recursive: true, force: true });
      } catch {
        // Temp cleanup is best effort.
      }
    }
  }
}

async function stopWorker() {
  if (!workerPromise) return;
  try {
    const worker = await workerPromise;
    await worker.terminate();
  } catch {
    // Worker already gone.
  }
  workerPromise = null;
}

module.exports = { recognizeImage, stopWorker };
