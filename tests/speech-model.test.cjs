"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const speech = require("../electron/speech.cjs");

test("Whisper model resolver prefers external Electron resources", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-whisper-resources-"));
  try {
    const resources = path.join(root, "resources");
    const expected = path.join(resources, "models", "whisper-small");
    fs.mkdirSync(expected, { recursive: true });

    const resolved = speech.resolveModelDir({
      resourcesPath: resources,
      dirname: path.join(resources, "app.asar", "electron"),
      customPath: "",
    });
    assert.equal(resolved, expected);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Whisper model resolver preserves the legacy app.asar.unpacked location", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-whisper-legacy-"));
  try {
    const resources = path.join(root, "resources");
    const dirname = path.join(resources, "app.asar", "electron");
    const expected = path.join(resources, "app.asar.unpacked", "electron", "models", "whisper-small");
    fs.mkdirSync(expected, { recursive: true });

    const resolved = speech.resolveModelDir({
      resourcesPath: path.join(root, "empty-resources"),
      dirname,
      customPath: "",
    });
    assert.equal(resolved, expected);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Whisper model resolver honors an explicit local model override", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-whisper-custom-"));
  try {
    const custom = path.join(root, "custom-model");
    fs.mkdirSync(custom, { recursive: true });
    assert.equal(speech.resolveModelDir({ customPath: custom }), custom);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Whisper model metadata identifies exactly the three required int8 assets", () => {
  const result = speech.modelPath("en");
  assert.equal(path.basename(result.encoder), "small-encoder.int8.onnx");
  assert.equal(path.basename(result.decoder), "small-decoder.int8.onnx");
  assert.equal(path.basename(result.tokens), "small-tokens.txt");
  assert.equal(result.language, "en");
});
