/**
 * Central TTS service for Victor.
 *
 * One place picks the voice, talks to ElevenLabs (streaming endpoint), maps
 * every HTTP error to a clear reason and plays the local Windows voice.
 * The API key is kept in voiceKey (safeStorage) and never returned or logged.
 *
 * ElevenLabs is never silently replaced by Windows: a missing or broken key
 * returns an error unless the user turned on the Windows fallback.
 */
const config = require("./config.cjs");
const speech = require("./speech.cjs");
const voiceKey = require("./voiceKey.cjs");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

const DEFAULT_VOICE = config.ELEVENLABS_VOICE_ID; // Daniel, male
const DEFAULT_MODEL = "eleven_multilingual_v2";
const MODELS = [
  { id: "eleven_multilingual_v2", label: "Multilingual v2 — natural, best quality" },
  { id: "eleven_turbo_v2_5", label: "Turbo v2.5 — low latency" },
  { id: "eleven_flash_v2_5", label: "Flash v2.5 — fastest" },
];
const MALE_LOCAL_VOICES = ["Microsoft David", "Microsoft Mark", "Microsoft Ravi", "Microsoft George"];

/** Base URL. Override only for a mock server in tests. */
function apiBase() {
  return String(process.env.DRDOOM_ELEVEN_BASE_URL || process.env.ELEVENLABS_BASE_URL || "https://api.elevenlabs.io").replace(/\/+$/, "");
}

/** Folder with helper scripts. Works inside the packaged app too. */
function assetDir(dir) {
  const unpacked = dir.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
  return fs.existsSync(path.join(unpacked, "tts.ps1")) ? unpacked : dir;
}

function prefsOf(store) {
  try {
    return store.profile(store.data.sessionUserId).prefs || {};
  } catch {
    return {};
  }
}

function legacyPrefsKey(store) {
  return String(prefsOf(store).elevenLabsKey || "").trim();
}

/** User key in the vault, then an old saved key, then the environment. */
function elevenKey(store) {
  const saved = voiceKey.load();
  if (saved) return saved;
  const legacy = legacyPrefsKey(store);
  if (legacy) return legacy;
  return String(process.env.ELEVENLABS_API_KEY || config.ELEVENLABS_API_KEY || "").trim();
}

/** Move an old key from radha-data.json into the encrypted vault. */
function migrateLegacyKey(store) {
  try {
    const profiles = store?.data?.profiles || {};
    let moved = 0;
    for (const id of Object.keys(profiles)) {
      const profile = store.profile(id);
      const key = String(profile?.prefs?.elevenLabsKey || "").trim();
      if (!key) continue;
      if (!voiceKey.has()) voiceKey.save(key);
      profile.prefs.elevenLabsKey = "";
      moved += 1;
    }
    if (moved) store.save();
    return moved;
  } catch {
    return 0;
  }
}

function setKey(store, rawKey) {
  const key = String(rawKey || "").trim();
  if (!key) {
    voiceKey.clear();
    clearLegacyPref(store);
    return { ok: true, hasKey: false, mask: "" };
  }
  const res = voiceKey.save(key);
  clearLegacyPref(store);
  return { ok: true, hasKey: true, mask: voiceKey.mask(key), protected: !!res.protected };
}

function clearKey(store) {
  voiceKey.clear();
  clearLegacyPref(store);
  return { ok: true, hasKey: false, mask: "" };
}

function clearLegacyPref(store) {
  try {
    if (!store) return;
    const profile = store.profile(store.data.sessionUserId);
    if (profile && profile.prefs && profile.prefs.elevenLabsKey !== undefined) {
      profile.prefs.elevenLabsKey = "";
      store.save();
    }
  } catch {
    /* no signed-in user */
  }
}

function keyStatus(store) {
  const key = elevenKey(store);
  const source = voiceKey.has() ? "vault" : legacyPrefsKey(store) ? "profile" : key ? "environment" : "none";
  return { ok: true, hasKey: !!key, mask: key ? voiceKey.mask(key) : "", source };
}

