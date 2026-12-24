/**
 * Local Model Manager for Ollama and OpenAI-compatible servers.
 *
 * Separates: server connection, model check, model loading, first token and
 * token generation. Supports warm-up, keep_alive, streaming, cancellation and
 * installed fallback models. Every failure carries a code so the caller can
 * show the real reason instead of "I did not understand".
 */
const active = new Map();
let runSeq = 0;

function clampMs(value, fallback, min = 1000, max = 600000) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(min, Math.min(max, n));
}

function timeouts(prefs = {}, overrides = {}) {
  const t = prefs.llmTimeouts && typeof prefs.llmTimeouts === "object" ? prefs.llmTimeouts : {};
  // Explicit code-level overrides (tests, special callers) keep small values.
  // User preferences are clamped to safe minimums.
  const pick = (name, prefKey, def) => {
    const direct = overrides[name] ?? overrides[prefKey];
    if (direct !== undefined && Number(direct) > 0) return Math.max(10, Math.min(600000, Number(direct)));
    return clampMs(t[name] ?? t[prefKey] ?? prefs[prefKey], def);
  };
  return {
    probeMs: pick("probeMs", "llmProbeTimeoutMs", 2500),
    loadMs: pick("loadMs", "llmLoadTimeoutMs", 120000),
    firstTokenMs: pick("firstTokenMs", "llmFirstTokenTimeoutMs", 60000),
    idleMs: pick("idleMs", "llmIdleTimeoutMs", 30000),
    totalMs: pick("totalMs", "llmTimeoutMs", 240000),
  };
}

function keepAlive(prefs = {}) {
  const v = prefs.llmKeepAlive;
  if (v === undefined || v === null || v === "") return "5m";
  if (typeof v === "number") return Math.max(0, Math.min(86400, v));
  const s = String(v).trim();
  return /^-?\d+$/.test(s) ? Number(s) : s.slice(0, 12) || "5m";
}

function nativeBase(ollamaV1Base) {
  return String(ollamaV1Base || "http://127.0.0.1:11434").replace(/\/v1\/?$/i, "").replace(/\/+$/, "");
}

function friendly(err) {
  const msg = err instanceof Error ? err.message : String(err || "unknown error");
  const cause = err && err.cause ? String(err.cause.code || err.cause.message || "") : "";
  return cause ? `${msg} (${cause})` : msg;
}

