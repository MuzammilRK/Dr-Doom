"use strict";

// Run from an installed build with:
// ELECTRON_RUN_AS_NODE=1 "<path-to-electron.exe>" scripts/packaged-wake-check.cjs
// Optional argument: absolute resources directory (the folder containing app.asar).
const fs = require("fs");
const path = require("path");

function fail(message) {
  console.error("[packaged-wake-check] " + message);
  process.exitCode = 2;
}

function main() {
  const resourcesPath = path.resolve(
    process.argv[2] ||
    process.resourcesPath ||
    path.join(__dirname, "..", "release", "win-unpacked", "resources")
  );
  const asarPath = path.join(resourcesPath, "app.asar");
  const modelRoot = path.join(resourcesPath, "models", "kws");
  const whisperRoot = path.join(resourcesPath, "models", "whisper-small");

  if (!fs.existsSync(asarPath)) {
    fail("app.asar was not found at " + asarPath + ". Pass the installed resources directory as the first argument.");
    return;
  }
  if (!fs.existsSync(modelRoot)) {
    fail("External KWS model directory is missing: " + modelRoot + ". Run npm run prepare:kws before packaging.");
    return;
  }

  let models;
  try {
    // Electron's patched Node runtime can resolve modules inside app.asar.
    models = require(path.join(asarPath, "electron", "audio", "wakeword-models.cjs"));
  } catch (err) {
    fail("Could not load the packaged model resolver: " + (err instanceof Error ? err.message : String(err)));
    return;
  }

  const result = models.resolve({
    isPackaged: true,
    resourcesPath,
    appPath: asarPath,
    dirname: path.join(asarPath, "electron", "audio"),
    modelDir: modelRoot,
  });

  console.log("[packaged-wake-check] resources:", resourcesPath);
  console.log("[packaged-wake-check] model:", result.dir || "(not found)");
  console.log("[packaged-wake-check] required files:", JSON.stringify(result.missing || []));
  if (!result.ok) {
    fail(result.error || "Wake-word model validation failed.");
    return;
  }

  const whisperFiles = [
    ["small-encoder.int8.onnx", 112442483],
    ["small-decoder.int8.onnx", 262226114],
    ["small-tokens.txt", 816730],
  ];
  const missingWhisper = whisperFiles.filter(([name, size]) => {
    try {
      const stat = fs.statSync(path.join(whisperRoot, name));
      return !stat.isFile() || stat.size !== size;
    } catch {
      return true;
    }
  });
  if (missingWhisper.length) {
    fail("Whisper-small assets are missing or have incorrect sizes in " + whisperRoot + ": " + missingWhisper.map(([name]) => name).join(", "));
    return;
  }

  // Check the same speech module and status path used by the installed app.
  // The smoke-check process itself is launched from the build Electron runtime,
  // so override the model directory to the staged resources path explicitly.
  let speech;
  const previousSpeechModel = process.env.RADHA_STT_MODEL;
  try {
    speech = require(path.join(asarPath, "electron", "speech.cjs"));
    process.env.RADHA_STT_MODEL = whisperRoot;
    const speechStatus = speech.status();
    if (!speechStatus.ok) {
      fail(speechStatus.error || "Local Whisper speech recognition is not ready.");
      return;
    }
    console.log("[packaged-wake-check] PASS: Whisper-small model files and speech status are ready.");
  } catch (err) {
    fail("Could not verify packaged Whisper speech module: " + (err instanceof Error ? err.message : String(err)));
    return;
  } finally {
    if (previousSpeechModel === undefined) delete process.env.RADHA_STT_MODEL;
    else process.env.RADHA_STT_MODEL = previousSpeechModel;
  }

  let sherpa;
  try {
    sherpa = require(path.join(resourcesPath, "app.asar.unpacked", "node_modules", "sherpa-onnx-node"));
  } catch (err) {
    fail("Could not load unpacked sherpa-onnx-node: " + (err instanceof Error ? err.message : String(err)));
    return;
  }

  try {
    const f = result.files;
    const spotter = new sherpa.KeywordSpotter({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: f.encoder, decoder: f.decoder, joiner: f.joiner },
        tokens: f.tokens,
        numThreads: 1,
        provider: "cpu",
        debug: 0,
      },
      keywordsFile: f.keywords,
      keywordsScore: 1.6,
      keywordsThreshold: 0.201,
      maxActivePaths: 4,
      numTrailingBlanks: 0,
    });
    const stream = spotter.createStream();
    if (!spotter || !stream) throw new Error("KeywordSpotter or its stream was not created.");
    console.log("[packaged-wake-check] PASS: KeywordSpotter and stream created from packaged assets.");
    try { spotter.reset(stream); } catch { /* dispose API varies by package version */ }
  } catch (err) {
    fail("Native KeywordSpotter initialisation failed: " + (err instanceof Error ? err.stack || err.message : String(err)));
  }
}

main();
