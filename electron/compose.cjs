/**
 * Personal message drafts and writing-style checks.
 *
 * Victor writes a draft in the user's approved writing style, checks style
 * and meaning separately, and shows the exact text for review. This module
 * never sends a message. Sending stays behind the approval gate and the
 * official WhatsApp handoff.
 */
const llm = require("./llm.cjs");
const memory = require("./memory.cjs");

const SMALL_WORDS = new Set([
  "the", "a", "an", "and", "or", "to", "for", "of", "in", "on", "at", "is", "are", "am", "was", "were", "be", "been",
  "it", "this", "that", "these", "those", "i", "i'll", "i'm", "im", "i've", "you", "your", "he", "she", "we", "they",
  "me", "my", "him", "her", "his", "them", "will", "would", "can", "could", "should", "do", "does", "did", "have",
  "has", "had", "with", "about", "from", "as", "by", "but", "if", "so", "then", "than", "there", "here", "please",
  "just", "very", "really", "some", "any", "not", "no", "yes", "say", "says", "tell", "him", "her", "them",
]);

function fallbackDraft(to, intent) {
  const name = String(to || "").trim() || "there";
  const what = String(intent || "").replace(/\s+/g, " ").trim().replace(/^that\s+/i, "");
  if (!what) return `Hi ${name},`;
  const body = what.charAt(0).toUpperCase() + what.slice(1);
  return `Hi ${name}, ${body}${/[.!?]$/.test(body) ? "" : "."}`;
}