/** Read installed models from Ollama's native API. */
async function tags(ollamaBase, timeoutMs = 2500) {
  const base = nativeBase(ollamaBase);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/api/tags`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { available: true, models: [], details: [], error: `HTTP ${res.status}` };
    const data = await res.json().catch(() => ({}));
    const rows = Array.isArray(data.models) ? data.models : [];
    const details = rows
      .map((m) => ({
        name: String(m.name || m.model || ""),
        size: Number(m.size) || 0,
        family: String(m.details?.family || ""),
        parameters: String(m.details?.parameter_size || ""),
        quantization: String(m.details?.quantization_level || ""),
        modifiedAt: String(m.modified_at || ""),
      }))
      .filter((m) => m.name);
    return { available: true, models: details.map((d) => d.name), details };
  } catch (err) {
    clearTimeout(timer);
    const timedOut = err && err.name === "AbortError";
    return {
      available: false,
      models: [],
      details: [],
      code: timedOut ? "probe-timeout" : "not-running",
      error: timedOut ? `No answer from Ollama within ${timeoutMs} ms.` : friendly(err),
    };
  }
}

async function hasModel(ollamaBase, model, timeoutMs = 2500) {
  const list = await tags(ollamaBase, timeoutMs);
  if (!list.available) return { ok: false, code: list.code || "not-running", error: list.error, models: [] };
  const wanted = String(model || "").trim();
  const match = (name) => {
    if (name === wanted) return true;
    // Ollama often lists "mistral:latest" without the tag.
    return !wanted.includes(":") && name === `${wanted}:latest`;
  };
  const installed = list.models.some(match);
  return { ok: installed, code: installed ? "ok" : "model-missing", models: list.models, details: list.details };
}

/** Load a model into memory without generating text. */
async function warmup(ollamaBase, model, prefs = {}, opts = {}) {
  const base = nativeBase(ollamaBase);
  const t = timeouts(prefs, opts);
  const name = String(model || "").trim();
  if (!name) return { ok: false, code: "model-missing", error: "No model name was given." };
  const check = await hasModel(base, name, t.probeMs);
  if (!check.ok) {
    return {
      ok: false,
      code: check.code,
      models: check.models,
      error: check.code === "not-running" ? "Ollama is not running on this PC." : `The model “${name}” is not installed on this PC.`,
    };
  }
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), t.loadMs);
  try {
    const res = await fetch(`${base}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: name, prompt: "", stream: false, keep_alive: keepAlive(prefs) }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (!res.ok || data.error) {
      const err = String(data.error || `HTTP ${res.status}`);
      const missing = res.status === 404 || /not found|does not exist/i.test(err);
      return { ok: false, code: missing ? "model-missing" : "load-failed", error: missing ? `The model “${name}” is not installed.` : err, models: check.models };
    }
    return {
      ok: true,
      model: name,
      code: "ok",
      ms: Date.now() - started,
      loadMs: data.load_duration ? Math.round(Number(data.load_duration) / 1e6) : Date.now() - started,
      keepAlive: keepAlive(prefs),
      detail: `Model “${name}” is loaded and ready.`,
    };
  } catch (err) {
    clearTimeout(timer);
    const aborted = err && err.name === "AbortError";
    return {
      ok: false,
      code: aborted ? "load-timeout" : "load-failed",
      error: aborted
        ? `The model “${name}” did not finish loading in ${Math.round(t.loadMs / 1000)} s. It may be too large for this PC or busy.`
        : friendly(err),
    };
  }
}

function register(controller, runId) {
  const id = runId || `run-${++runSeq}`;
  active.set(id, controller);
  return id;
}

function release(id) {
  active.delete(id);
}

/** Cancel one run by id, or every active run when no id is given. */
function cancel(runId) {
  let count = 0;
  for (const [id, controller] of active) {
    if (!runId || id === runId) {
      try {
        controller.abort();
        count += 1;
      } catch {
        /* already closed */
      }
    }
  }
  return { ok: true, cancelled: count };
}

function activeCount() {
  return active.size;
}

function classifyFetchError(err, timedOut, { model = "", phase = "" } = {}) {
  if (timedOut === "load-timeout") {
    return {
      code: "load-timeout",
      error: `The model “${model}” did not finish loading in time, so the request timed out. It may still be loading.`,
    };
  }
  if (timedOut === "first-token-timeout") {
    return {
      code: "first-token-timeout",
      error: `The model “${model}” loaded but did not start answering in time (first token timed out).`,
    };
  }
  if (timedOut === "generation-timeout" || timedOut === "total-timeout") {
    return {
      code: timedOut === "total-timeout" ? "total-timeout" : "generation-timeout",
      error: timedOut === "total-timeout"
        ? `The model “${model}” took longer than the total time limit, so the request timed out.`
        : `The model “${model}” stopped sending words for too long, so the request timed out.`,
    };
  }
  if (err && err.name === "AbortError") {
    return { code: "cancelled", error: "Cancelled." };
  }
  const msg = friendly(err);
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|Connection refused/i.test(msg) || phase === "connect") {
    return { code: "not-running", error: "The model server is not running on this PC." };
  }
  return { code: "generation-failed", error: msg || "The model request failed." };
}

function httpError(status, detail, model, providerLabel = "Ollama") {
  const text = String(detail || "").slice(0, 240);
  if (status === 404 || /not found|does not exist|try pulling/i.test(text)) {
    return { code: "model-missing", error: `HTTP 404: the model “${model}” was not found on ${providerLabel}. ${text}`.trim() };
  }
  return { code: "http-error", error: `${providerLabel} returned HTTP ${status}${text ? `: ${text}` : ""}` };
}

