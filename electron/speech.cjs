/**
 * Local speech-to-text with sherpa-onnx (Whisper small, int8).
 *
 * Everything runs on this PC. No cloud service, no API key, no credits.
 * The model files live in electron/models/whisper-small and are loaded once,
 * on first use. If the model or the native module is missing, the calls
 * return a clear setup message and nothing is sent anywhere.
 */
const fs = require("fs");
const path = require("path");
const audioVad = require("./audio/vad.cjs");
const denoise = require("./audio/denoise.cjs");

const MODEL_ID = "whisper-small";
const ENGINE = "sherpa-onnx";
// ISO codes for Whisper. "eng", "hin" ... from the old setting map too.
const LANGUAGE_MAP = {
  eng: "en", english: "en", en: "en",
  hin: "hi", hindi: "hi", hi: "hi",
  tel: "te", telugu: "te", te: "te",
  tam: "ta", tamil: "ta", ta: "ta",
  mar: "mr", marathi: "mr", mr: "mr",
  ben: "bn", bengali: "bn", bn: "bn",
  guj: "gu", gujarati: "gu", gu: "gu",
  kan: "kn", kannada: "kn", kn: "kn",
  mal: "ml", malayalam: "ml", ml: "ml",
  pan: "pa", punjabi: "pa", pa: "pa",
  urd: "ur", urdu: "ur", ur: "ur",
  spa: "es", spanish: "es", es: "es",
  fra: "fr", french: "fr", fr: "fr",
  deu: "de", german: "de", de: "de",
  ara: "ar", arabic: "ar", ar: "ar",
  rus: "ru", russian: "ru", ru: "ru",
  por: "pt", portuguese: "pt", pt: "pt",
  jpn: "ja", japanese: "ja", ja: "ja",
  kor: "ko", korean: "ko", ko: "ko",
  zho: "zh", chinese: "zh", zh: "zh",
};

// Languages the model supports well enough for daily use. Whisper understands
// many more; these are the ones the UI offers.
const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "hi", label: "Hindi" },
  { code: "te", label: "Telugu" },
  { code: "ta", label: "Tamil" },
  { code: "mr", label: "Marathi" },
  { code: "bn", label: "Bengali" },
  { code: "gu", label: "Gujarati" },
  { code: "kn", label: "Kannada" },
  { code: "ml", label: "Malayalam" },
  { code: "pa", label: "Punjabi" },
  { code: "ur", label: "Urdu" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
];

function resolveModelDir(options = {}) {
  const custom = options.customPath || process.env.RADHA_STT_MODEL;
  if (custom) return path.resolve(custom);

  // Electron extraResources are outside app.asar and are the canonical
  // installed location for the Whisper model.
  const resourcesPath = options.resourcesPath || process.resourcesPath || "";
  if (resourcesPath) {
    const external = path.join(resourcesPath, "models", MODEL_ID);
    if (fs.existsSync(external)) return external;
  }

  // Backward compatibility for development builds and older installers
  // that unpacked electron/models alongside app.asar.
  const dirname = options.dirname || __dirname;
  const unpacked = dirname.replace(/app\\.asar([\\\\/])/, "app.asar.unpacked$1");
  if (unpacked !== dirname) {
    const legacy = path.join(unpacked, "models", MODEL_ID);
    if (fs.existsSync(legacy)) return legacy;
  }
  return path.join(dirname, "models", MODEL_ID);
}

function modelDir() {
  return resolveModelDir();
}

function languageToIso(language) {
  const key = String(language || "").trim().toLowerCase();
  if (!key) return "en";
  if (LANGUAGE_MAP[key]) return LANGUAGE_MAP[key];
  if (/^[a-z]{2}$/.test(key)) return key;
  if (/^[a-z]{3}$/.test(key)) return key.slice(0, 2);
  return "en";
}

function modelPath(lang) {
  const dir = modelDir();
  return {
    encoder: path.join(dir, "small-encoder.int8.onnx"),
    decoder: path.join(dir, "small-decoder.int8.onnx"),
    tokens: path.join(dir, "small-tokens.txt"),
    language: lang,
  };
}

function missingFiles() {
  const p = modelPath("en");
  const missing = [p.encoder, p.decoder, p.tokens].filter((f) => !fs.existsSync(f));
  if (missing.length) return missing;
  try {
    require.resolve("sherpa-onnx-node");
  } catch {
    return ["sherpa-onnx-node"];
  }
  return [];
}

let recognizer = null;
let loadedLang = "";
let loadError = "";
const stats = { loads: 0, calls: 0, lastMs: 0 };

function configFor(lang) {
  const p = modelPath(lang);
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: p.encoder,
        decoder: p.decoder,
        language: lang,
        // "transcribe" keeps the spoken language. It never translates.
        task: "transcribe",
        tailPaddings: -1,
      },
      tokens: p.tokens,
      numThreads: Math.max(2, Math.min(4, (require("os").cpus().length || 2) - 1)),
      provider: "cpu",
      debug: 0,
    },
  };
}

function ensureRecognizer(lang) {
  if (recognizer && loadedLang === lang) return recognizer;
  const sherpa = require("sherpa-onnx-node");
  if (!recognizer) {
    recognizer = new sherpa.OfflineRecognizer(configFor(lang));
    loadedLang = lang;
    stats.loads += 1;
    return recognizer;
  }
  try {
    recognizer.setConfig(configFor(lang));
    loadedLang = lang;
    return recognizer;
  } catch {
    // Some builds cannot change the language in place. Build a fresh one.
    recognizer = new sherpa.OfflineRecognizer(configFor(lang));
    loadedLang = lang;
    stats.loads += 1;
    return recognizer;
  }
}

