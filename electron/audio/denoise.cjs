/**
 * Local speech denoising with the GTCRN model through sherpa-onnx-node.
 *
 * It cleans recorder audio before speech recognition. The model lives in
 * electron/models/denoise/gtcrn_simple.onnx and runs at 16 kHz on this PC.
 * No recorded audio is sent anywhere.
 */
const fs = require("fs");
const path = require("path");

const ENGINE = "sherpa-onnx-gtcrn";
const MODEL_ID = "gtcrn_simple.onnx";
const SAMPLE_RATE = 16000;

function assetRoot() {
  return __dirname.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
}

function modelPath() {
  const custom = process.env.DRDOOM_DENOISE_MODEL;
  if (custom && fs.existsSync(custom)) return custom;
  // Native sherpa-onnx cannot open files inside app.asar, so a packaged app
  // reads the real files from app.asar.unpacked.
  const unpacked = path.join(assetRoot(), "..", "models", "denoise");
  const roots = [unpacked];
  for (const root of roots) {
    const file = path.join(root, MODEL_ID);
    if (fs.existsSync(file)) return file;
  }
  return "";
}

function status() {
  const file = modelPath();
  if (!file) {
    return {
      ok: false,
      engine: ENGINE,
      model: MODEL_ID,
      local: true,
      reason: "not-installed",
      error: `Noise suppression model is missing. Restore electron/models/denoise/${MODEL_ID}.`,
    };
  }
  try {
    require.resolve("sherpa-onnx-node");
  } catch {
    return {
      ok: false,
      engine: ENGINE,
      model: MODEL_ID,
      local: true,
      reason: "not-installed",
      error: "Sherpa-onnx is missing. Run npm install.",
    };
  }
  return { ok: true, engine: ENGINE, model: MODEL_ID, local: true, loaded: !!denoiser };
}

function resample(samples, fromRate, toRate) {
  if (Math.abs(fromRate - toRate) < 1) return samples;
  const outLen = Math.max(1, Math.floor((samples.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(samples.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

let denoiser = null;

function ensureDenoiser() {
  if (denoiser) return denoiser;
  const file = modelPath();
  if (!file) throw new Error("The noise suppression model is missing.");
  const sherpa = require("sherpa-onnx-node");
  denoiser = new sherpa.OfflineSpeechDenoiser({
    model: {
      gtcrn: { model: file },
      numThreads: Math.max(1, Math.min(2, (require("os").cpus().length || 2) - 1)),
      provider: "cpu",
      debug: 0,
    },
  });
  return denoiser;
}

/**
 * Clean one 16 kHz recording. Returns the cleaned samples at 16 kHz.
 * On any error the caller keeps the original samples.
 */
function enhance(samples, sampleRate = SAMPLE_RATE) {
  const started = Date.now();
  if (!samples || !samples.length) return { ok: false, error: "There is no audio to clean.", ms: 0 };
  if (samples.length < 1600) return { ok: false, error: "The recording is too short to clean.", ms: 0 };
  const base = status();
  if (!base.ok) return { ok: false, reason: base.reason, error: base.error, ms: 0 };
  try {
    const rate = Number(sampleRate) || SAMPLE_RATE;
    const input = Math.abs(rate - SAMPLE_RATE) > 1 ? resample(samples, rate, SAMPLE_RATE) : samples;
    const engine = ensureDenoiser();
    const out = engine.run({ samples: input, sampleRate: SAMPLE_RATE });
    if (!out || !out.samples || !out.samples.length) {
      return { ok: false, error: "The noise suppression model returned no audio.", ms: Date.now() - started };
    }
    return {
      ok: true,
      engine: ENGINE,
      model: MODEL_ID,
      local: true,
      samples: out.samples instanceof Float32Array ? out.samples : new Float32Array(out.samples),
      sampleRate: SAMPLE_RATE,
      ms: Date.now() - started,
    };
  } catch (err) {
    denoiser = null;
    return {
      ok: false,
      engine: ENGINE,
      error: `Noise suppression failed: ${err instanceof Error ? err.message : String(err)}`,
      ms: Date.now() - started,
    };
  }
}

module.exports = { status, enhance, ENGINE, MODEL_ID, SAMPLE_RATE };