/** Stream a chat answer from Ollama's native API. */
async function streamOllama({ base, model, messages, temperature, maxTokens, prefs, timeouts: t, keepAlive: ka, onDelta, onReset, runId, signal }) {
  const url = `${nativeBase(base)}/api/chat`;
  const controller = new AbortController();
  const id = register(controller, runId);
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  const started = Date.now();
  let timedOut = "";
  let timer = null;
  const arm = (ms, code) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = code;
      controller.abort();
    }, ms);
  };
  const cleanup = () => {
    clearTimeout(timer);
    release(id);
  };
  try {
    arm(t.loadMs, "load-timeout");
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          keep_alive: ka,
          options: { temperature, num_predict: maxTokens },
        }),
        signal: controller.signal,
      });
    } catch (err) {
      cleanup();
      return { ok: false, ...classifyFetchError(err, timedOut, { model, phase: "connect" }) };
    }
    const loadMs = Date.now() - started;
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      cleanup();
      return { ok: false, ...httpError(res.status, detail, model) };
    }
    if (!res.body) {
      cleanup();
      return { ok: false, code: "empty", error: `The model “${model}” returned an empty answer.` };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    let firstTokenMs = 0;
    let meta = {};
    let emitted = false;
    arm(t.firstTokenMs, "first-token-timeout");
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (Date.now() - started > t.totalMs) {
          timedOut = "total-timeout";
          controller.abort();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          let row;
          try {
            row = JSON.parse(line);
          } catch {
            continue;
          }
          if (row.error) {
            cleanup();
            return { ok: false, ...httpError(/not found|does not exist/i.test(row.error) ? 404 : 500, row.error, model) };
          }
          const delta = row.message?.content || "";
          if (delta) {
            if (!emitted) {
              emitted = true;
              firstTokenMs = Date.now() - started;
              arm(t.idleMs, "generation-timeout");
            }
            text += delta;
            if (onDelta) {
              try {
                onDelta(delta);
              } catch {
                /* a listener error must not stop generation */
              }
            }
          }
          if (row.done) meta = row;
        }
      }
    } catch (err) {
      cleanup();
      if (emitted && text && !timedOut && !controller.signal.aborted) {
        // Keep the partial answer only when the connection dropped cleanly? No: report the real error.
      }
      if (emitted && onReset) {
        try {
          onReset();
        } catch {
          /* ignore */
        }
      }
      return { ok: false, ...classifyFetchError(err, timedOut, { model }) };
    }
    cleanup();
    if (!text.trim()) {
      if (timedOut) return { ok: false, ...classifyFetchError(null, timedOut, { model }) };
      return { ok: false, code: "empty", error: `The model “${model}” returned an empty answer.` };
    }
    const usage =
      Number(meta.eval_count || 0) + Number(meta.prompt_eval_count || 0) ||
      Math.ceil((JSON.stringify(messages).length + text.length) / 4);
    return {
      ok: true,
      text: text.trim(),
      model,
      loadMs,
      firstTokenMs: firstTokenMs || Date.now() - started,
      generationMs: Math.max(0, Date.now() - started - (firstTokenMs || 0)),
      usage,
      ms: Date.now() - started,
      doneReason: meta.done_reason || "",
    };
  } finally {
    cleanup();
  }
}

