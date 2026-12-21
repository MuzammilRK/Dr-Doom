const config = require("./config.cjs");
const speech = require("./speech.cjs");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

const BUILD_KEY = config.ELEVENLABS_API_KEY;
const DEFAULT_VOICE = config.ELEVENLABS_VOICE_ID; // Daniel, male
const MALE_LOCAL_VOICES = ["Microsoft David", "Microsoft Mark", "Microsoft Ravi", "Microsoft George"];

/** Folder with helper scripts. Works inside the packaged app too. */
function assetDir(dir) {
  const unpacked = dir.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
  return fs.existsSync(path.join(unpacked, "tts.ps1")) ? unpacked : dir;
}

function elevenKey(store) {
  const prefs = store.profile(store.data.sessionUserId).prefs;
  return prefs.elevenLabsKey || process.env.ELEVENLABS_API_KEY || BUILD_KEY;
}

async function callEleven(key, text, voice) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
        body: JSON.stringify({
          text,
          model_id: "eleven_multilingual_v2",
          voice_settings: {
            stability: 0.42,
            similarity_boost: 0.78,
            style: 0.35,
            use_speaker_boost: true,
          },
        }),
        signal: controller.signal,
      },
    );
    clearTimeout(timer);
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      return { ok: true, buf };
    }
    const detail = await res.text().catch(() => "");
    let data = {};
    try {
      data = JSON.parse(detail);
    } catch {
      /* not JSON */
    }
    const info = data?.detail && typeof data.detail === "object" ? data.detail : {};
    return {
      ok: false,
      status: res.status,
      code: String(info.code || info.status || ""),
      message: String(info.message || `Voice service returned ${res.status}.`),
    };
  } catch (err) {
    return { ok: false, status: 0, code: "network", message: err.message };
  }
}

/** Speak with a local Windows voice. No network, no credits. */
function speakLocal(text, voiceName, speed = 1) {
  return new Promise((resolve) => {
    const out = path.join(os.tmpdir(), `radha-tts-${process.pid}-${crypto.randomBytes(4).toString("hex")}.wav`);
    const script = path.join(assetDir(__dirname), "tts.ps1");
    const args = [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
      "-Text",
      text.slice(0, 4000),
      "-Out",
      out,
      "-Voice",
      String(voiceName || ""),
      "-Rate",
      String(speed || 1),
    ];
    execFile("powershell.exe", args, { windowsHide: true, timeout: 30000 }, (err) => {
      try {
        if (err || !fs.existsSync(out)) {
          resolve({ ok: false, reason: "local", error: err?.message || "The Windows voice failed." });
          return;
        }
        const buf = fs.readFileSync(out);
        if (!buf.length) {
          resolve({ ok: false, reason: "local", error: "The Windows voice returned no audio." });
          return;
        }
        resolve({ ok: true, provider: "windows", voice: voiceName, mime: "audio/wav", audio: buf.toString("base64") });
      } finally {
        try {
          fs.unlinkSync(out);
        } catch {
          /* already gone */
        }
      }
    });
  });
}