function status() {
  const missing = missingFiles();
  if (missing.length) {
    const what = missing.includes("sherpa-onnx-node")
      ? "the sherpa-onnx engine"
      : `the local speech model (${missing.length} file${missing.length > 1 ? "s" : ""})`;
    return {
      ok: false,
      engine: ENGINE,
      model: MODEL_ID,
      local: true,
      languages: LANGUAGES,
      reason: "not-installed",
      missingFiles: missing.map((file) => path.basename(file)),
      error: missing.includes("sherpa-onnx-node")
        ? "Local speech recognition is not ready: the sherpa-onnx native engine is missing. Repair the Dr Doom installation or run npm install in the development checkout."
        : "Local speech recognition is not ready: Whisper-small model files are missing (" + missing.map((file) => path.basename(file)).join(", ") + "). Reinstall the latest Dr Doom build, or run npm run prepare:whisper before npm run pack in a development checkout.",
    };
  }
  return {
    ok: true,
    engine: ENGINE,
    model: MODEL_ID,
    local: true,
    languages: LANGUAGES,
    loaded: !!recognizer,
    lastMs: stats.lastMs,
  };
}

async function decodeSamples(samples, sampleRate, lang) {
  const rec = ensureRecognizer(lang);
  const stream = rec.createStream();
  stream.acceptWaveform({ samples, sampleRate });
  const started = Date.now();
  let result = null;
  if (typeof rec.decodeAsync === "function") {
    // Runs the decoder off the main thread, so the window stays responsive.
    try {
      result = await rec.decodeAsync(stream);
    } catch {
      result = null;
    }
  }
  if (!result || typeof result.text !== "string") {
    rec.decode(stream);
    result = rec.getResult(stream);
  }
  stats.calls += 1;
  stats.lastMs = Date.now() - started;
  return String(result?.text || "").trim();
}

/**
 * Transcribe mono audio that was recorded on this PC.
 * payload.audio: base64 of little-endian signed 16-bit PCM samples.
 */
async function transcribe(payload = {}) {
  const { audio, sampleRate = 16000, language = "en" } = payload;
  if (!audio) return { ok: false, local: true, error: "No audio was recorded." };
  const missing = missingFiles();
  if (missing.length) {
    loadError = status().error;
    return { ok: false, local: true, reason: "not-installed", error: loadError };
  }
  let samples;
  try {
    const buf = Buffer.from(String(audio), "base64");
    const count = Math.floor(buf.length / 2);
    if (count < 1600) return { ok: false, local: true, error: "The recording was too short." };
    samples = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const v = buf.readInt16LE(i * 2) / 32768;
      samples[i] = Math.max(-1, Math.min(1, v));
    }
  } catch {
    return { ok: false, local: true, error: "The audio could not be read." };
  }
  const lang = languageToIso(language);
  const rate = Number(sampleRate) || 16000;
  // Speech check first: silence, clicks and noise must not reach Whisper,
  // because Whisper can invent words on music or static.
  let vadInfo = null;
  try {
    vadInfo = audioVad.analyze(samples, rate);
  } catch {
    vadInfo = null;
  }
  if (vadInfo && vadInfo.ok && !vadInfo.speechDetected) {
    return {
      ok: true,
      local: true,
      engine: ENGINE,
      model: MODEL_ID,
      language: lang,
      text: "",
      reason: "no-speech",
      vad: { speechMs: vadInfo.speechMs, speechRatio: vadInfo.speechRatio, segments: vadInfo.segments, ms: vadInfo.ms },
      denoised: false,
      ms: 0,
    };
  }
  // Clean background noise on this PC before recognition. If the denoiser
  // is missing or fails, the original audio is used and the text still works.
  let denoised = false;
  let denoiseMs = 0;
  if (payload.denoise !== false) {
    try {
      const cleaned = denoise.enhance(samples, rate);
      denoiseMs = cleaned.ms || 0;
      if (cleaned.ok && cleaned.samples && cleaned.samples.length > 1600) {
        samples = cleaned.samples;
        denoised = true;
      }
    } catch {
      denoised = false;
    }
  }
  try {
    let text = await decodeSamples(samples, denoised ? denoise.SAMPLE_RATE : rate, lang);
    // Whisper can repeat an empty phrase on silence. Keep only real text.
    text = text.replace(/\s+/g, " ").trim();
    const soundTag = /^[\[(]?\s*(silence|blank audio|no audio|static|music|upbeat music|inaudible|noise|applause|laughter|coughing|sighing|background noise|cheering)\s*[\])]?\.?$/i;
    if (soundTag.test(text)) text = "";
    // Drop inline sound captions such as [Music] or (applause).
    text = text
      .replace(/[\[(](?:no audio|music|upbeat music|applause|laughter|silence|blank audio|inaudible|noise|background noise|cheering|coughing|sighing)[\])]/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    stats.lastMs = Math.round((stats.lastMs || 0));
    return {
      ok: true,
      local: true,
      engine: ENGINE,
      model: MODEL_ID,
      language: lang,
      text,
      ms: stats.lastMs,
      denoised,
      denoiseMs,
      vad: vadInfo && vadInfo.ok
        ? { speechMs: vadInfo.speechMs, speechRatio: vadInfo.speechRatio, segments: vadInfo.segments, ms: vadInfo.ms }
        : null,
      reason: text ? undefined : "empty",
    };
  } catch (err) {
    loadError = err instanceof Error ? err.message : String(err);
    // A failed recognizer is rebuilt on the next call.
    recognizer = null;
    loadedLang = "";
    return { ok: false, local: true, error: `Local speech recognition failed: ${loadError}` };
  }
}

module.exports = { transcribe, status, languageToIso, LANGUAGES, MODEL_ID, ENGINE, resolveModelDir, modelPath, missingFiles };