function meaningTerms(intent) {
  return String(intent || "")
    .toLowerCase()
    .replace(/\b(?:i'm|i am|i'll|i will|i've|we're|we will|you're)\b/g, (m) => (m.includes("ll") || m.includes("will") ? "will" : " "))
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !SMALL_WORDS.has(w) && !/^\d+$/.test(w))
    .filter((w) => !["going", "gonna", "want", "wants", "like", "let", "know", "message", "text", "whatsapp"].includes(w));
}

/**
 * Pure style check. Meaning and style are separate results.
 * Returns { passed, stylePassed, meaningPreserved, score, issues, note }.
 */
function styleCheck(draft, style, intent) {
  const message = String(draft || "").replace(/\s+/g, " ").trim();
  const issues = [];
  if (!message) {
    return { passed: false, stylePassed: false, meaningPreserved: false, score: 0, issues: ["The draft is empty."], note: "" };
  }
  const lower = message.toLowerCase();
  const words = message.split(/\s+/).filter(Boolean).length;
  const terms = meaningTerms(intent);
  const present = terms.filter((t) => {
    const stem = t.replace(/(?:ing|ed|es|s)$/, "");
    return lower.includes(t) || (stem.length > 3 && lower.includes(stem)) || (t === "will" && /(?:'ll|will|going to)/.test(lower));
  });
  const meaningPreserved = terms.length === 0 || present.length >= Math.max(1, Math.ceil(terms.length * 0.5));

  if (!style || !style.samples) {
    if (words < 2) issues.push("The message is too short to be clear.");
    return {
      passed: issues.length === 0 && meaningPreserved,
      stylePassed: issues.length === 0,
      meaningPreserved,
      score: issues.length === 0 && meaningPreserved ? 1 : 0.5,
      issues,
      note: "No approved writing samples yet, so only clarity and meaning are checked.",
    };
  }

  if (style.avgWords) {
    const maxWords = Math.max(style.avgWords * 2.6 + 6, style.avgWords + 12);
    const minWords = Math.max(1, Math.round(style.avgWords * 0.15));
    if (words > maxWords) issues.push(`Length is ${words} words; your approved messages average about ${style.avgWords}.`);
    if (words < minWords) issues.push(`Length is ${words} words; your approved messages average about ${style.avgWords}.`);
  }
  const contraction = /\b\w+'(?:s|t|re|ve|ll|d|m)\b/i.test(message);
  if (style.contractions && !contraction) issues.push("You usually use contractions.");
  if (!style.contractions && contraction) issues.push("You usually write without contractions.");
  const glyph = /\p{Extended_Pictographic}/u.test(message);
  if (!style.emoji && glyph) issues.push("You usually do not use emoji.");
  if (style.emoji && !glyph) issues.push("You sometimes use emoji.");
  if (!style.exclamation && message.includes("!")) issues.push("You rarely use exclamation marks.");
  if (style.tone === "formal" && /\b(hey|yeah|cool|gonna|wanna)\b/i.test(message)) issues.push("Your approved messages use a formal tone.");
  if (style.tone === "casual" && /\b(dear|sincerely|kindly|regards|hereby)\b/i.test(message)) issues.push("Your approved messages use a casual tone.");
  if (style.greetings?.length && !style.greetings.some((g) => lower.startsWith(g))) {
    issues.push(`Your usual greeting is “${style.greetings[0]}”.`);
  }
  if (style.lowercaseStart && /^[A-Z]/.test(message)) issues.push("You often start messages in lower case.");
  if (!style.lowercaseStart && /^[a-z]/.test(message)) issues.push("You start messages with a capital letter.");
  if (!style.exclamation && /\b(?:asap|immediately|urgent)\b/i.test(message)) issues.push("Your tone is usually calm.");

  const stylePassed = issues.length === 0;
  const score = Math.max(0, Math.min(1, Math.round((stylePassed ? 1 : Math.max(0.1, 1 - issues.length * 0.2)) * 10) / 10));
  return {
    passed: stylePassed && meaningPreserved,
    stylePassed,
    meaningPreserved,
    score,
    issues,
    note: "",
  };
}

async function draft(store, userId, payload = {}, options = {}) {
  const to = String(payload.to || "").trim();
  const intent = String(payload.intent || payload.text || "").trim();
  if (!to || !intent) {
    return { ok: false, error: "Say who the message is for and what it should say." };
  }
  let style = "";
  try {
    const b = memory.bucket(store, userId);
    style = memory.styleGuide(b.style);
  } catch {
    style = "";
  }
  const messages = [
    {
      role: "system",
      content:
        "You write one short personal message for the user to review before sending. " +
        "Return only the message text. No quotes, no notes, no options. " +
        "Check that the message keeps the intended meaning exactly. " +
        (style ? `Match this approved writing style:\n${style}` : ""),
    },
    { role: "user", content: `Write a message to ${to}. It should say: ${intent}` },
  ];
  const chat = options.chat || llm.chat;
  let res = null;
  try {
    res = await chat(store, userId, messages, { temperature: 0.5, maxTokens: 220, ...options });
  } catch {
    res = null;
  }
  if (res && res.ok && res.text) {
    return {
      ok: true,
      to,
      message: res.text.trim(),
      provider: res.provider,
      model: res.model,
      styleUsed: !!style,
      sent: false,
      note: "Review this draft. Victor has not sent it.",
    };
  }
  return {
    ok: true,
    to,
    message: fallbackDraft(to, intent),
    provider: "template",
    styleUsed: !!style,
    sent: false,
    note: "No AI model answered, so this is a simple draft. Review it before sending.",
  };
}

/** Ask the model to fix style issues without changing the meaning. */
async function revise(store, userId, payload = {}, options = {}) {
  const to = String(payload.to || "").trim();
  const intent = String(payload.intent || "").trim();
  const message = String(payload.message || "").trim();
  const issues = Array.isArray(payload.issues) ? payload.issues : [];
  if (!message) return { ok: false, error: "There is no draft to revise." };
  let style = "";
  try {
    style = memory.styleGuide(payload.style || memory.bucket(store, userId).style);
  } catch {
    style = "";
  }
  const messages = [
    {
      role: "system",
      content:
        "Revise one short personal message so it matches the user's approved writing style. " +
        "Keep the meaning, facts and recipient exactly the same. Fix the listed issues only. " +
        "Return only the revised message text, with no quotes or notes. " +
        (style ? `\n${style}` : ""),
    },
    {
      role: "user",
      content: `Recipient: ${to}\nWhat it must say: ${intent}\nCurrent draft: ${message}\nIssues to fix:\n- ${issues.join("\n- ")}`,
    },
  ];
  const chat = options.chat || llm.chat;
  let res = null;
  try {
    res = await chat(store, userId, messages, { temperature: 0.4, maxTokens: 240, ...options });
  } catch {
    res = null;
  }
  if (!res || !res.ok || !res.text) return { ok: false, error: res?.error || "The revision model did not answer." };
  return {
    ok: true,
    message: String(res.text).trim().replace(/^["“]|["”]$/g, ""),
    provider: res.provider,
    model: res.model,
  };
}

module.exports = { draft, revise, fallbackDraft, styleCheck, meaningTerms };
