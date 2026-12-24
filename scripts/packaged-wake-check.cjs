// Packaged wake-word check: uses the real installed-app files.
// Run with ELECTRON_RUN_AS_NODE=1 <electron.exe> this-file
const path = require("path");
const root = "C:/Users/ASUS F17/Downloads/RADHA-GPT/release/win-unpacked/resources";
const asar = path.join(root, "app.asar");
const models = require(path.join(asar, "electron", "audio", "wakeword-models.cjs"));
const res = models.resolve({
  isPackaged: true,
  resourcesPath: root,
  appPath: asar,
  dirname: path.join(asar, "electron"),
});
console.log("RESOLVE", JSON.stringify({ ok: res.ok, mode: res.mode, dir: res.dir, missing: res.missing, error: res.error }, null, 1));

if (!res.ok) process.exit(2);
const f = res.files;
const sherpa = require(path.join(root, "app.asar.unpacked", "node_modules", "sherpa-onnx-node"));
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
console.log("SPOTTER created:", !!spotter.handle, "stream:", !!stream.handle);

// Detection itself needs a normal Node process: readWave uses an external
// buffer that Electron's run-as-node mode rejects. The same files were used
// to decode a spoken "Victor" through electron/wake.cjs.
console.log("CHECK done. Detection needs a microphone or normal Node.");
