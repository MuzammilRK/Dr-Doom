/**
 * Local speaker verification with a speaker-embedding model through
 * sherpa-onnx-node (WeSpeaker CAM++ trained on VoxCeleb, 16 kHz).
 *
 * The profile holds one averaged, normalised voice vector made from several
 * clean samples. The vector is stored by the caller in a protected local file.
 * A voice match is a quality signal only. It never approves a sensitive action.
 */
const fs = require("fs");
const path = require("path");

const ENGINE = "sherpa-onnx-speaker";
const MODEL_ID = "wespeaker_en_voxceleb_CAM++_LM.onnx";
const SAMPLE_RATE = 16000;
const MIN_SAMPLE_MS = 1000;
const ENROLL_SAMPLES = 2;

function assetRoot() {
  return __dirname.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
}

function modelPath() {
  const custom = process.env.DRDOOM_SPEAKER_MODEL;
  if (custom && fs.existsSync(custom)) return custom;
  // Native sherpa-onnx cannot open files inside app.asar, so a packaged app
  // reads the real files from app.asar.unpacked.
  const unpacked = path.join(assetRoot(), "..", "models", "speaker");
  const roots = [unpacked];
  for (const root of roots) {
    const file = path.join(root, MODEL_ID);
    if (fs.existsSync(file)) return file;
  }
  return "";
}

let extractor = null;

