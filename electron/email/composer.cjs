"use strict";

/**
 * Email Composer with personal writing profiles.
 *
 * 1. Resolve the recipient (one saved contact, or a typed address).
 * 2. Pick the writing profile for that person: academic, professional,
 *    formal, personal or casual. A WhatsApp style is never copied into an
 *    email to a professor.
 * 3. Write subject and body. A model is used when one is available; a plain
 *    template is used otherwise, and it says so.
 * 4. Check the draft. Revise at most twice. Keep the meaning.
 * 5. Show the exact recipient, subject and body. Nothing is sent here.
 *
 * Sending is a different state and belongs to provider-manager.cjs.
 */

const contacts = require("../contacts/email-contacts.cjs");
const style = require("./style-checker.cjs");

const MAX_REVISIONS = 2;

function firstName(name) {
  return String(name || "").trim().split(/\s+/).slice(-1)[0] || "there";
}

/** A plain draft that keeps the requested meaning. No invented facts. */
function templateDraft({ recipientName, tone, intent, senderName }) {
  const who = String(recipientName || "").trim();
  const say = String(intent || "").replace(/\s+/g, " ").replace(/^that\s+/i, "").trim();
  const body = say ? say.charAt(0).toUpperCase() + say.slice(1) : "";
  const sentence = body ? `${body}${/[.!?]$/.test(body) ? "" : "."}` : "";
  const sign = senderName ? `\n\n${style.profileFor(tone).signature},\n${senderName}` : `\n\n${style.profileFor(tone).signature}`;
  if (tone === "academic") {
    return {
      subject: `Regarding ${say.split(" ").slice(0, 6).join(" ") || "your class"}`,
      body: `Dear ${who ? `Professor ${who}` : "Professor"},\n\nI hope you are well. I am writing to let you know that ${sentence.toLowerCase()}\n\nThank you for your time and understanding.${sign}`,
    };
  }
  if (tone === "formal") {
    return {
      subject: `Regarding ${say.split(" ").slice(0, 6).join(" ") || "my request"}`,
      body: `Dear ${who || "Sir or Madam"},\n\nI am writing to inform you that ${sentence.toLowerCase()}\n\nThank you for your attention to this matter.${sign}`,
    };
  }
  if (tone === "personal" || tone === "casual") {
    return {
      subject: say.split(" ").slice(0, 7).join(" ") || "Quick note",
      body: `Hi ${who || "there"},\n\n${sentence}\n\nHope you are doing well.${sign}`,
    };
  }
  return {
    subject: say.split(" ").slice(0, 7).join(" ") || "Quick update",
    body: `Hi ${who || "there"},\n\n${sentence}\n\nThanks,${sign}`,
  };
}

function subjectFor(intent) {
  const words = String(intent || "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
  if (!words.length) return "Message";
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

async function draftWithModel(store, userId, { address, recipientName, tone, intent, subject }, options) {
  const chat = options.chat;
  if (typeof chat !== "function") return null;
  const prof = style.profileFor(tone);
  const messages = [
    {
      role: "system",
      content:
        `You write one email for the user to review. Tone: ${tone}. ` +
        "Return JSON only: {\"subject\":\"...\",\"body\":\"...\"}. " +
        `Start the body with a ${tone} greeting and end it with a closing such as “${prof.signature}”. ` +
        "Keep the exact facts and the meaning of the request. Do not invent dates, names or reasons. " +
        "Do not add notes, options or quotes outside the JSON.",
    },
    {
      role: "user",
      content: `To: ${recipientName || address}\nSubject idea: ${subject}\nWhat it must say: ${intent}`,
    },
  ];
  let res;
  try {
    res = await chat(store, userId, messages, { temperature: 0.4, maxTokens: 500, ...options });
  } catch {
    return null;
  }
  if (!res || !res.ok || !res.text) return null;
  const raw = String(res.text).trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.body === "string" && parsed.body.trim()) {
      return {
        subject: String(parsed.subject || subject || "").trim().slice(0, 160),
        body: parsed.body.trim(),
        provider: res.provider,
        model: res.model,
      };
    }
  } catch {
    /* fall back to the template */
  }
  return null;
}

/**
 * Build one email draft for review.
 * Returns { ok, state: "draft", to, subject, body, tone, checks, approval }.
 */
async function compose(store, userId, payload = {}, options = {}) {
  const intent = String(payload.intent || payload.text || "").replace(/\s+/g, " ").trim();
  if (!intent) return { ok: false, error: "What should the email say?" };
  const resolved = contacts.resolveRecipient(store, userId, payload.to);
  if (!resolved.ok) return { ok: false, reason: resolved.reason, options: resolved.options, error: resolved.error };

  const contact = resolved.contact;
  const tone = contacts.TONES.includes(payload.tone)
    ? payload.tone
    : contacts.toneFor(contact);
  const recipientName = contact ? contact.displayName || contact.name : "";
  const address = resolved.address;
  const subject = String(payload.subject || "").trim() || subjectFor(intent);
  const prefs = (() => {
    try {
      return store.profile(userId).prefs || {};
    } catch {
      return {};
    }
  })();
  const senderName = prefs.callMe || "";

  let draft = await draftWithModel(store, userId, { address, recipientName, tone, intent, subject }, options);
  const usedModel = !!draft;
  if (!draft) draft = { ...templateDraft({ recipientName, tone, intent, senderName }), provider: "template" };
  draft.subject = draft.subject || subject;

  let check = style.check({ subject: draft.subject, body: draft.body, tone, intent });
  let revisions = 0;
  const notes = [];
  while (!check.passed && revisions < MAX_REVISIONS && typeof options.chat === "function") {
    revisions += 1;
    const revised = await draftWithModel(
      store,
      userId,
      { address, recipientName, tone, intent, subject: `${draft.subject}. Fix these issues: ${check.issues.join(" ")}` },
      options,
    );
    if (!revised) break;
    const next = style.check({ subject: revised.subject, body: revised.body, tone, intent });
    if (check.issues.some((i) => /meaning/.test(i)) === false && next.issues.some((i) => /meaning/.test(i))) break;
    draft = { ...revised, provider: draft.provider };
    check = next;
    notes.push(`Revision ${revisions} applied for style.`);
  }

  return {
    ok: true,
    state: "draft",
    sent: false,
    to: { name: recipientName || address, address, verified: !!contact },
    subject: draft.subject,
    body: draft.body,
    tone,
    relationship: contact?.relationship || "",
    org: contact?.org || "",
    recipientVerified: !!contact,
    checks: { passed: check.passed, issues: check.issues, score: check.score, tone: check.tone },
    revisions,
    notes,
    provider: draft.provider || "template",
    model: draft.model || "",
    usedModel,
    approval: "required",
    note: contact
      ? "Review the exact recipient, subject and body. Victor has not sent this email."
      : "This address is not in your contacts. Check it before sending.",
  };
}

/** Plain text preview, the same shape as the message preview card. */
function preview(draft) {
  if (!draft || !draft.ok) return draft?.error || "No draft.";
  const lines = [
    "Victor — Email draft",
    "",
    `To: ${draft.to.name} <${draft.to.address}>`,
    `Subject: ${draft.subject}`,
    "",
    draft.body,
    "",
    `Writing-style check: ${draft.checks.passed ? "Passed" : draft.checks.issues.join(" ")}`,
    `Recipient verified: ${draft.recipientVerified ? "Yes" : "No"}`,
    "Sending approval: required",
  ];
  return lines.join("\n");
}

module.exports = { compose, preview, templateDraft, subjectFor, firstName, MAX_REVISIONS };