/** Remove the key from any message before it reaches a log or the UI. */
function redact(text, key) {
  let out = String(text || "");
  if (key) out = out.split(key).join("[redacted]");
  out = out.replace(/sk_[A-Za-z0-9_-]{8,}/g, "sk_[redacted]");
  return out.slice(0, 400);
}

/**
 * Map an ElevenLabs HTTP status to a distinct, user-readable error.
 * 401 key, 402 credits, 403 permission, 404 voice, 429 rate, 5xx service.
 */
function mapError(status, code, message, key) {
  const c = String(code || "").toLowerCase();
  const msg = redact(message || "", key);
  if (status === 401 || c === "invalid_api_key") {
    return { reason: "invalid-key", status: 401, message: "The ElevenLabs API key is invalid or was revoked. Add a valid key in Settings." };
  }
  if (status === 402 || c === "quota_exceeded" || /quota|credit/i.test(c + " " + msg)) {
    return { reason: "insufficient-credits", status: 402, message: "ElevenLabs credits are used up. Add credits or pick a Windows voice." };
  }
  if (status === 403 || c === "forbidden" || /permission|not allowed|subscription/i.test(c + " " + msg)) {
    return { reason: "forbidden", status: 403, message: "The ElevenLabs account or this voice is not allowed for this key." };
  }
  if (status === 404 || c === "voice_not_found") {
    return { reason: "invalid-voice", status: 404, message: "The selected ElevenLabs voice ID does not exist in this account. Pick a voice again in Settings." };
  }
  if (status === 429) {
    return { reason: "rate-limited", status: 429, message: "ElevenLabs rate or concurrency limit reached. Wait a moment and try again." };
  }
  if (status >= 500) {
    return { reason: "service-error", status, message: `ElevenLabs service is unavailable right now (HTTP ${status}). Try again shortly.` };
  }
  if (status === 400 || status === 422) {
    if (/voice/i.test(msg)) {
      return { reason: "invalid-voice", status, message: "The selected ElevenLabs voice ID is not valid for this account." };
    }
    if (/model/i.test(msg)) {
      return { reason: "invalid-model", status, message: "The selected ElevenLabs model is not available for this key." };
    }
    return { reason: "bad-request", status, message: msg || "ElevenLabs refused the request." };
  }
  return { reason: "api", status: status || 0, message: msg || "ElevenLabs could not make the audio." };
}

