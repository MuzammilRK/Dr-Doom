"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const resolver = require("../electron/audio/wakeword-models.cjs");

const FILES = {
  "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx": 8192,
  "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx": 8192,
  "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx": 8192,
  "tokens.txt": 256,
  "keywords-victor.txt": 32,
};

function makeModel(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of Object.entries(FILES)) {
    fs.writeFileSync(path.join(dir, name), Buffer.alloc(bytes, 1));
  }
}

test("packaged resolver finds models in extraResources/models/kws", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-kws-resolver-"));
  try {
    const resources = path.join(temp, "resources");
    const modelDir = path.join(resources, "models", "kws", "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01");
    makeModel(modelDir);

    const result = resolver.resolve({
      isPackaged: true,
      resourcesPath: resources,
      appPath: path.join(resources, "app.asar"),
      dirname: path.join(resources, "app.asar", "electron", "audio"),
    });

    assert.equal(result.ok, true, result.error);
    assert.equal(result.dir, modelDir);
    assert.deepEqual(result.missing, []);
    for (const file of Object.values(result.files)) {
      if (typeof file === "string" && file) {
        assert.equal(file.includes("app.asar" + path.sep), false, file);
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("packaged resolver rejects an incomplete model folder", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-kws-incomplete-"));
  try {
    const resources = path.join(temp, "resources");
    const modelDir = path.join(resources, "models", "kws", "incomplete-model");
    makeModel(modelDir);
    fs.rmSync(path.join(modelDir, "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx"));

    const result = resolver.resolve({
      isPackaged: true,
      resourcesPath: resources,
      appPath: path.join(resources, "app.asar"),
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, "model-incomplete");
    assert.ok(result.missing.some((entry) => entry.includes("joiner")));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("repair hint points to the external packaged resource layout", () => {
  const hint = resolver.repairHint({ ok: false, reason: "model-missing" });
  assert.match(hint, /resources\\models\\kws|resources\/models\/kws/);
  assert.match(hint, /npm run pack/);
});
