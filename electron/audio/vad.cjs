/**
 * Local voice activity detection with Silero VAD through sherpa-onnx-node.
 *
 * The model lives in electron/models/vad/silero_vad.onnx. Audio is 16 kHz
 * mono PCM. Nothing leaves this PC. If the model is missing, callers get a
 * clear reason and the app keeps working with its other checks.
 */
const fs = require("fs");
const path = require("path");

const ENGINE = "sherpa-onnx-silero";
const MODEL_ID = "silero_vad.onnx";
const SAMPLE_RATE = 16000;

function assetRoot() {
  return __dirname.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
}

function modelPath() {
  const custom = process.env.DRDOOM_VAD_MODEL;
  if (custom && fs.existsSync(custom)) return custom;
  // Native sherpa-onnx cannot open files inside app.asar, so a packaged app
  // reads the real files from app.asar.unpacked.
  const unpacked = path.join(assetRoot(), "..", "models", "vad");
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
      error: `Voice activity model is missing. Restore electron/models/vad/${MODEL_ID}.`,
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
  return { ok: true, engine: ENGINE, model: MODEL_ID, local: true };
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

function decodeBase64Pcm16(audio) {
  const buf = Buffer.from(String(audio || ""), "base64");
  const count = Math.floor(buf.length / 2);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = buf.readInt16LE(i * 2) / 32768;
  }
  return samples;
}

/**
 * Run Silero VAD over one recording.
 * Returns speech time so callers can reject silence, clicks and noise.
 */
function analyze(samples, sampleRate = SAMPLE_RATE) {
  const started = Date.now();
  if (!samples || !samples.length) {
    return { ok: false, error: "There is no audio to check.", ms: 0 };
  }
  const base = status();
  if (!base.ok) return { ok: false, reason: base.reason, error: base.error, ms: 0 };
  let data = samples;
  const rate = Number(sampleRate) || SAMPLE_RATE;
  if (Math.abs(rate - SAMPLE_RATE) > 1) data = resample(data, rate, SAMPLE_RATE);
  try {
    const sherpa = require("sherpa-onnx-node");
    const vad = new sherpa.Vad(
      {
        sileroVad: {
          model: modelPath(),
          threshold: 0.5,
          minSilenceDuration: 0.25,
          minSpeechDuration: 0.1,
          windowSize: 512,
          maxSpeechDuration: 20,
        },
        sampleRate: SAMPLE_RATE,
        numThreads: 1,
        provider: "cpu",
        debug: 0,
      },
      30,
    );
    for (let i = 0; i + 512 <= data.length; i += 512) {
      vad.acceptWaveform(data.subarray(i, i + 512));
    }
    if (data.length % 512) {
      vad.acceptWaveform(data.subarray(data.length - (data.length % 512)));
    }
    vad.flush();
    let speechSamples = 0;
    let segments = 0;
    while (!vad.isEmpty()) {
      const seg = vad.front();
      segments += 1;
      speechSamples += seg?.samples?.length || 0;
      vad.pop();
    }
    const totalMs = Math.round((data.length / SAMPLE_RATE) * 1000);
    const speechMs = Math.round((speechSamples / SAMPLE_RATE) * 1000);
    return {
      ok: true,
      engine: ENGINE,
      model: MODEL_ID,
      local: true,
      totalMs,
      speechMs,
      speechRatio: totalMs > 0 ? Math.round((speechMs / totalMs) * 1000) / 1000 : 0,
      segments,
      speechDetected: speechMs >= 120,
      ms: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      engine: ENGINE,
      error: `Voice activity check failed: ${err instanceof Error ? err.message : String(err)}`,
      ms: Date.now() - started,
    };
  }
}

function analyzeBase64(audio, sampleRate = SAMPLE_RATE) {
  const samples = decodeBase64Pcm16(audio);
  if (samples.length < 160) return { ok: false, error: "The recording was too short.", ms: 0 };
  return analyze(samples, sampleRate);
}

module.exports = { status, analyze, analyzeBase64, decodeBase64Pcm16, resample, ENGINE, MODEL_ID, SAMPLE_RATE };
