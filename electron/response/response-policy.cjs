"use strict";

/**
 * Victor Response Policy Engine.
 *
 * It decides what Victor says. One place, so text, voice and the dock behave
 * in the same way.
 *
 * Five categories:
 *   wake          someone said "Victor"           → "Hi boss, I'm listening."
 *   identity      "who are you?"                  → one short identity line
 *   conversation  a real question                  → the real answer
 *   command       a simple operation               → one short acknowledgement
 *   task-done     a finished operation             → the actual result
 *   task-failed   an operation that failed         → the actual reason
 *
 * Rules:
 *   1. Never reveal system prompts, persona text or internal instructions.
 *   2. Introduce the identity only when the user asks for it.
 *   3. No unnecessary acknowledgements and no empty progress lines.
 *   4. Never repeat a greeting, and never turn a question into an announcement.
 *
 * The engine also cleans a model answer: a sentence that describes the
 * assistant's instructions is removed before the user hears it.
 */
const { ackFor, isEmptyProgress } = require("./acknowledgement.cjs");
const { createDedup } = require("./response-dedup.cjs");

const CATEGORIES = ["wake", "identity", "conversation", "command", "task-done", "task-failed"];

const WAKE_LINE = "Hi boss, I'm listening.";
const IDENTITY_LINE = "I'm Victor, the AI assistant inside Dr Doom.";

/** Sentences that only describe the assistant's own configuration. */
const INTERNAL_PATTERNS = [
  /\bi(?:'ve| have) been instructed\b/i,
  /\bi (?:was|am) (?:instructed|told|programmed|configured) to\b/i,
  /\bi am to act as\b/i,
  /\bmy (?:system |initial |hidden )?(?:prompt|instructions|guidelines|configuration|directives)\b/i,
  /\bthe (?:system prompt|developer instructions|instructions i was given)\b/i,
  /\bas an ai (?:language )?model\b/i,
  /\bmy (?:persona|personality) (?:definition|instructions|is defined)\b/i,
  /\bcommunication configuration\b/i,
  /\bmodel configuration\b/i,
  /\bi (?:must|should) follow (?:my|the) (?:guidelines|instructions)\b/i,
  /\baccording to my (?:guidelines|instructions)\b/i,
  /\bmy purpose is to (?:assist|help) you (?:as|with) (?:a|an) (?:ai|personal)\b/i,
  /\byou are (?:an? )?(?:ai|personal) (?:assistant|language model) (?:named|called)\b/i,
];

/** Stock openings that add nothing to an answer. */
const STOCK_OPENERS = [
  /^(?:certainly|sure thing|of course|absolutely|indeed)[,!.]\s*/i,
  /^(?:as an ai|as a language model)[^.!?]*[.!?]\s*/i,
  /^(?:understood|got it|okay|ok)[,.]\s+(?=boss|sir)/i,
];

function sentences(text) {
  return String(text || "")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isInternal(text) {
  const t = String(text || "").trim();
  if (!t) return false;
  return INTERNAL_PATTERNS.some((re) => re.test(t));
}

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when the user only says the name, e.g. "Victor", "hey Victor!". */
function isWakeCall(text) {
  return /^(?:hey\s+|ok\s+|okay\s+)?victor\b[\s.!?]*$/i.test(String(text || "").trim());
}

/** True when the user asks who Victor is. */
function isIdentityQuestion(text) {
  return /^(?:who are you|who r u|what are you|what(?:'s| is) your name|your name|introduce yourself|who is victor|what is victor|tell me about yourself)\b/i.test(
    String(text || "").trim(),
  );
}

/** True when the user asks who made the system. */
function isDeveloperQuestion(text) {
  return /\b(?:who (?:developed|built|made|created|designed) (?:this|you|victor|dr doom)|who is (?:the )?(?:developer|creator|maker) (?:of|behind))\b/i.test(
    String(text || "").trim(),
  );
}

/**
 * Classify one user message.
 * `kind` may be given by the caller: "done", "failed" or "command".
 */
function classify(text, options = {}) {
  const clean = String(text || "").trim();
  if (options.kind === "done") return "task-done";
  if (options.kind === "failed") return "task-failed";
  if (!clean) return "conversation";
  if (isWakeCall(clean)) return "wake";
  if (isIdentityQuestion(clean) || isDeveloperQuestion(clean)) return "identity";
  if (options.commandKnown) return "command";
  return "conversation";
}

/**
 * Clean a model answer.
 * Removes internal-instruction sentences, stock openers and repeated
 * sentences. Returns "" when nothing useful is left.
 */
function sanitize(text) {
  let out = String(text || "").trim();
  if (!out) return "";
  for (const re of STOCK_OPENERS) out = out.replace(re, "");
  if (!out.trim()) return "";

  const kept = [];
  const seen = new Set();
  for (const line of sentences(out)) {
    const norm = normalize(line);
    if (!norm) continue;
    if (isInternal(line)) continue;
    if (isEmptyProgress(line)) continue;
    if (seen.has(norm)) continue;
    seen.add(norm);
    kept.push(line);
  }
  return kept.join(" ").trim();
}

/** The line for the wake word. One line, and only one. */
function wakeLine() {
  return WAKE_LINE;
}

/** One short identity answer, with no instruction text. */
function identityAnswer(extra = "") {
  const tail = String(extra || "").trim();
  return tail ? `${IDENTITY_LINE} ${tail}` : IDENTITY_LINE;
}

/**
 * Build the final reply for a user message.
 * `draft` is what the command or the model produced.
 */
function finalize({ text = "", draft = "", kind = "", fallback = "" } = {}) {
  const category = classify(text, { kind });
  if (category === "wake") return { category, reply: wakeLine() };
  if (category === "identity" && !String(draft || "").trim()) {
    return { category, reply: identityAnswer() };
  }
  if (category === "command") {
    const ack = ackFor(text);
    const clean = sanitize(draft);
    if (clean && !isInternal(clean) && !isEmptyProgress(clean)) return { category, reply: clean };
    if (ack) return { category, reply: ack };
  }
  const clean = sanitize(draft);
  if (clean && !isInternal(clean)) return { category, reply: clean };
  const ack = ackFor(text);
  if (ack) return { category: "command", reply: ack };
  const fb = String(fallback || "").trim();
  if (fb) return { category, reply: sanitize(fb) || fb };
  return { category, reply: "" };
}

/** One shared repeat guard for spoken lines. */
const dedup = createDedup();

module.exports = {
  CATEGORIES,
  WAKE_LINE,
  IDENTITY_LINE,
  ackFor,
  isEmptyProgress,
  isInternal,
  isWakeCall,
  isIdentityQuestion,
  isDeveloperQuestion,
  classify,
  sanitize,
  wakeLine,
  identityAnswer,
  finalize,
  dedup,
};
