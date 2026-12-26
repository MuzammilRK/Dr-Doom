"use strict";

const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const MODEL_ID = "whisper-small";
const MODEL_COMMIT = "8f3c18b358db4d1f2fc1eae49d75cd20989e4309";
const MODEL_REPO = "csukuangfj/sherpa-onnx-whisper-small";
const MODEL_DIR = path.resolve(
  process.env.DRDOOM_WHISPER_MODEL_DIR ||
  path.join(ROOT, "electron", "models", MODEL_ID)
);
const BASE_URL = "https://huggingface.co/" + MODEL_REPO + "/resolve/" + MODEL_COMMIT + "/";

const FILES = [
  {
    name: "small-encoder.int8.onnx",
    bytes: 112442483,
    sha256: "4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9",
  },
  {
    name: "small-decoder.int8.onnx",
    bytes: 262226114,
    sha256: "acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee",
  },
  {
    name: "small-tokens.txt",
    bytes: 816730,
    sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126",
  },
];

function log(message) {
  console.log("[prepare-whisper] " + message);
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const input = fs.createReadStream(file);
    input.on("data", (chunk) => hash.update(chunk));
    input.on("error", reject);
    input.on("end", () => resolve(hash.digest("hex")));
  });
}

async function isValid(file, spec) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size !== spec.bytes) return false;
    return (await sha256File(file)) === spec.sha256;
  } catch {
    return false;
  }
}

function download(url, destination, expectedBytes, redirects = 0) {
  if (redirects > 10) {
    return Promise.reject(new Error("Too many redirects downloading Whisper assets."));
  }

  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error("Invalid Whisper model download URL."));
      return;
    }

    const getter = parsed.protocol === "https:" ? https.get : parsed.protocol === "http:" ? http.get : null;
    if (!getter) {
      reject(new Error("Unsupported Whisper model URL protocol: " + parsed.protocol));
      return;
    }

    const request = getter(parsed, {
      headers: {
        "User-Agent": "Dr-Doom-Whisper-Model-Setup",
        "Accept": "application/octet-stream",
      },
      timeout: 180000,
    }, (response) => {
      const status = Number(response.statusCode || 0);
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        response.resume();
        download(new URL(response.headers.location, parsed).toString(), destination, expectedBytes, redirects + 1)
          .then(resolve, reject);
        return;
      }

      if (status !== 200) {
        response.resume();
        reject(new Error("Whisper download failed with HTTP " + status + ": " + parsed.hostname));
        return;
      }

      const contentType = String(response.headers["content-type"] || "").toLowerCase();
      if (contentType.includes("text/html")) {
        response.resume();
        reject(new Error("The model server returned HTML instead of a model file."));
        return;
      }

      const partial = destination + ".partial";
      try { fs.rmSync(partial, { force: true }); } catch { /* ignore */ }
      const output = fs.createWriteStream(partial);
      let received = 0;

      response.on("data", (chunk) => {
        received += chunk.length;
        if (received > expectedBytes) {
          response.destroy(new Error("Whisper asset is larger than its pinned expected size."));
        }
      });
      response.on("error", (err) => output.destroy(err));
      output.on("error", (err) => {
        try { fs.rmSync(partial, { force: true }); } catch { /* ignore */ }
        reject(err);
      });
      output.on("finish", () => output.close(() => {
        if (received !== expectedBytes) {
          try { fs.rmSync(partial, { force: true }); } catch { /* ignore */ }
          reject(new Error("Whisper asset size mismatch: expected " + expectedBytes + " bytes, received " + received + "."));
          return;
        }
        try {
          fs.rmSync(destination, { force: true });
          fs.renameSync(partial, destination);
          resolve({ bytes: received });
        } catch (err) {
          reject(err);
        }
      }));
      response.pipe(output);
    });

    request.on("timeout", () => request.destroy(new Error("Timed out downloading a Whisper model file.")));
    request.on("error", (err) => {
      try { fs.rmSync(destination + ".partial", { force: true }); } catch { /* ignore */ }
      reject(err);
    });
  });
}

async function main() {
  fs.mkdirSync(MODEL_DIR, { recursive: true });
  let downloadedAny = false;

  for (const spec of FILES) {
    const destination = path.join(MODEL_DIR, spec.name);
    const valid = process.env.DRDOOM_WHISPER_FORCE !== "1" && await isValid(destination, spec);

    if (valid) {
      log(spec.name + ": verified, already present.");
      continue;
    }

    const url = BASE_URL + encodeURIComponent(spec.name) + "?download=true";
    log("Downloading " + spec.name + " (" + (spec.bytes / 1024 / 1024).toFixed(1) + " MB)...");
    await download(url, destination, spec.bytes);
    const digest = await sha256File(destination);
    if (digest !== spec.sha256) {
      fs.rmSync(destination, { force: true });
      throw new Error("SHA-256 verification failed for " + spec.name + ". The file was removed.");
    }
    log(spec.name + ": download and SHA-256 verified.");
    downloadedAny = true;
  }

  const missing = [];
  for (const spec of FILES) {
    if (!(await isValid(path.join(MODEL_DIR, spec.name), spec))) missing.push(spec.name);
  }
  if (missing.length) {
    throw new Error("Whisper model preparation is incomplete: " + missing.join(", "));
  }

  const totalMb = FILES.reduce((sum, file) => sum + file.bytes, 0) / 1024 / 1024;
  log("Model ready at " + MODEL_DIR);
  log("Verified runtime files: " + FILES.length + "; total " + totalMb.toFixed(1) + " MB.");
  if (!downloadedAny) log("No download was needed.");
}

main().catch((err) => {
  console.error("[prepare-whisper] ERROR: " + (err instanceof Error ? err.message : String(err)));
  console.error("[prepare-whisper] Speech-model setup failed; the Windows package must not be distributed without these files.");
  process.exitCode = 1;
});
