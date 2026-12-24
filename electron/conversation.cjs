/**
 * Victor Conversation Engine.
 *
 * Keeps a per-user conversation history, adds approved memories and the
 * learned writing style to the prompt, and sends the recent turns to a real
 * LLM. Follow-up questions such as "What about his recent performance?" work
 * because the earlier turns are part of the request.
 *
 * History is stored only when "Remember my preferences" is on. When it is
 * off, the turns stay in memory for this app session and are never written
 * to disk.
 */
const persona = require("./persona.cjs");
const memory = require("./memory.cjs");
const llm = require("./llm.cjs");
const policy = require("./response/response-policy.cjs");

const MAX_PROMPT_TURNS = 12;
const MAX_STORED_TURNS = 400;
const ephemeral = new Map();

function memoryEnabled(store, userId) {
  try {
    return store.profile(userId).prefs.memory !== false;
  } catch {
    return true;
  }
}

function history(store, userId) {
  const key = userId || "local";
  if (memoryEnabled(store, userId)) {
    if (!store.data.conversations) store.data.conversations = {};
    if (!Array.isArray(store.data.conversations[key])) store.data.conversations[key] = [];
    return store.data.conversations[key];
  }
  if (!ephemeral.has(key)) ephemeral.set(key, []);
  return ephemeral.get(key);
}

function record(store, userId, role, text) {
  const rows = history(store, userId);
  rows.push({ role, text: String(text || ""), ts: new Date().toISOString() });
  if (rows.length > MAX_STORED_TURNS) rows.splice(0, rows.length - MAX_STORED_TURNS);
  if (!memoryEnabled(store, userId)) ephemeral.set(userId || "local", rows);
}

function clear(store, userId) {
  const key = userId || "local";
  if (store.data.conversations) delete store.data.conversations[key];
  ephemeral.delete(key);
  try {
    store.save();
  } catch {
    /* ignore a preview store */
  }
  return { ok: true };
}

/** Build the full chat request for one user message. Exported for tests. */
function buildMessages(store, userId, text, extraContext = "") {
  let prefs = {};
  try {
    prefs = store.profile(userId).prefs || {};
  } catch {
    prefs = {};
  }
  const rules = [
    "Use the conversation history above to understand follow-up questions, pronouns and topic changes.",
    "Never ask the user to repeat the topic when it is already in the history.",
    "Sound like a real person: contractions, natural wording, varied openings. Avoid stock phrases like “Certainly” or “As an AI”, and never repeat the last answer.",
    "Keep spoken answers short and clear: one to three sentences unless the user asks for detail. Use plain English.",
    "Show warmth and a little humour when it fits the user's mood.",
    prefs.responseStyle ? `The user prefers ${String(prefs.responseStyle).toLowerCase()} answers.` : "",
    prefs.callMe ? `The user's name is ${prefs.callMe}.` : "",
    prefs.language && String(prefs.language).toLowerCase() !== "english"
      ? `The user usually speaks ${prefs.language}.`
      : "",
    "If you are not sure about a fact, say so. Never claim that you did something that was not done.",
  ]
    .filter(Boolean)
    .join(" ");

  const memoryText = memory.context(store, userId);
  const extra = extraContext ? `\n\n${extraContext}` : "";
  const messages = [{ role: "system", content: persona.systemPrompt(rules) + memoryText + extra }];
  const rows = history(store, userId).slice(-MAX_PROMPT_TURNS);
  for (const row of rows) {
    messages.push({ role: row.role === "assistant" ? "assistant" : "user", content: String(row.text || "") });
  }
  messages.push({ role: "user", content: String(text || "").trim() });
  return messages;
}

/**
 * Ask the conversation model. Returns { ok, reply, meta }.
 * The caller decides what to do when ok is false.
 */
async function reply(store, userId, text, options = {}) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return { ok: false, reply: null, meta: { error: "No text was given." } };

  // An explicit request to remember something is saved at once.
  const rememberMatch = clean.match(/^(?:please\s+)?remember\s+(?:that\s+)?(.{3,400})$/i);
  if (rememberMatch) {
    if (!memoryEnabled(store, userId)) {
      return { ok: true, reply: "Memory is turned off in Settings. Turn it on and I will remember that.", meta: { provider: "memory", local: true, ms: 0 } };
    }
    const item = memory.add(store, userId, { text: rememberMatch[1], kind: "preference", source: "conversation" });
    if (item && item.ok === false) return { ok: true, reply: item.error, meta: { provider: "memory", local: true, ms: 0 } };
    return { ok: true, reply: "I will remember that.", meta: { provider: "memory", local: true, ms: 0 } };
  }

  const messages = buildMessages(store, userId, clean, String(options.extraContext || ""));
  const chat = options.chat || llm.chat;
  let res;
  try {
    res = await chat(store, userId, messages, { temperature: 0.7, ...options });
  } catch (err) {
    res = { ok: false, error: err instanceof Error ? err.message : String(err), attempts: [] };
  }
  if (!res || !res.ok || !String(res.text || "").trim()) {
    return { ok: false, reply: null, meta: res || { ok: false, error: "No model answered." } };
  }
  const answer = String(res.text).trim();
  // The model must not describe its own instructions. Clean the answer before
  // it is stored, spoken or shown.
  const safeAnswer = policy.sanitize(answer);
  if (!safeAnswer) {
    return { ok: false, reply: null, meta: { ...(res || {}), ok: false, error: "The answer only described internal instructions, so it was dropped." } };
  }
  record(store, userId, "user", clean);
  record(store, userId, "assistant", safeAnswer);
  try {
    const tokens = Number(res.usage) || Math.ceil((clean.length + safeAnswer.length) / 4);
    store.addUsage("tokens", tokens, { kind: "chat", provider: res.provider, model: res.model });
    store.save();
  } catch {
    /* usage reporting must never break a reply */
  }
  return {
    ok: true,
    reply: safeAnswer,
    meta: {
      provider: res.provider,
      model: res.model,
      local: !!res.local,
      ms: res.ms,
      usage: res.usage,
    },
  };
}

module.exports = { reply, buildMessages, clear, history, MAX_PROMPT_TURNS };
