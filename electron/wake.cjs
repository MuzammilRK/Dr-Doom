/**
 * Local wake-word detection with sherpa-onnx keyword spotting.
 *
 * Audio is streamed from the window as 16 kHz mono PCM. The small Zipformer
 * keyword model runs on this PC and needs no network and no paid credits.
 * The keyword file holds sentence-piece tokens for "VICTOR" and "HEY VICTOR".
 *
 * Sensitivity (0.2 strict … 0.95 loose) sets the keyword boost score and the
 * decoding threshold. A short debounce after one hit stops a single spoken
 * "Victor" from firing twice. Detection stays local; no cloud transcription
 * is used for the wake word.
 */
const path = require("path");
const models = require("./audio/wakeword-models.cjs");

const WAKE_WORD = "VICTOR";
const ENGINE = "sherpa-onnx-kws";
const DEBOUNCE_MS = 850;

let spotter = null;
let stream = null;
let loadError = "";
let sensitivity = 0.6;
let engineConfigKey = "";
let lastHitAt = 0;
let lastHitKeyword = "";

/** The resolved model: real unpacked paths, checked for size and access. */
function resolved() {
  return models.resolve({ dirname: __dirname });
}

function modelFiles() {
  const found = resolved();
  return found.ok ? found.files : null;
}

/** Plain list of what is not usable, from the real resolver result. */
function missingParts() {
  const found = resolved();
  const missing = found.ok ? [] : found.missing.slice();
  try {
    require.resolve("sherpa-onnx-node");
  } catch {
    missing.push("sherpa-onnx-node");
  }
  return missing;
}

/** Full model diagnostic for the reliability panel. */
function diagnostics() {
  const found = resolved();
  return {
    ok: found.ok,
    mode: found.mode,
    dir: found.dir,
    missing: missingParts(),
    tried: found.tried,
    error: found.error,
    repair: models.repairHint(found),
  };
}

/** Clamp the user sensitivity into the safe range. */
function clampSensitivity(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0.6;
  return n < 0.2 ? 0.2 : n > 0.95 ? 0.95 : n;
}

/**
 * Map sensitivity to sherpa-onnx keyword spotting values.
 * Higher sensitivity = stronger keyword boost and a lower threshold, so one
 * clear "Victor" is accepted. Strict settings ask for a cleaner match.
 */
function configForSensitivity(value) {
  const s = clampSensitivity(value);
  const t = (s - 0.2) / 0.75; // 0 strict … 1 loose
  const keywordsScore = Math.round((1.15 + 0.85 * t) * 100) / 100;
  const keywordsThreshold = Math.round((0.34 - 0.26 * t) * 1000) / 1000;
  return { sensitivity: s, keywordsScore, keywordsThreshold };
}

function status() {
  const missing = missingParts();
  const files = modelFiles();
  const found = resolved();
  const cfg = configForSensitivity(sensitivity);
  if (missing.length) {
    return {
      ok: false,
      engine: ENGINE,
      local: true,
      wakeWord: WAKE_WORD,
      reason: "not-installed",
      model: files ? path.basename(files.dir) : "",
      sensitivity: cfg.sensitivity,
      mode: found.mode,
      dir: found.dir,
      tried: found.tried,
      repair: models.repairHint(found),
      error: `Local wake word is not ready: ${missing.join(", ")} is missing. ${models.repairHint(found)}`.trim(),
    };
  }
  return {
    ok: true,
    engine: ENGINE,
    local: true,
    wakeWord: WAKE_WORD,
    model: path.basename(files.dir),
    mode: found.mode,
    dir: files.dir,
    loaded: !!spotter,
    sensitivity: cfg.sensitivity,
    keywordsScore: cfg.keywordsScore,
    keywordsThreshold: cfg.keywordsThreshold,
  };
}

function stopEngine() {
  try {
    if (spotter && stream) spotter.reset(stream);
  } catch {
    /* the stream may already be gone */
  }
  stream = null;
  spotter = null;
  engineConfigKey = "";
}