function ensureExtractor() {
  if (extractor) return extractor;
  const file = modelPath();
  if (!file) throw new Error("The speaker model is missing.");
  const sherpa = require("sherpa-onnx-node");
  extractor = new sherpa.SpeakerEmbeddingExtractor({
    model: file,
    numThreads: Math.max(1, Math.min(2, (require("os").cpus().length || 2) - 1)),
    provider: "cpu",
    debug: 0,
  });
  return extractor;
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

function normalize(vector) {
  let sum = 0;
  for (let i = 0; i < vector.length; i++) sum += vector[i] * vector[i];
  const norm = Math.sqrt(sum) || 1;
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = vector[i] / norm;
  return out;
}

function cosine(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const den = Math.sqrt(na) * Math.sqrt(nb);
  return den > 0 ? dot / den : 0;
}

function averageEmbeddings(list) {
  if (!list.length) return new Float32Array(0);
  const dim = list[0].length;
  const out = new Float32Array(dim);
  for (const vec of list) {
    for (let i = 0; i < dim; i++) out[i] += vec[i];
  }
  const n = list.length;
  for (let i = 0; i < dim; i++) out[i] /= n;
  return normalize(out);
}

/**
 * Map the 0.2 … 0.95 sensitivity slider to calibrated cosine thresholds.
 * Higher sensitivity accepts a slightly wider voice match.
 */
function thresholds(sensitivity = 0.5) {
  const s = Math.max(0.2, Math.min(0.95, Number.isFinite(Number(sensitivity)) ? Number(sensitivity) : 0.5));
  const match = Math.round((0.64 - 0.28 * s) * 1000) / 1000;
  const uncertain = Math.round(Math.max(0.2, match - 0.14) * 1000) / 1000;
  return { match, uncertain, sensitivity: s };
}

function decide(score, sensitivity = 0.5) {
  const t = thresholds(sensitivity);
  if (!Number.isFinite(score)) return "uncertain";
  if (score >= t.match) return "match";
  if (score >= t.uncertain) return "uncertain";
  return "none";
}

function embedSamples(samples, sampleRate = SAMPLE_RATE) {
  let data = samples;
  const rate = Number(sampleRate) || SAMPLE_RATE;
  if (Math.abs(rate - SAMPLE_RATE) > 1) data = resample(data, rate, SAMPLE_RATE);
  if (data.length < (SAMPLE_RATE * MIN_SAMPLE_MS) / 1000) return null;
  const ex = ensureExtractor();
  const stream = ex.createStream();
  stream.acceptWaveform({ samples: data, sampleRate: SAMPLE_RATE });
  if (!ex.isReady(stream)) return null;
  const raw = ex.compute(stream);
  if (!raw || !raw.length) return null;
  return normalize(raw);
}

function status(vault) {
  const base = {
    engine: ENGINE,
    model: MODEL_ID,
    local: true,
    enrolled: false,
    samples: 0,
    updatedAt: null,
    encrypted: false,
  };
  const file = modelPath();
  if (!file) {
    return { ...base, ok: false, reason: "not-installed", error: `Speaker model is missing. Restore electron/models/speaker/${MODEL_ID}.` };
  }
  try {
    require.resolve("sherpa-onnx-node");
  } catch {
    return { ...base, ok: false, reason: "not-installed", error: "Sherpa-onnx is missing. Run npm install." };
  }
  let profile = null;
  try {
    profile = vault && typeof vault.load === "function" ? vault.load() : null;
  } catch {
    profile = null;
  }
  let info = {};
  try {
    info = vault && typeof vault.info === "function" ? vault.info() : {};
  } catch {
    info = {};
  }
  const valid = profile && Array.isArray(profile.embedding) && profile.embedding.length > 0;
  return {
    ...base,
    ok: true,
    loaded: !!extractor,
    enrolled: !!valid,
    samples: valid ? Number(profile.samples || 0) : 0,
    updatedAt: valid ? profile.createdAt || null : null,
    encrypted: !!info.encrypted,
    profileFile: info.file || "",
  };
}

/** Build a voice profile from several short recordings (base64 PCM16, 16 kHz). */
function enroll(samplesBase64, sampleRate = SAMPLE_RATE) {
  const started = Date.now();
  const base = status(null);
  if (!base.ok) return { ok: false, reason: base.reason, error: base.error };
  const list = Array.isArray(samplesBase64) ? samplesBase64.filter((s) => typeof s === "string" && s.length > 0) : [];
  if (list.length < ENROLL_SAMPLES) {
    return { ok: false, error: `Record at least ${ENROLL_SAMPLES} short voice samples.` };
  }
  const vectors = [];
  const durations = [];
  try {
    for (const audio of list) {
      const samples = decodeBase64Pcm16(audio);
      const durationMs = Math.round((samples.length / (Number(sampleRate) || SAMPLE_RATE)) * 1000);
      if (durationMs < MIN_SAMPLE_MS) {
        return { ok: false, error: "One sample was too short. Speak for at least 2 seconds per sample." };
      }
      const vec = embedSamples(samples, sampleRate);
      if (!vec) {
        return { ok: false, error: "I could not read the voice in one sample. Record it again in a quiet room." };
      }
      vectors.push(vec);
      durations.push(durationMs);
    }
  } catch (err) {
    return { ok: false, error: `Voice profile failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  // Check that the samples sound like the same person.
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < vectors.length; i++) {
    for (let j = i + 1; j < vectors.length; j++) {
      sum += cosine(vectors[i], vectors[j]);
      pairs += 1;
    }
  }
  const consistency = pairs ? Math.round((sum / pairs) * 1000) / 1000 : 0;
  if (consistency < 0.35) {
    return {
      ok: false,
      error: `The samples are not consistent enough (match ${consistency.toFixed(2)}). Record them again with the same microphone and room.`,
      consistency,
    };
  }
  const embedding = averageEmbeddings(vectors);
  return {
    ok: true,
    engine: ENGINE,
    model: MODEL_ID,
    dim: embedding.length,
    embedding: Array.from(embedding).map((v) => Math.round(v * 1e6) / 1e6),
    consistency,
    samples: vectors.length,
    durations,
    ms: Date.now() - started,
  };
}

/**
 * Compare one recording with an enrolled profile.
 * decision: "match" | "uncertain" | "none" | "skipped".
 */
function verify(profile, audioBase64, sampleRate = SAMPLE_RATE, sensitivity = 0.5) {
  const started = Date.now();
  const t = thresholds(sensitivity);
  if (!profile || !Array.isArray(profile.embedding) || !profile.embedding.length) {
    return { ok: true, enrolled: false, decision: "skipped", score: null, threshold: t.match, ms: 0 };
  }
  const base = status(null);
  if (!base.ok) {
    return { ok: false, enrolled: false, decision: "skipped", error: base.error, ms: 0 };
  }
  try {
    const samples = decodeBase64Pcm16(audioBase64);
    const rate = Number(sampleRate) || SAMPLE_RATE;
    const durationMs = Math.round((samples.length / rate) * 1000);
    if (durationMs < 800) {
      return {
        ok: true,
        enrolled: true,
        decision: "uncertain",
        score: null,
        threshold: t.match,
        reason: "too-short",
        message: "The speech was too short to check your voice.",
        ms: Date.now() - started,
      };
    }
    const vec = embedSamples(samples, rate);
    if (!vec) {
      return {
        ok: true,
        enrolled: true,
        decision: "uncertain",
        score: null,
        threshold: t.match,
        reason: "unreadable",
        message: "I could not read the voice in that speech.",
        ms: Date.now() - started,
      };
    }
    const score = Math.round(cosine(new Float32Array(profile.embedding), vec) * 1000) / 1000;
    return {
      ok: true,
      enrolled: true,
      decision: decide(score, sensitivity),
      score,
      threshold: t.match,
      uncertainThreshold: t.uncertain,
      model: MODEL_ID,
      ms: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      enrolled: false,
      decision: "skipped",
      error: `Voice check failed: ${err instanceof Error ? err.message : String(err)}`,
      ms: Date.now() - started,
    };
  }
}

module.exports = {
  status,
  enroll,
  verify,
  embedSamples,
  normalize,
  cosine,
  averageEmbeddings,
  thresholds,
  decide,
  decodeBase64Pcm16,
  ENGINE,
  MODEL_ID,
  SAMPLE_RATE,
  MIN_SAMPLE_MS,
  ENROLL_SAMPLES,
};
