/**
 * Model providers for Victor's conversation engine.
 *
 * Local Ollama and a local llama.cpp server need no API key. Any
 * OpenAI-compatible service can be used with a key. No key is hardcoded.
 * Responses stream, timeouts are split by phase, cancellation works, and an
 * installed fallback model is tried when the main model fails. When no
 * provider answers, the caller gets the real error list with a code. Nothing
 * is invented and no action is claimed.
 */
const os = require("os");
const manager = require("./modelManager.cjs");

const GB = 1024 * 1024 * 1024;

function recommendedModel(totalBytes) {
  const gb = (Number(totalBytes) || 0) / GB;
  if (gb < 7.5) return "llama3.2:1b";
  if (gb < 15) return "llama3.2:3b";
  if (gb < 31) return "llama3.1:8b";
  return "qwen2.5:14b";
}

function capabilities() {
  const total = os.totalmem();
  return {
    cpus: os.cpus().length || 1,
    totalMemGB: Math.round((total / GB) * 10) / 10,
    recommended: recommendedModel(total),
  };
}

function withV1(raw) {
  const base = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  const clean = base.replace(/\/+$/, "");
  return /\/v1$/i.test(clean) ? clean : `${clean}/v1`;
}

function localBases(prefs = {}) {
  return {
    ollama: withV1(prefs.llmOllamaUrl || process.env.OLLAMA_HOST || "http://127.0.0.1:11434"),
    llamacpp: withV1(prefs.llmLocalUrl || process.env.DRDOOM_LLAMA_URL || "http://127.0.0.1:8080"),
  };
}

function cloudBase(prefs = {}) {
  const raw = prefs.llmBaseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
  return String(raw).replace(/\/+$/, "");
}

function cloudKey(prefs = {}) {
  return String(prefs.llmKey || process.env.OPENAI_API_KEY || "").trim();
}

function isLocalUrl(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(String(url || ""));
}