function buildEngine() {
  const found = resolved();
  if (!found.ok) throw new Error(found.error || "The wake-word model is not usable.");
  const files = found.files;
  const cfg = configForSensitivity(sensitivity);
  const key = `${cfg.keywordsScore}:${cfg.keywordsThreshold}:${files.dir}`;
  if (spotter && stream && engineConfigKey === key) return spotter;
  stopEngine();
  const sherpa = require("sherpa-onnx-node");
  spotter = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
      tokens: files.tokens,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    keywordsFile: files.keywords,
    keywordsScore: cfg.keywordsScore,
    keywordsThreshold: cfg.keywordsThreshold,
    maxActivePaths: 4,
    numTrailingBlanks: 0,
  });
  stream = spotter.createStream();
  engineConfigKey = key;
  return spotter;
}

function ensureEngine() {
  return buildEngine();
}

/** Start detection. Accepts { sensitivity } so the pref takes effect at once. */
function begin(options = {}) {
  if (typeof options === "number") options = { sensitivity: options };
  if (options && typeof options === "object" && options.sensitivity !== undefined) {
    sensitivity = clampSensitivity(options.sensitivity);
  }
  const base = status();
  if (!base.ok) return base;
  try {
    buildEngine();
    if (spotter && stream) spotter.reset(stream);
    lastHitAt = 0;
    lastHitKeyword = "";
    loadError = "";
    return { ...status(), loaded: true };
  } catch (err) {
    loadError = err instanceof Error ? err.message : String(err);
    stopEngine();
    const found = resolved();
    return {
      ...status(),
      ok: false,
      reason: "load-failed",
      dir: found.dir,
      mode: found.mode,
      repair: models.repairHint(found) || `Check the model files in ${found.dir || "the model folder"} and the sherpa-onnx-node install.`,
      error: `Wake-word engine failed to start: ${loadError}`,
    };
  }
}

function end() {
  stopEngine();
  return { ok: true };
}

function reset() {
  try {
    if (spotter && stream) spotter.reset(stream);
  } catch {
    /* ignore a stale stream */
  }
}

function configure(options = {}) {
  if (options && options.sensitivity !== undefined) sensitivity = clampSensitivity(options.sensitivity);
  return status();
}

/**
 * Feed mono 16 kHz samples. Returns the detected keyword, or an empty string.
 * One utterance fires once: a hit starts a short debounce window.
 */
function feedSamples(samples, now = Date.now()) {
  if (!spotter || !stream) return "";
  if (!samples || !samples.length) return "";
  if (lastHitAt && now - lastHitAt < DEBOUNCE_MS) return "";
  try {
    stream.acceptWaveform({ sampleRate: 16000, samples });
    let guard = 0;
    while (spotter.isReady(stream) && guard < 64) {
      guard += 1;
      spotter.decode(stream);
      const result = spotter.getResult(stream);
      const keyword = String(result?.keyword || "").trim();
      if (keyword) {
        if (lastHitAt && now - lastHitAt < DEBOUNCE_MS) return "";
        lastHitAt = now;
        lastHitKeyword = keyword;
        try {
          spotter.reset(stream);
        } catch {
          /* rebuilt on the next start */
        }
        return keyword;
      }
    }
  } catch {
    /* one bad chunk must not break detection */
  }
  return "";
}

/** Feed base64 of little-endian signed 16-bit mono PCM at 16 kHz. */
function feedBase64(audio, now = Date.now()) {
  if (!spotter || !stream) return "";
  const buf = Buffer.from(String(audio || ""), "base64");
  const count = Math.floor(buf.length / 2);
  if (count < 80) return "";
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = buf.readInt16LE(i * 2) / 32768;
  }
  return feedSamples(samples, now);
}

module.exports = {
  status,
  begin,
  end,
  reset,
  configure,
  feedSamples,
  feedBase64,
  modelFiles,
  diagnostics,
  configForSensitivity,
  ENGINE,
  WAKE_WORD,
  DEBOUNCE_MS,
};