function failure(reason, message, extra = {}) {
  return { ok: false, provider: "elevenlabs", reason, error: message, message, ...extra };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readError(res, key) {
  const text = await res.text().catch(() => "");
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  const info = data?.detail && typeof data.detail === "object" ? data.detail : data?.detail ? { message: String(data.detail) } : {};
  return mapError(res.status, info.code || info.status || "", info.message || text || `Voice service returned ${res.status}.`, key);
}

/** Read a JSON endpoint and map errors with the same table. */
async function apiJson(route, key, timeoutMs = 15000) {
  let res;
  try {
    res = await fetchWithTimeout(`${apiBase()}${route}`, { headers: { "xi-api-key": key, Accept: "application/json" } }, timeoutMs);
  } catch (err) {
    return { ok: false, reason: "network", message: "ElevenLabs did not answer. Check the internet connection.", error: redact(err?.message || "", key) };
  }
  if (!res.ok) return { ok: false, ...(await readError(res, key)) };
  const data = await res.json().catch(() => ({}));
  return { ok: true, data };
}

function normalizeVoiceId(value, prefs) {
  return String(value || prefs?.voiceId || process.env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE);
}

function normalizeModel(value, prefs) {
  const model = String(value || prefs?.ttsModel || DEFAULT_MODEL).trim();
  return /^[a-z0-9_]{3,64}$/.test(model) ? model : DEFAULT_MODEL;
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** The exact JSON body sent to ElevenLabs. Speed is allowed from 0.7 to 1.2. */
function ttsPayload(text, prefs = {}, opts = {}) {
  const speed = clampNumber(opts.speed ?? prefs.voiceSpeed ?? 1, 0.7, 1.2, 1);
  return {
    text: String(text || "").trim().slice(0, 2500),
    model_id: normalizeModel(opts.model, prefs),
    language_code: undefined,
    voice_settings: {
      stability: clampNumber(opts.stability ?? prefs.voiceStability ?? 0.42, 0, 1, 0.42),
      similarity_boost: clampNumber(opts.similarity ?? prefs.voiceSimilarity ?? 0.78, 0, 1, 0.78),
      style: clampNumber(opts.style ?? prefs.voiceStyle ?? 0.35, 0, 1, 0.35),
      use_speaker_boost: prefs.voiceSpeakerBoost !== false,
      speed,
    },
  };
}

function streamUrl(voice) {
  return `${apiBase()}/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=mp3_44100_128&optimize_streaming_latency=2`;
}

function authHeaders(key, accept = "audio/mpeg") {
  return { "xi-api-key": key, "Content-Type": "application/json", Accept: accept };
}

/**
 * Start one streaming speech request. Calls:
 *   onStart({provider, voice, model, mime, status})
 *   onChunk(Buffer)
 *   onEnd({ok:true, bytes}) or onError(mappedError)
 * Returns { cancel(reason), promise }.
 */
function streamSpeech(store, payload = {}, callbacks = {}) {
  const prefs = prefsOf(store);
  const clean = String(payload.text || "").trim();
  const controller = new AbortController();
  let cancelled = false;
  let started = false;
  let key = "";

  const promise = (async () => {
    if (!clean) {
      const err = failure("empty", "There is no text to speak.");
      callbacks.onError?.(err);
      return err;
    }
    const wanted = normalizeVoiceId(payload.voiceId, prefs);
    if (wanted.startsWith("win:")) {
      const err = failure("windows-selected", "This is a Windows offline voice, not an ElevenLabs voice.");
      callbacks.onError?.(err);
      return err;
    }
    key = elevenKey(store);
    if (!key) {
      const err = failure("no-key", "No ElevenLabs API key is set. Add one in Settings or select a Windows voice.");
      callbacks.onError?.(err);
      return err;
    }
    const body = ttsPayload(clean, prefs, payload);
    let res;
    try {
      res = await fetch(streamUrl(wanted), {
        method: "POST",
        headers: authHeaders(key),
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (cancelled) {
        const stop = failure("cancelled", "Speech was cancelled.");
        callbacks.onEnd?.(stop);
        return stop;
      }
      const netErr = failure("network", "ElevenLabs did not answer. Check the internet connection.", { error: redact(err?.message || "", key) });
      callbacks.onError?.(netErr);
      return netErr;
    }

    if (!res.ok) {
      const mapped = await readError(res, key);
      const err = failure(mapped.reason, mapped.message, { status: mapped.status, code: mapped.reason });
      callbacks.onError?.(err);
      return err;
    }
    if (!res.body) {
      const err = failure("api", "ElevenLabs returned no audio stream.");
      callbacks.onError?.(err);
      return err;
    }

    started = true;
    callbacks.onStart?.({
      provider: "elevenlabs",
      voice: wanted,
      model: body.model_id,
      mime: "audio/mpeg",
      status: res.status,
    });

    let total = 0;
    let firstChunkAt = 0;
    const startedAt = Date.now();
    try {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (cancelled) break;
        if (!value || !value.length) continue;
        total += value.length;
        if (!firstChunkAt) firstChunkAt = Date.now();
        callbacks.onChunk?.(Buffer.from(value));
      }
      if (reader.cancel && cancelled) {
        try {
          await reader.cancel();
        } catch {
          /* already closed */
        }
      }
    } catch (err) {
      if (cancelled) {
        const stop = failure("cancelled", "Speech was cancelled.");
        callbacks.onEnd?.(stop);
        return stop;
      }
      const netErr = failure("network", "The ElevenLabs audio stream stopped before it finished.", { error: redact(err?.message || "", key) });
      callbacks.onEnd?.(netErr);
      return netErr;
    }

    if (cancelled) {
      const stop = failure("cancelled", "Speech was cancelled.");
      callbacks.onEnd?.(stop);
      return stop;
    }
    if (!total) {
      const err = failure("empty-audio", "ElevenLabs finished but sent no audio. Check the voice ID and model.");
      callbacks.onEnd?.(err);
      return err;
    }
    const words = clean.split(/\s+/).filter(Boolean).length;
    try {
      store.addUsage?.("voice", Math.max(1, Math.round((words / 2.5) * 10) / 10), { kind: "voice" });
      store.save?.();
    } catch {
      /* usage is optional */
    }
    const result = {
      ok: true,
      provider: "elevenlabs",
      voice: wanted,
      model: body.model_id,
      mime: "audio/mpeg",
      bytes: total,
      firstChunkMs: firstChunkAt ? firstChunkAt - startedAt : 0,
      streamed: true,
    };
    callbacks.onEnd?.(result);
    return result;
  })();

  return {
    cancel() {
      cancelled = true;
      try {
        controller.abort();
      } catch {
        /* ignore */
      }
    },
    promise,
  };
}

/** Non-streaming helper used by older callers and the local API: waits for all audio. */
async function speakEleven(store, payload = {}) {
  const prefs = prefsOf(store);
  const clean = String(payload.text || "").trim();
  const wanted = normalizeVoiceId(payload.voiceId, prefs);
  const key = elevenKey(store);
  if (!key) return failure("no-key", "No ElevenLabs API key is set. Add one in Settings or select a Windows voice.");
  if (!clean) return failure("empty", "There is no text to speak.");

  const chunks = [];
  let info = null;
  let error = null;
  const run = streamSpeech(store, payload, {
    onStart: (start) => {
      info = start;
    },
    onChunk: (buf) => {
      chunks.push(buf);
    },
    onEnd: (res) => {
      if (!res.ok) error = res;
    },
    onError: (err) => {
      error = err;
    },
  });
  const result = await run.promise;
  if (!result.ok) return result;
  const buf = Buffer.concat(chunks);
  if (!buf.length) return failure("empty-audio", "ElevenLabs sent no audio.");
  return {
    ok: true,
    provider: "elevenlabs",
    voice: info?.voice || wanted,
    model: info?.model || normalizeModel(payload.model, prefs),
    mime: "audio/mpeg",
    audio: buf.toString("base64"),
    bytes: buf.length,
    streamed: true,
    firstChunkMs: result.firstChunkMs,
  };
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
          resolve({ ok: false, provider: "windows", reason: "local", error: err?.message || "The Windows voice failed." });
          return;
        }
        const buf = fs.readFileSync(out);
        if (!buf.length) {
          resolve({ ok: false, provider: "windows", reason: "local", error: "The Windows voice returned no audio." });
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

async function speak(store, payload = {}) {
  const { text, voiceId, speed } = payload || {};
  const clean = String(text || "").trim();
  if (!clean) return failure("empty", "There is no text to speak.");
  const prefs = prefsOf(store);
  const wanted = normalizeVoiceId(voiceId, prefs);

  // An explicitly selected Windows voice is spoken on this PC.
  if (wanted.startsWith("win:")) {
    const name = wanted.slice(4);
    const male = MALE_LOCAL_VOICES.includes(name) || name === "Microsoft David Desktop" ? name : "Microsoft David";
    const rate = clampNumber(speed ?? prefs.voiceSpeed ?? 1, 0.7, 1.4, 1);
    return speakLocal(clean, male, rate);
  }

  const res = await speakEleven(store, { ...payload, text: clean, voiceId: wanted, speed });
  if (res.ok) return res;
  // No silent default-voice retry: report the exact error and reason.
  return { ...res, provider: "elevenlabs", voice: wanted };
}

/**
 * Full connection test: key, account, credits, voices, selected voice,
 * model list, selected model and (optionally) a short streaming speech test.
 */
async function elevenStatus(store, payload = {}) {
  const prefs = prefsOf(store);
  const wantedVoice = normalizeVoiceId(payload.voiceId, prefs);
  const wantedModel = normalizeModel(payload.model, prefs);
  const key = elevenKey(store);
  const base = {
    provider: "elevenlabs",
    voice: wantedVoice,
    model: wantedModel,
    hasKey: !!key,
    keyMask: key ? voiceKey.mask(key) : "",
    checkedAt: new Date().toISOString(),
    checks: { key: !!key, account: false, voices: false, voice: false, model: false, speech: false },
  };
  if (!key) {
    return {
      ...base,
      ok: false,
      state: "no-key",
      reason: "no-key",
      message: "No ElevenLabs API key is set. Victor will not fall back to Windows unless you turn that on.",
      voices: [],
      quota: null,
    };
  }
  if (wantedVoice.startsWith("win:")) {
    return {
      ...base,
      ok: false,
      state: "windows-selected",
      reason: "windows-selected",
      message: "A Windows offline voice is selected, so ElevenLabs is not used.",
      voices: [],
      quota: null,
    };
  }

  // 1. Account and credits.
  const sub = await apiJson("/v1/user/subscription", key);
  if (!sub.ok) {
    return { ...base, ok: false, state: "unavailable", reason: sub.reason, status: sub.status, message: sub.message, voices: [], quota: null };
  }
  base.checks.account = true;
  const used = Number(sub.data.character_count || 0);
  const limit = Number(sub.data.character_limit || 0);
  const quota = {
    tier: String(sub.data.tier || ""),
    used,
    limit,
    remaining: Math.max(0, limit - used),
    resetAt: sub.data.next_character_count_reset_unix ? new Date(sub.data.next_character_count_reset_unix * 1000).toISOString() : null,
  };

  // 2. Voice list. Victor uses male voices only.
  const voiceRes = await apiJson("/v1/voices", key);
  if (!voiceRes.ok) {
    return { ...base, ok: false, state: "unavailable", reason: voiceRes.reason, status: voiceRes.status, message: voiceRes.message, voices: [], quota };
  }
  const voices = (voiceRes.data.voices || [])
    .filter((v) => String(v.labels?.gender || "").toLowerCase() === "male")
    .map((v) => ({
      id: v.voice_id,
      name: v.name,
      gender: v.labels?.gender || "",
      accent: v.labels?.accent || "",
      category: v.category || "",
      previewUrl: v.preview_url || "",
    }));
  base.checks.voices = voices.length > 0;
  const selected = voices.find((v) => v.id === wantedVoice);
  if (!selected) {
    return {
      ...base,
      ok: false,
      state: "unavailable",
      reason: "invalid-voice",
      status: 404,
      message: "The selected ElevenLabs voice ID is not in this account. Pick a voice from the list.",
      voices,
      quota,
    };
  }
  base.checks.voice = true;
  base.selectedVoice = { id: selected.id, name: selected.name };

  // 3. Model list and selected model.
  const modelRes = await apiJson("/v1/models", key);
  if (!modelRes.ok) {
    return { ...base, ok: false, state: "unavailable", reason: modelRes.reason, status: modelRes.status, message: modelRes.message, voices, quota };
  }
  const modelIds = (modelRes.data || []).map((m) => String(m.model_id || "")).filter(Boolean);
  base.availableModels = modelIds;
  if (modelIds.length && !modelIds.includes(wantedModel)) {
    return {
      ...base,
      ok: false,
      state: "unavailable",
      reason: "invalid-model",
      status: 404,
      message: `The model “${wantedModel}” is not available for this key.`,
      voices,
      quota,
    };
  }
  base.checks.model = true;

  // 4. Credits. The account can connect, but speech cannot run with zero credits.
  if (limit > 0 && quota.remaining <= 0) {
    return {
      ...base,
      ok: false,
      state: "unavailable",
      reason: "insufficient-credits",
      status: 402,
      message: "ElevenLabs credits are used up. Add credits or pick a Windows voice.",
      voices,
      quota,
    };
  }

  // 5. Short streaming speech test, when requested.
  if (payload.testSpeech !== false) {
    let bytes = 0;
    let speechError = null;
    const run = streamSpeech(store, { ...payload, text: "Hello boss. I am Victor, and I am ready.", voiceId: wantedVoice, model: wantedModel }, {
      onChunk: (buf) => {
        bytes += buf.length;
      },
      onError: (err) => {
        speechError = err;
      },
      onEnd: (res) => {
        if (!res.ok) speechError = res;
      },
    });
    await run.promise;
    if (speechError) {
      return { ...base, ok: false, state: "unavailable", reason: speechError.reason, status: speechError.status, message: speechError.message, voices, quota };
    }
    if (!bytes) {
      return { ...base, ok: false, state: "unavailable", reason: "empty-audio", message: "ElevenLabs connected but sent no audio.", voices, quota };
    }
    base.checks.speech = true;
    base.audioBytes = bytes;
  } else {
    base.checks.speech = null;
  }

  return {
    ...base,
    ok: true,
    state: "connected",
    reason: "connected",
    message: `ElevenLabs connected. Voice “${selected.name}” and model ${wantedModel} are ready.`,
    voices,
    quota,
  };
}

async function listVoices(store, payload = {}) {
  const prefs = prefsOf(store);
  const key = elevenKey(store);
  if (!key) return { ok: false, reason: "no-key", error: "No ElevenLabs API key is set.", voices: [], quota: null };
  const wanted = normalizeVoiceId(payload.voiceId, prefs);
  const sub = await apiJson("/v1/user/subscription", key);
  const quota = sub.ok
    ? {
        tier: String(sub.data.tier || ""),
        used: Number(sub.data.character_count || 0),
        limit: Number(sub.data.character_limit || 0),
        remaining: Math.max(0, Number(sub.data.character_limit || 0) - Number(sub.data.character_count || 0)),
        resetAt: sub.data.next_character_count_reset_unix ? new Date(sub.data.next_character_count_reset_unix * 1000).toISOString() : null,
      }
    : null;
  const res = await apiJson("/v1/voices", key);
  if (!res.ok) return { ok: false, reason: res.reason, status: res.status, error: res.message, voices: [], quota };
  if (wanted.startsWith("win:")) {
    return { ok: true, reason: "windows-selected", voices: [], quota: null };
  }
  // Male voices only: Victor never offers a female voice.
  const voices = (res.data.voices || [])
    .filter((v) => String(v.labels?.gender || "").toLowerCase() === "male")
    .map((v) => ({
      id: v.voice_id,
      name: v.name,
      gender: v.labels?.gender || "",
      accent: v.labels?.accent || "",
      category: v.category || "",
      previewUrl: v.preview_url || "",
    }));
  return { ok: true, voices, quota, models: MODELS };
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

module.exports = {
  speak,
  transcribe,
  speechStatus,
  listVoices,
  systemVoices,
  DEFAULT_VOICE,
  DEFAULT_MODEL,
  MODELS,
  setKey,
  clearKey,
  keyStatus,
  migrateLegacyKey,
  elevenStatus,
  streamSpeech,
  ttsPayload,
  mapError,
  apiBase,
  redact,
  voiceKey,
};