async function listModels(base, key = "", timeout = 700) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const headers = {};
    if (key) headers.Authorization = `Bearer ${key}`;
    const res = await fetch(`${base}/models`, { headers, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const rows = data?.data || data?.models || [];
    const models = rows
      .map((row) => (typeof row === "string" ? row : row?.id || row?.name || ""))
      .map((name) => String(name).replace(/^models\//, ""))
      .filter(Boolean);
    return models;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

// Short cache: one spoken turn may ask two or three times in a row.
let detectCache = null;

async function detect(force = false, prefs = {}) {
  const base = localBases(prefs);
  const cacheKey = `${base.ollama}|${base.llamacpp}`;
  if (!force && detectCache && detectCache.key === cacheKey && Date.now() - detectCache.at < 6000) return detectCache.value;

  const native = await manager.tags(base.ollama, manager.timeouts(prefs).probeMs);
  let ollama;
  if (native.available) {
    ollama = { base: base.ollama, available: true, models: native.models, details: native.details };
  } else {
    // Some proxies expose only the OpenAI-compatible path.
    const fallback = await listModels(base.ollama, "", 700);
    ollama = {
      base: base.ollama,
      available: Array.isArray(fallback),
      models: fallback || [],
      details: [],
      error: native.error || "",
    };
  }
  const llamaModels = await listModels(base.llamacpp);
  const value = {
    ok: true,
    capabilities: capabilities(),
    ollama,
    llamacpp: { base: base.llamacpp, available: Array.isArray(llamaModels), models: llamaModels || [] },
  };
  detectCache = { at: Date.now(), key: cacheKey, value };
  return value;
}

function looksLikeCloudModel(name) {
  return /^(gpt-|o\d|claude|gemini|mistral-|groq)/i.test(String(name || ""));
}

function pickOllamaName(prefs, detected) {
  const installed = detected?.ollama?.models || [];
  const wanted = String(prefs.llmModel || "").trim();
  if (wanted && !looksLikeCloudModel(wanted)) {
    const exact = installed.find((m) => m === wanted);
    if (exact) return exact;
    if (!wanted.includes(":")) {
      const latest = installed.find((m) => m === `${wanted}:latest`);
      if (latest) return latest;
    }
    // Keep the requested name so a missing model is reported honestly.
    return wanted;
  }
  if (installed.length) return installed[0];
  return recommendedModel(os.totalmem());
}

function providerList(prefs = {}, detected = {}) {
  const mode = String(prefs.llmProvider || "auto").toLowerCase();
  const bases = localBases(prefs);
  const ollamaModels = detected?.ollama?.models || [];
  const llamaModels = detected?.llamacpp?.models || [];
  const wantedModel = String(prefs.llmModel || "").trim();

  const ollamaModel = pickOllamaName(prefs, detected);
  const llamaModel = llamaModels[0] || "local";

  const list = [
    {
      name: "ollama",
      title: "Local Ollama",
      base: bases.ollama,
      model: ollamaModel,
      key: "",
      local: true,
      available: !!detected?.ollama?.available,
    },
    {
      name: "llamacpp",
      title: "Local llama.cpp",
      base: bases.llamacpp,
      model: llamaModel,
      key: "",
      local: true,
      available: !!detected?.llamacpp?.available,
    },
    {
      name: "openai",
      title: "OpenAI-compatible",
      base: cloudBase(prefs),
      model: wantedModel || process.env.OPENAI_MODEL || "gpt-4o-mini",
      key: cloudKey(prefs),
      local: isLocalUrl(cloudBase(prefs)),
      available: !!cloudKey(prefs) || isLocalUrl(cloudBase(prefs)),
    },
  ];

  if (mode === "ollama") return list.filter((p) => p.name === "ollama");
  if (mode === "llamacpp") return list.filter((p) => p.name === "llamacpp");
  if (mode === "openai") return list.filter((p) => p.name === "openai");
  return list;
}

/** Models to try for one provider, main model first, installed fallback next. */
function fallbackModels(provider, prefs, detected, options = {}) {
  if (provider.name !== "ollama" || options.allowFallback === false) return [];
  const installed = detected?.ollama?.models || [];
  const details = detected?.ollama?.details || [];
  const preferred = String(prefs.llmFallbackModel || "").trim();
  const sizeOf = (name) => details.find((d) => d.name === name)?.size || 0;
  const others = installed
    .filter((m) => m !== provider.model)
    .sort((a, b) => sizeOf(a) - sizeOf(b));
  const out = [];
  if (preferred && preferred !== provider.model && installed.includes(preferred)) out.push(preferred);
  for (const m of others) {
    if (!out.includes(m)) out.push(m);
    if (out.length >= 2) break;
  }
  return out.slice(0, 3);
}

async function chat(store, userId, messages, options = {}) {
  const started = Date.now();
  let prefs = options.prefs;
  if (!prefs) {
    try {
      prefs = store.profile(userId).prefs || {};
    } catch {
      prefs = {};
    }
  }
  const mode = String(prefs.llmProvider || "auto").toLowerCase();
  let detected = options.detected;
  if (!detected) detected = await detect(!!options.forceDetect, prefs);

  const list = providerList(prefs, detected);
  const attempts = [];
  const timeouts = manager.timeouts(prefs, options.timeouts || {});
  const temperature = Number.isFinite(options.temperature) ? options.temperature : 0.7;
  const maxTokens = Number(options.maxTokens) || 700;
  const keepAlive = options.keepAlive ?? manager.keepAlive(prefs);
  let emitted = false;
  const onDelta = (delta) => {
    if (!options.onDelta) return;
    emitted = true;
    options.onDelta(delta);
  };
  const onReset = () => {
    emitted = false;
    if (options.onReset) options.onReset();
  };
  if (options.signal?.aborted) {
    return { ok: false, text: "", ms: 0, attempts: [{ provider: "none", code: "cancelled", error: "Cancelled." }], error: "Cancelled.", cancelled: true };
  }

  for (const provider of list) {
    if (options.signal?.aborted) {
      return { ok: false, text: "", ms: Date.now() - started, attempts, error: "Cancelled.", cancelled: true };
    }
    if (mode === "auto") {
      if (provider.local && !provider.available) {
        attempts.push({
          provider: provider.name,
          model: provider.model,
          code: "not-running",
          error: provider.name === "ollama" ? "Ollama is not running on this PC." : "The llama.cpp server is not running on this PC.",
        });
        continue;
      }
      if (provider.name === "openai" && !provider.available) {
        attempts.push({ provider: provider.name, model: provider.model, code: "no-key", error: "No API key is set." });
        continue;
      }
    }
    const candidates = [provider.model, ...fallbackModels(provider, prefs, detected, options)];
    for (const model of candidates) {
      if (options.signal?.aborted) {
        return { ok: false, text: "", ms: Date.now() - started, attempts, error: "Cancelled.", cancelled: true };
      }
      if (provider.name === "ollama" && !provider.available) {
        attempts.push({ provider: "ollama", model, code: "not-running", error: "Ollama is not running on this PC." });
        break;
      }
      let res;
      try {
        if (provider.name === "ollama") {
          res = await manager.streamOllama({
            base: provider.base,
            model,
            messages,
            temperature,
            maxTokens,
            prefs,
            timeouts,
            keepAlive,
            onDelta,
            onReset,
            runId: options.runId,
            signal: options.signal,
          });
        } else {
          res = await manager.streamOpenAI({
            base: provider.base,
            model,
            key: provider.key,
            local: provider.local,
            messages,
            temperature,
            maxTokens,
            prefs,
            timeouts,
            onDelta,
            onReset,
            runId: options.runId,
            signal: options.signal,
          });
        }
      } catch (err) {
        res = { ok: false, code: "generation-failed", error: err instanceof Error ? err.message : String(err) };
      }
      if (res && res.ok && res.text) {
        return {
          ok: true,
          text: res.text,
          provider: provider.name,
          model: res.model || model,
          local: provider.local,
          ms: Date.now() - started,
          usage: res.usage || 0,
          timings: {
            loadMs: res.loadMs ?? null,
            firstTokenMs: res.firstTokenMs ?? null,
            generationMs: res.generationMs ?? null,
          },
          fallback: model !== provider.model,
          streamed: true,
          attempts,
        };
      }
      const fail = res || { code: "generation-failed", error: "The model request failed." };
      attempts.push({ provider: provider.name, model, code: fail.code || "generation-failed", error: fail.error || "The model request failed." });
      if (fail.code === "cancelled") {
        return { ok: false, text: "", ms: Date.now() - started, attempts, error: "Cancelled.", cancelled: true };
      }
      if (fail.code === "not-running") break;
      // A missing model or a failed model: continue to the installed fallback.
    }
  }

  return {
    ok: false,
    text: "",
    ms: Date.now() - started,
    attempts,
    error: attempts[attempts.length - 1]?.error || "No conversation model answered.",
  };
}

function managerState(prefs, detected) {
  const ollama = detected?.ollama || { available: false, models: [], details: [] };
  const installed = ollama.models || [];
  const wanted = String(prefs.llmModel || "").trim();
  const recommended = recommendedModel(os.totalmem());
  const wantedName = wanted || (installed[0] || recommended);
  const wantedInstalled = installed.includes(wantedName) || installed.includes(`${wantedName}:latest`);
  const details = ollama.details || [];
  const sizeOf = (name) => details.find((d) => d.name === name)?.size || 0;
  const smaller = installed.filter((m) => m !== wantedName).sort((a, b) => sizeOf(a) - sizeOf(b))[0] || "";
  let state;
  if (!ollama.available) state = "offline";
  else if (!installed.length) state = "no-models";
  else if (!wantedInstalled) state = "model-missing";
  else state = "ready";
  return {
    state,
    wantedModel: wantedName,
    wantedInstalled,
    installed,
    fallback: prefs.llmFallbackModel && installed.includes(prefs.llmFallbackModel) ? prefs.llmFallbackModel : smaller,
    keepAlive: manager.keepAlive(prefs),
    recommended,
    activeRequests: manager.activeCount(),
  };
}

async function status(store, userId) {
  let prefs = {};
  try {
    prefs = store.profile(userId).prefs || {};
  } catch {
    prefs = {};
  }
  const detected = await detect(true, prefs);
  const list = providerList(prefs, detected);
  return {
    ok: true,
    provider: String(prefs.llmProvider || "auto").toLowerCase(),
    model: String(prefs.llmModel || ""),
    hasCloudKey: !!cloudKey(prefs),
    capabilities: detected.capabilities,
    local: { ollama: detected.ollama, llamacpp: detected.llamacpp },
    providers: list.map((p) => ({
      name: p.name,
      title: p.title,
      model: p.model,
      local: p.local,
      available: p.available,
    })),
    manager: managerState(prefs, detected),
  };
}

/** Quick cached check: is a model likely to answer right now? */
async function health(store, userId) {
  let prefs = {};
  try {
    prefs = store.profile(userId).prefs || {};
  } catch {
    prefs = {};
  }
  const detected = await detect(false, prefs);
  const list = providerList(prefs, detected);
  const mode = String(prefs.llmProvider || "auto").toLowerCase();
  const usable = list.find((p) => {
    if (p.name === "ollama") return detected.ollama.available && detected.ollama.models.length > 0;
    if (p.name === "llamacpp") return detected.llamacpp.available;
    return p.available;
  });
  const state = managerState(prefs, detected);
  const provider = usable ? usable.name : mode === "auto" ? "" : mode;
  return {
    ok: !!usable,
    provider,
    model: usable?.model || state.wantedModel,
    state: usable ? state.state : state.state === "ready" ? "ready" : state.state,
    manager: state,
    timeouts: manager.timeouts(prefs),
  };
}

async function warmupModel(store, userId, options = {}) {
  let prefs = {};
  try {
    prefs = store.profile(userId).prefs || {};
  } catch {
    prefs = {};
  }
  const detected = await detect(true, prefs);
  if (!detected.ollama.available) {
    return { ok: false, code: "not-running", error: "Ollama is not running on 127.0.0.1:11434. Start Ollama, then try again." };
  }
  const installed = detected.ollama.models || [];
  let model = String(options.model || prefs.llmModel || "").trim();
  if (!model) {
    model = installed[0] || recommendedModel(os.totalmem());
  } else if (!installed.includes(model)) {
    const withTag = installed.find((m) => m === `${model}:latest`);
    if (withTag) model = withTag;
  }
  const res = await manager.warmup(localBases(prefs).ollama, model, prefs, {});
  if (res.ok) detectCache = null;
  return res;
}

function cancel() {
  return manager.cancel();
}

module.exports = {
  chat,
  detect,
  status,
  health,
  warmupModel,
  cancel,
  capabilities,
  recommendedModel,
  providerList,
  fallbackModels,
  managerState,
  listModels,
  localBases,
  cloudBase,
  isLocalUrl,
  manager,
};