/** Stream a chat answer from an OpenAI-compatible server (llama.cpp or cloud). */
async function streamOpenAI({ base, model, key, local, messages, temperature, maxTokens, prefs, timeouts: t, onDelta, onReset, runId, signal }) {
  const url = `${String(base).replace(/\/+$/, "")}/chat/completions`;
  const controller = new AbortController();
  const id = register(controller, runId);
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  const started = Date.now();
  let timedOut = "";
  let timer = null;
  const arm = (ms, code) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = code;
      controller.abort();
    }, ms);
  };
  const cleanup = () => {
    clearTimeout(timer);
    release(id);
  };
  const label = local ? "The local model server" : "The cloud model";
  try {
    arm(local ? t.loadMs : Math.min(t.firstTokenMs, 20000), "load-timeout");
    const headers = { "Content-Type": "application/json" };
    if (key) headers.Authorization = `Bearer ${key}`;
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          stream: true,
        }),
      });
    } catch (err) {
      cleanup();
      return { ok: false, ...classifyFetchError(err, timedOut, { model, phase: "connect" }) };
    }
    const headersMs = Date.now() - started;
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      cleanup();
      return { ok: false, ...httpError(res.status, detail, model, label) };
    }
    const type = String(res.headers.get("content-type") || "");
    // A few servers ignore stream:true and return JSON. Accept that too.
    if (/application\/json/i.test(type) || !res.body) {
      const data = await res.json().catch(() => null);
      cleanup();
      const text = String(data?.choices?.[0]?.message?.content || "").trim();
      if (!text) return { ok: false, code: "empty", error: `${label} returned an empty answer.` };
      if (onDelta) {
        try {
          onDelta(text);
        } catch {
          /* ignore */
        }
      }
      return {
        ok: true,
        text,
        model,
        loadMs: headersMs,
        firstTokenMs: Date.now() - started,
        generationMs: 0,
        usage: Number(data?.usage?.total_tokens) || Math.ceil(text.length / 4),
        ms: Date.now() - started,
      };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    let firstTokenMs = 0;
    let emitted = false;
    let usage = 0;
    let finished = false;
    arm(t.firstTokenMs, "first-token-timeout");
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (Date.now() - started > t.totalMs) {
          timedOut = "total-timeout";
          controller.abort();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || line.startsWith(":")) continue;
          const payload = line.startsWith("data:") ? line.slice(5).trim() : line;
          if (payload === "[DONE]") {
            finished = true;
            continue;
          }
          let row;
          try {
            row = JSON.parse(payload);
          } catch {
            continue;
          }
          if (row.error) {
            cleanup();
            const msg = typeof row.error === "string" ? row.error : row.error.message || JSON.stringify(row.error);
            return { ok: false, ...httpError(/not found|does not exist/i.test(msg) ? 404 : 500, msg, model, label) };
          }
          if (row.usage?.total_tokens) usage = Number(row.usage.total_tokens);
          const delta = row.choices?.[0]?.delta?.content ?? row.choices?.[0]?.text ?? "";
          if (delta) {
            if (!emitted) {
              emitted = true;
              firstTokenMs = Date.now() - started;
              arm(t.idleMs, "generation-timeout");
            }
            text += delta;
            if (onDelta) {
              try {
                onDelta(delta);
              } catch {
                /* ignore */
              }
            }
          }
        }
        if (finished) break;
      }
    } catch (err) {
      cleanup();
      if (emitted && onReset) {
        try {
          onReset();
        } catch {
          /* ignore */
        }
      }
      return { ok: false, ...classifyFetchError(err, timedOut, { model }) };
    }
    cleanup();
    if (!text.trim()) {
      if (timedOut) return { ok: false, ...classifyFetchError(null, timedOut, { model }) };
      return { ok: false, code: "empty", error: `${label} returned an empty answer.` };
    }
    return {
      ok: true,
      text: text.trim(),
      model,
      loadMs: headersMs,
      firstTokenMs: firstTokenMs || Date.now() - started,
      generationMs: Math.max(0, Date.now() - started - (firstTokenMs || 0)),
      usage: usage || Math.ceil((JSON.stringify(messages).length + text.length) / 4),
      ms: Date.now() - started,
    };
  } finally {
    cleanup();
  }
}

module.exports = {
  tags,
  hasModel,
  warmup,
  streamOllama,
  streamOpenAI,
  cancel,
  activeCount,
  timeouts,
  keepAlive,
  nativeBase,
  clampMs,
};
