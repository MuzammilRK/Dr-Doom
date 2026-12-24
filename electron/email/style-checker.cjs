"use strict";

/**
 * Email writing-style check.
 *
 * Separate profiles are kept for each kind of email:
 *   formal      — offices, applications, official requests
 *   professional— colleagues, managers, clients
 *   academic    — professors, teachers, college staff
 *   personal    — friends and family
 *   casual      — short informal notes
 *
 * An email to a professor must not copy the style of a WhatsApp message. The
 * checker lists what is wrong; the composer may revise at most twice.
 */

const PROFILES = {
  formal: {
    greeting: /^(?:dear\s+(?:mr\.?|mrs\.?|ms\.?|dr\.?|professor|prof\.?)?\s*[A-Z][\w.'-]+|respected\s+\w+|to whom it may concern)/i,
    closing: /\b(?:yours sincerely|yours faithfully|yours truly|kind regards|sincerely|regards)\b/i,
    banned: /\b(?:hey|yeah|gonna|wanna|btw|ok|cool|lol|pls|thx|u|ur)\b/i,
    minWords: 35,
    maxWords: 240,
    signature: "Yours sincerely",
  },
  professional: {
    greeting: /^(?:dear|hi|hello)\s+[A-Z][\w.'-]+/i,
    closing: /\b(?:best regards|kind regards|regards|thanks|thank you|best)\b/i,
    banned: /\b(?:gonna|wanna|btw|lol|pls|thx)\b/i,
    minWords: 25,
    maxWords: 220,
    signature: "Best regards",
  },
  academic: {
    greeting: /^(?:dear|respected)\s+(?:(?:professor|prof\.?|dr\.?|sir|madam)\s+)?[A-Z]?[\w.'-]*/i,
    closing: /\b(?:sincerely|yours sincerely|yours faithfully|regards|thank you for your (?:time|consideration)|respectfully)\b/i,
    banned: /\b(?:hey|yeah|gonna|wanna|btw|ok|cool|lol|pls|thx)\b/i,
    minWords: 40,
    maxWords: 260,
    signature: "Yours sincerely",
  },
  personal: {
    greeting: /^(?:hi|hey|hello|dear)\s+\w+/i,
    closing: /\b(?:love|take care|cheers|see you|thanks|best|regards)\b/i,
    banned: null,
    minWords: 5,
    maxWords: 300,
    signature: "Take care",
  },
  casual: {
    greeting: /^(?:hi|hey|hello)\b/i,
    closing: /\b(?:cheers|thanks|see you|bye|take care)\b/i,
    banned: null,
    minWords: 3,
    maxWords: 160,
    signature: "Cheers",
  },
};

function profileFor(tone) {
  return PROFILES[tone] || PROFILES.professional;
}

function wordCount(text) {
  return String(text || "").split(/\s+/).filter(Boolean).length;
}

/**
 * Check one email draft.
 * Returns { passed, tone, issues, score }.
 */
function check({ subject, body, tone = "professional", intent = "" } = {}) {
  const text = String(body || "").replace(/\r/g, "").trim();
  const prof = profileFor(tone);
  const issues = [];
  if (!text) return { passed: false, tone, issues: ["The email body is empty."], score: 0 };
  if (!String(subject || "").trim()) issues.push("The subject is empty.");
  if (!prof.greeting.test(text)) issues.push(`The email should start with a ${tone} greeting.`);
  if (!prof.closing.test(text)) issues.push(`The email should end with a closing such as “${prof.signature}”.`);
  if (prof.banned && prof.banned.test(text)) issues.push(`Some wording is too casual for a ${tone} email.`);
  const words = wordCount(text);
  if (words < prof.minWords) issues.push(`The email is short for ${tone} writing (${words} words).`);
  if (words > prof.maxWords) issues.push(`The email is long (${words} words).`);
  if (!/\p{L}/u.test(text)) issues.push("The email has no readable words.");

  if (intent) {
    const terms = String(intent)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3);
    const lower = text.toLowerCase();
    const missing = terms.filter((w) => !lower.includes(w.replace(/(?:ing|ed|s)$/, "")));
    if (terms.length >= 3 && missing.length > terms.length * 0.6) {
      issues.push("The draft may not keep the meaning of your request.");
    }
  }
  const score = Math.max(0, Math.round((1 - issues.length * 0.2) * 10) / 10);
  return { passed: issues.length === 0, tone, issues, score };
}

module.exports = { check, profileFor, wordCount, PROFILES };
