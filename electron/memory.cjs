/**
 * Approved memory and writing-style profile.
 *
 * Every entry is written because the user said so, or because the user
 * approved a correction. The user can list and delete entries. When the
 * "Remember my preferences" setting is off, nothing is saved here.
 */
const MAX_FACTS = 200;
const MAX_SAMPLES = 40;
const KINDS = ["preference", "fact", "style", "correction"];

function id(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
}

function memoryEnabled(store, userId) {
  try {
    return store.profile(userId).prefs.memory !== false;
  } catch {
    return true;
  }
}

function bucket(store, userId) {
  if (!store.data.memory) store.data.memory = {};
  const key = userId || "local";
  if (!store.data.memory[key]) {
    store.data.memory[key] = { facts: [], samples: [], summaries: [], style: null };
  }
  const b = store.data.memory[key];
  b.facts = Array.isArray(b.facts) ? b.facts : [];
  b.samples = Array.isArray(b.samples) ? b.samples : [];
  b.summaries = Array.isArray(b.summaries) ? b.summaries : [];
  if (!b.style) b.style = analyzeStyle(b.samples);
  return b;
}

function normalize(text) {
  return String(text || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function round(n) {
  return Math.round(n * 10) / 10;
}

function unique(list) {
  return [...new Set(list)];
}

/** Measure the style of approved writing samples. Pure function. */
function analyzeStyle(samples) {
  const texts = (samples || [])
    .map((s) => String(s && typeof s === "object" ? s.text : s || "").trim())
    .filter(Boolean);
  const empty = {
    samples: 0,
    avgWords: 0,
    avgChars: 0,
    contractions: false,
    emoji: false,
    exclamation: false,
    question: false,
    greetings: [],
    closings: [],
    tone: "neutral",
    lowercaseStart: false,
  };
  if (!texts.length) return empty;

  const lower = texts.map((t) => t.toLowerCase());
  const wordCounts = texts.map((t) => t.split(/\s+/).filter(Boolean).length);
  const avgWords = round(wordCounts.reduce((a, b) => a + b, 0) / texts.length);
  const avgChars = round(texts.reduce((a, b) => a + b.length, 0) / texts.length);
  const contractions = lower.some((t) =>
    /\b(i'm|i've|i'll|i'd|don't|doesn't|didn't|can't|won't|isn't|aren't|it's|that's|we're|you're|let's|there's)\b/.test(t),
  );
  const emoji = texts.some((t) => /\p{Extended_Pictographic}/u.test(t));
  const exclamation = texts.some((t) => t.includes("!"));
  const question = texts.some((t) => t.includes("?"));
  const greetingWords = ["hi", "hello", "hey", "dear", "namaste", "good morning", "good afternoon", "good evening"];
  const closingWords = ["thanks", "thank you", "regards", "best wishes", "cheers", "take care", "talk soon", "bye", "love"];
  const greetings = unique(greetingWords.filter((g) => lower.some((t) => t.startsWith(g))));
  const closings = unique(closingWords.filter((g) => lower.some((t) => t.endsWith(g) || t.endsWith(`${g}!`) || t.includes(`${g} `))));
  const formalHits = lower.filter((t) =>
    /\b(regards|dear|kindly|please find|sincerely|would like|looking forward)\b/.test(t),
  ).length;
  const casualHits = lower.filter((t) => /\b(hey|yeah|yep|cool|gonna|wanna|thanks|ok|okay)\b/.test(t)).length;
  const tone = formalHits / texts.length >= 0.4 ? "formal" : casualHits / texts.length >= 0.4 ? "casual" : "neutral";
  const lowercaseStart = texts.filter((t) => /^[a-z]/.test(t)).length / texts.length >= 0.5;

  return {
    samples: texts.length,
    avgWords,
    avgChars,
    contractions,
    emoji,
    exclamation,
    question,
    greetings,
    closings,
    tone,
    lowercaseStart,
  };
}

/** A short style description for a model prompt. Empty when there is no data. */
function styleGuide(style) {
  if (!style || !style.samples) return "";
  const lines = [`Learned writing style from ${style.samples} approved sample${style.samples > 1 ? "s" : ""}:`];
  lines.push(`- Tone: ${style.tone}.`);
  lines.push(`- Typical length: about ${style.avgWords} words per message.`);
  lines.push(`- Contractions: ${style.contractions ? "yes" : "no"}.`);
  lines.push(`- Emoji: ${style.emoji ? "used sometimes" : "not used"}.`);
  lines.push(`- Exclamation marks: ${style.exclamation ? "yes" : "rare"}. Questions: ${style.question ? "yes" : "rare"}.`);
  if (style.greetings.length) lines.push(`- Greetings: ${style.greetings.join(", ")}.`);
  if (style.closings.length) lines.push(`- Closings: ${style.closings.join(", ")}.`);
  lines.push(`- Capitalisation: ${style.lowercaseStart ? "often starts in lower case" : "starts with a capital letter"}.`);
  return lines.join("\n");
}

function add(store, userId, input = {}) {
  if (!memoryEnabled(store, userId)) {
    return { ok: false, error: "Memory is turned off in Settings. Turn it on to save this." };
  }
  const text = String(input.text || "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (text.length < 2) return { ok: false, error: "The memory text is too short." };
  const b = bucket(store, userId);
  if (b.facts.some((f) => normalize(f.text) === normalize(text))) {
    return b.facts.find((f) => normalize(f.text) === normalize(text));
  }
  const kind = KINDS.includes(input.kind) ? input.kind : "preference";
  const item = {
    id: id("mem"),
    text,
    kind,
    source: String(input.source || "user").slice(0, 40),
    createdAt: new Date().toISOString(),
  };
  b.facts.unshift(item);
  b.facts = b.facts.slice(0, MAX_FACTS);
  b.updatedAt = item.createdAt;
  store.save();
  return item;
}

function remove(store, userId, factId) {
  const b = bucket(store, userId);
  const before = b.facts.length;
  b.facts = b.facts.filter((f) => f.id !== factId);
  if (b.facts.length !== before) {
    b.updatedAt = new Date().toISOString();
    store.save();
    return true;
  }
  return false;
}

function clear(store, userId) {
  const key = userId || "local";
  if (!store.data.memory) store.data.memory = {};
  store.data.memory[key] = { facts: [], samples: [], summaries: [], style: analyzeStyle([]) };
  store.save();
  return true;
}

function addSample(store, userId, text) {
  if (!memoryEnabled(store, userId)) {
    return { ok: false, error: "Memory is turned off in Settings. Turn it on to save this sample." };
  }
  const clean = String(text || "").trim().slice(0, 2000);
  if (clean.length < 4) return { ok: false, error: "Add a longer writing sample." };
  const b = bucket(store, userId);
  if (!b.samples.some((s) => normalize(s.text) === normalize(clean))) {
    b.samples.unshift({ id: id("wr"), text: clean, createdAt: new Date().toISOString() });
    b.samples = b.samples.slice(0, MAX_SAMPLES);
  }
  b.style = analyzeStyle(b.samples);
  b.updatedAt = new Date().toISOString();
  store.save();
  return { ok: true, style: b.style };
}

function addSummary(store, userId, text) {
  if (!memoryEnabled(store, userId)) return false;
  const clean = String(text || "").trim().slice(0, 800);
  if (!clean) return false;
  const b = bucket(store, userId);
  b.summaries.unshift({ id: id("sum"), text: clean, createdAt: new Date().toISOString() });
  b.summaries = b.summaries.slice(0, 20);
  store.save();
  return true;
}

/** Prompt block with approved memories, summaries and style. */
function context(store, userId) {
  if (!memoryEnabled(store, userId)) return "";
  const b = bucket(store, userId);
  const parts = [];
  if (b.facts.length) {
    const lines = b.facts
      .slice(0, 40)
      .map((f) => `- (${f.kind}) ${f.text}`)
      .join("\n");
    parts.push(`Approved memories about the user (use them only when they help):\n${lines}`);
  }
  const guide = styleGuide(b.style);
  if (guide) parts.push(guide);
  if (b.summaries.length) {
    parts.push(
      "Earlier conversation summaries:\n" +
        b.summaries
          .slice(0, 5)
          .map((s) => `- ${s.text}`)
          .join("\n"),
    );
  }
  return parts.length ? `\n\n${parts.join("\n\n")}` : "";
}

function list(store, userId) {
  const b = bucket(store, userId);
  const rows = store.data.conversations && userId ? store.data.conversations[userId] : [];
  return {
    ok: true,
    memoryEnabled: memoryEnabled(store, userId),
    facts: b.facts,
    samples: b.samples,
    summaries: b.summaries,
    style: b.style || analyzeStyle(b.samples),
    styleGuide: styleGuide(b.style || analyzeStyle(b.samples)),
    conversationTurns: Array.isArray(rows) ? rows.length : 0,
  };
}

module.exports = {
  bucket,
  add,
  remove,
  clear,
  addSample,
  addSummary,
  context,
  list,
  analyzeStyle,
  styleGuide,
  memoryEnabled,
  MAX_FACTS,
};