async function speak(store, payload) {
  const { text, voiceId, speed } = payload || {};
  const clean = String(text || "").trim();
  if (!clean) return { ok: false, reason: "empty" };
  const prefs = store.profile(store.data.sessionUserId).prefs;
  const wanted = String(voiceId || prefs.voiceId || process.env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE);

  // A chosen Windows voice is spoken on this PC. No ElevenLabs call.
  // Only male Windows voices are offered.
  if (wanted.startsWith("win:")) {
    const name = wanted.slice(4);
    const male = MALE_LOCAL_VOICES.includes(name) || name === "Microsoft David Desktop" ? name : "Microsoft David";
    return speakLocal(clean, male, speed);
  }

  const key = elevenKey(store);
  if (!key) return { ok: false, reason: "no-key", provider: "elevenlabs", error: "No ElevenLabs key is set." };

  let voice = wanted;
  let res = await callEleven(key, clean, voice);
  if (!res.ok) {
    // Retry once only when the voice itself is not in this account.
    const missingVoice = res.status === 400 || res.status === 404 || /voice/i.test(res.code);
    if (missingVoice && voice !== DEFAULT_VOICE) {
      voice = DEFAULT_VOICE;
      res = await callEleven(key, clean, voice);
    }
  }
  if (res.ok) {
    const words = clean.split(/\s+/).length;
    store.addUsage("voice", Math.max(1, Math.round((words / 2.5) * 10) / 10), { kind: "voice" });
    store.save();
    return { ok: true, provider: "elevenlabs", voice, mime: "audio/mpeg", audio: res.buf.toString("base64") };
  }
  if (res.code === "quota_exceeded" || /quota/i.test(res.message)) {
    return { ok: false, reason: "quota", provider: "elevenlabs", error: res.message };
  }
  if (res.status === 401 || res.code === "invalid_api_key") {
    return { ok: false, reason: "auth", provider: "elevenlabs", error: res.message };
  }
  if (res.code === "network") {
    return { ok: false, reason: "network", provider: "elevenlabs", error: res.message };
  }
  return { ok: false, reason: "api", provider: "elevenlabs", error: res.message };
}

// Speech-to-text runs on this PC with sherpa-onnx. It never calls a cloud
// service, never uses an API key and never charges voice credits.
async function transcribe(_store, payload = {}) {
  return speech.transcribe(payload);
}

function speechStatus() {
  return speech.status();
}

let systemCache = null;

/** Voices that Windows can speak offline (SAPI desktop + OneCore). */
async function systemVoices() {
  if (systemCache && Date.now() - systemCache.at < 60000) return systemCache.value;
  const script = path.join(assetDir(__dirname), "voices.ps1");
  const value = await new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      if (err) {
        resolve({ ok: false, voices: [] });
        return;
      }
      try {
        const raw = JSON.parse(String(stdout || "[]").trim() || "[]");
        const rows = Array.isArray(raw) ? raw : [raw];
        const voices = rows
          .filter((v) => v && v.name && String(v.gender || "").toLowerCase() === "male")
          .map((v) => ({
            id: `win:${v.name}`,
            name: String(v.name).replace(/^Microsoft\s+/i, ""),
            fullName: String(v.name),
            gender: String(v.gender || ""),
            language: String(v.language || ""),
          }));
        resolve({ ok: voices.length > 0, voices });
      } catch {
        resolve({ ok: false, voices: [] });
      }
    });
  });
  systemCache = { at: Date.now(), value };
  return value;
}

async function fetchQuota(key) {
  if (!key) return null;
  try {
    const res = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": key } });
    if (!res.ok) return null;
    const data = await res.json();
    const used = Number(data.character_count || 0);
    const limit = Number(data.character_limit || 0);
    return {
      tier: String(data.tier || ""),
      used,
      limit,
      remaining: Math.max(0, limit - used),
      resetAt: data.next_character_count_reset_unix ? new Date(data.next_character_count_reset_unix * 1000).toISOString() : null,
    };
  } catch {
    return null;
  }
}

async function listVoices(store) {
  const key = elevenKey(store);
  const quota = await fetchQuota(key);
  if (!key) return { ok: false, reason: "no-key", voices: [], quota: null };
  try {
    const res = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": key } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data?.detail?.message || `Voice list failed (${res.status}).`;
      return { ok: false, error: message, voices: [], quota };
    }
    // Victor uses male voices only.
    const voices = (data.voices || [])
      .filter((v) => String(v.labels?.gender || "").toLowerCase() === "male")
      .map((v) => ({
        id: v.voice_id,
        name: v.name,
        gender: v.labels?.gender || "",
        accent: v.labels?.accent || "",
        category: v.category || "",
        previewUrl: v.preview_url || "",
      }));
    return { ok: true, voices, quota };
  } catch (err) {
    return { ok: false, error: err.message, voices: [], quota };
  }
}

module.exports = { speak, transcribe, speechStatus, listVoices, systemVoices, DEFAULT_VOICE };
