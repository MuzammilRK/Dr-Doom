"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { gzipSync } = require("node:zlib");
const { randomBytes } = require("node:crypto");
const { checkKwsModelDir, checkOcrFile } = require("../scripts/prepare-assets.cjs");

test("wake-word asset validation rejects incomplete folders", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-kws-test-"));
  try {
    assert.deepEqual(checkKwsModelDir(dir).missing.sort(), ["decoder", "encoder", "joiner", "keywords", "tokens"]);
    for (const key of ["encoder", "decoder", "joiner"]) {
      fs.writeFileSync(path.join(dir, `${key}-test.int8.onnx`), Buffer.alloc(4096));
    }
    fs.writeFileSync(path.join(dir, "tokens.txt"), Buffer.alloc(128));
    fs.writeFileSync(path.join(dir, "keywords-victor.txt"), "VICTOR\nHEY VICTOR\n");
    assert.equal(checkKwsModelDir(dir).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("OCR data validation checks gzip integrity, not only file presence", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-ocr-test-"));
  const file = path.join(dir, "eng.traineddata.gz");
  try {
    assert.equal(checkOcrFile(file), false);
    fs.writeFileSync(file, gzipSync(randomBytes(1_100_000)));
    assert.equal(checkOcrFile(file), true);
    fs.writeFileSync(file, Buffer.from([0x1f, 0x8b, 0x00, 0x01]));
    assert.equal(checkOcrFile(file), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
