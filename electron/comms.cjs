/**
 * Communication Agent for WhatsApp.
 *
 * Contacts are authorised by the user and stored locally. Victor resolves the
 * exact contact (asking when names are duplicated), drafts the message in the
 * approved writing style, checks style and meaning, revises at most twice,
 * then shows the exact message for approval. Sending only happens after the
 * user approves. Victor opens the official WhatsApp link with the text ready
 * and never claims that it pressed send.
 */
const compose = require("./compose.cjs");
const memory = require("./memory.cjs");

const MAX_REVISIONS = 2;

function norm(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function digits(value) {
  return String(value || "").replace(/\D/g, "");
}

function getContacts(store, userId) {
  const key = userId || "local";
  if (!store.data.contacts || typeof store.data.contacts !== "object") store.data.contacts = {};
  if (!Array.isArray(store.data.contacts[key])) store.data.contacts[key] = [];
  return store.data.contacts[key];
}

function addContact(store, userId, input = {}) {
  const name = String(input.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const phone = digits(input.phone);
  if (name.length < 2) return { ok: false, error: "Add a contact name." };
  if (phone.length < 8 || phone.length > 15) return { ok: false, error: "Add a phone number with country code, for example 919876543210." };
  const aliases = Array.isArray(input.aliases)
    ? input.aliases.map((a) => String(a).trim()).filter(Boolean).slice(0, 10)
    : [];
  const list = getContacts(store, userId);
  const existing = list.find((c) => norm(c.name) === norm(name) && digits(c.phone) === phone);
  if (existing) return { ok: true, contact: existing, existed: true };
  const contact = {
    id: `ct-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    name,
    phone,
    aliases,
    createdAt: new Date().toISOString(),
  };
  list.push(contact);
  store.save();
  return { ok: true, contact };
}

function removeContact(store, userId, id) {
  const list = getContacts(store, userId);
  const before = list.length;
  store.data.contacts[userId || "local"] = list.filter((c) => c.id !== id);
  if (store.data.contacts[userId || "local"].length !== before) store.save();
  return { ok: true, removed: before - store.data.contacts[userId || "local"].length };
}

function resolveContact(store, userId, nameOrPhone) {
  const raw = String(nameOrPhone || "").trim();
  if (!raw) return { ok: false, reason: "empty", error: "Which contact?" };
  const list = getContacts(store, userId);
  const cleaned = raw.replace(/^(?:my|to|for)\s+/i, "").replace(/\s+(?:on|in|via)\s+whatsapp$/i, "").trim();
  const phone = digits(cleaned);
  if (phone.length >= 8 && /^[\d\s+\-()]+$/.test(cleaned)) {
    const byPhone = list.find((c) => digits(c.phone) === phone);
    if (byPhone) return { ok: true, contact: byPhone };
    return { ok: true, contact: { id: "", name: `+${phone}`, phone, aliases: [], unsaved: true } };
  }
  const wanted = norm(cleaned);
  if (!wanted) return { ok: false, reason: "empty", error: "Which contact?" };
  const exact = list.filter((c) => norm(c.name) === wanted || (c.aliases || []).some((a) => norm(a) === wanted));
  if (exact.length === 1) return { ok: true, contact: exact[0] };
  if (exact.length > 1) return { ok: false, reason: "ambiguous", options: exact, error: `More than one contact is called “${cleaned}”. Which one do you mean? ${exact.map((c) => `${c.name} (+${c.phone})`).join(", ")}` };
  const partial = list.filter((c) => {
    const n = norm(c.name);
    return n.startsWith(wanted) || n.includes(wanted) || wanted.includes(n) || (c.aliases || []).some((a) => norm(a).startsWith(wanted));
  });
  if (partial.length === 1) return { ok: true, contact: partial[0] };
  if (partial.length > 1) {
    return { ok: false, reason: "ambiguous", options: partial, error: `More than one contact matches “${cleaned}”: ${partial.map((c) => `${c.name} (+${c.phone})`).join(", ")}. Say the full name.` };
  }
  return {
    ok: false,
    reason: "not-found",
    error: `I could not find “${cleaned}” in your contacts. Add the contact with a phone number in Settings, or say the number with country code.`,
  };
}

function whatsappUrl(contact, text) {
  const phone = digits(contact?.phone);
  const encoded = encodeURIComponent(String(text || ""));
  if (phone) return `https://wa.me/${phone}${text ? `?text=${encoded}` : ""}`;
  return text ? `https://web.whatsapp.com/send?text=${encoded}` : "https://web.whatsapp.com/";
}

function buildPreview(result) {
  const check = result.styleCheck || { passed: true, stylePassed: true, meaningPreserved: true, issues: [], score: 1 };
  const lines = [
    "Victor — Message preparation",
    "",
    "Awaiting approval",
    "",
    `Recipient: ${result.contact?.name || result.to}${result.contact?.phone ? ` (+${result.contact.phone})` : ""}`,
    "",
    result.message,
    "",
    "Writing-style check",
    check.note ? check.note : check.stylePassed ? "Passed" : `Needs review: ${(check.issues || []).join(" ")}`,
    "Meaning check",
    check.meaningPreserved ? "Passed" : "Failed: the draft may not keep your meaning.",
    "Recipient verification",
    result.recipientVerified ? "Passed" : "Phone number needed",
    "Message approval",
    "Required",
  ];
  return lines.join("\n");
}

/** Draft one message with style checks and at most two revisions. Never sends. */
async function prepareMessage(store, userId, payload = {}, options = {}) {
  const contactArg = String(payload.contact || "").trim();
  const intent = String(payload.intent || payload.text || "").replace(/\s+/g, " ").trim();
  const app = /telegram/i.test(String(payload.app || "")) ? "telegram" : "whatsapp";
  if (!contactArg) return { ok: false, error: "Who is the message for?" };
  if (!intent) return { ok: false, error: "What should the message say?" };
  const resolved = resolveContact(store, userId, contactArg);
  if (!resolved.ok) return { ok: false, reason: resolved.reason, options: resolved.options, error: resolved.error };
  const contact = resolved.contact;
  const recipientVerified = !!digits(contact.phone);
  let style = null;
  try {
    style = memory.bucket(store, userId).style || memory.analyzeStyle([]);
  } catch {
    style = memory.analyzeStyle([]);
  }
  let res = await compose.draft(store, userId, { to: contact.name, intent }, options);
  if (!res.ok) return res;
  let message = String(res.message || "").trim();
  let check = compose.styleCheck(message, style, intent);
  let revisions = 0;
  const notes = [];
  while (!check.passed && revisions < MAX_REVISIONS && res.provider !== "template") {
    revisions += 1;
    const revised = await compose.revise(
      store,
      userId,
      { to: contact.name, intent, message, issues: check.issues, style },
      options,
    );
    if (!revised.ok || !revised.message || revised.message.trim() === message) break;
    const nextCheck = compose.styleCheck(revised.message.trim(), style, intent);
    // Keep the revision only when it does not lose the meaning.
    if (check.meaningPreserved && !nextCheck.meaningPreserved) {
      notes.push("A style revision would have changed the meaning, so it was not used.");
      break;
    }
    message = revised.message.trim();
    check = nextCheck;
    notes.push(`Revision ${revisions} applied for style.`);
  }
  const result = {
    ok: true,
    app,
    contact,
    to: contact.name,
    recipientVerified,
    message,
    styleCheck: check,
    revisions,
    notes,
    provider: res.provider,
    model: res.model,
    styleUsed: !!style?.samples,
    sent: false,
    approved: false,
    note: recipientVerified
      ? "Review this draft. Victor has not sent it."
      : "Add a phone number for this contact in Settings so Victor can open the exact chat.",
  };
  result.preview = buildPreview(result);
  return result;
}

module.exports = {
  getContacts,
  addContact,
  removeContact,
  resolveContact,
  whatsappUrl,
  prepareMessage,
  buildPreview,
  MAX_REVISIONS,
};
