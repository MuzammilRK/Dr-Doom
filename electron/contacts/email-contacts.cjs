"use strict";

/**
 * Victor Contact Intelligence: saved people and their email addresses.
 *
 * One contact can hold several email addresses. Each address has its own
 * label ("work", "college", "personal"). A contact also keeps an
 * organisation, a relationship, a preferred tone and user-approved notes.
 *
 * Rules:
 *  - An existing address is never overwritten without confirmation.
 *  - A duplicate name is reported with the matching contacts, not guessed.
 *  - Only contacts the user saved are shared with the paired phone.
 */

const TONES = ["formal", "professional", "academic", "personal", "casual"];
const MAX_CONTACTS = 500;

function norm(value) {
  return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function validEmail(value) {
  const email = String(value || "").trim();
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email) ? email : "";
}

function storeKey(userId) {
  return String(userId || "local");
}

function list(store, userId) {
  const all = store.data.emailContacts || (store.data.emailContacts = {});
  const rows = all[storeKey(userId)];
  return Array.isArray(rows) ? rows : [];
}

function saveList(store, userId, rows) {
  const all = store.data.emailContacts || (store.data.emailContacts = {});
  all[storeKey(userId)] = rows.slice(0, MAX_CONTACTS);
  store.save();
}

function publicContact(c) {
  return {
    id: c.id,
    name: c.name,
    displayName: c.displayName || c.name,
    emails: (c.emails || []).map((e) => ({ address: e.address, label: e.label || "" })),
    phones: [...(c.phones || [])],
    org: c.org || "",
    relationship: c.relationship || "",
    preferredAccount: c.preferredAccount || "",
    tone: TONES.includes(c.tone) ? c.tone : "",
    notes: c.notes || "",
    updatedAt: c.updatedAt || "",
  };
}

function defaultToneFor(relationship, org) {
  const r = norm(relationship);
  if (/professor|prof|teacher|dean|faculty|lecturer/.test(r)) return "academic";
  if (/colleague|manager|boss|client|hr|office|work/.test(r)) return "professional";
  if (/friend|family|brother|sister|mother|father|mom|dad/.test(r)) return "personal";
  if (org && /university|college|institute|school/.test(norm(org))) return "academic";
  return "";
}

function add(store, userId, input = {}) {
  const name = String(input.name || "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (name.length < 2) return { ok: false, error: "Say the person's name." };
  const email = validEmail(input.email);
  if (!email) return { ok: false, error: "Add a valid email address, for example name@example.com." };
  const rows = list(store, userId);
  const wanted = norm(name);
  const sameName = rows.filter((c) => norm(c.name) === wanted || norm(c.displayName) === wanted);
  if (!input.confirmDuplicate && sameName.length) {
    return {
      ok: false,
      reason: "duplicate-name",
      options: sameName.map(publicContact),
      error: `You already have ${sameName.length} contact${sameName.length > 1 ? "s" : ""} called ${name}. Say “confirm” to add another, or update the existing one.`,
    };
  }
  const conflict = rows.find((c) => (c.emails || []).some((e) => norm(e.address) === norm(email)));
  if (conflict && conflict.name !== name) {
    return {
      ok: false,
      reason: "email-in-use",
      contact: publicContact(conflict),
      error: `${email} is already saved under ${conflict.name}. Say “confirm” to use it for ${name} as well.`,
    };
  }
  const contact = {
    id: `ec-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    name,
    displayName: String(input.displayName || name).slice(0, 80),
    emails: [{ address: email, label: String(input.label || "primary").slice(0, 20) }],
    phones: (Array.isArray(input.phones) ? input.phones : []).map((p) => String(p || "").trim()).filter(Boolean).slice(0, 5),
    org: String(input.org || "").trim().slice(0, 80),
    relationship: String(input.relationship || "").trim().slice(0, 40),
    preferredAccount: String(input.preferredAccount || "").trim().slice(0, 80),
    tone: TONES.includes(input.tone) ? input.tone : defaultToneFor(input.relationship, input.org),
    notes: String(input.notes || "").trim().slice(0, 300),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  rows.push(contact);
  saveList(store, userId, rows);
  return { ok: true, contact: publicContact(contact) };
}

function findById(rows, id) {
  return rows.find((c) => c.id === id) || null;
}

/** Look up contacts by name, display name, org or relationship. */
function find(store, userId, query) {
  const q = norm(query);
  const rows = list(store, userId);
  if (!q) return { ok: true, contacts: rows.map(publicContact) };
  const exact = rows.filter((c) => norm(c.name) === q || norm(c.displayName) === q);
  if (exact.length) return { ok: true, contacts: exact.map(publicContact), exact: true };
  const byOrg = rows.filter((c) => norm(c.org) === q);
  if (byOrg.length) return { ok: true, contacts: byOrg.map(publicContact), by: "org" };
  const byRel = rows.filter((c) => norm(c.relationship) === q);
  if (byRel.length) return { ok: true, contacts: byRel.map(publicContact), by: "relationship" };
  const part = rows.filter((c) => {
    const hay = `${norm(c.name)} ${norm(c.displayName)} ${norm(c.org)} ${norm(c.relationship)}`;
    return hay.includes(q) || q.split(" ").some((w) => w.length > 2 && hay.includes(w));
  });
  return { ok: true, contacts: part.map(publicContact), partial: true };
}

/**
 * Resolve a name to exactly one contact that has an email address.
 * Returns { ok, contact, address } or { ok:false, options }.
 */
function resolveRecipient(store, userId, name) {
  const raw = String(name || "").trim().replace(/^(?:to|my|for)\s+/i, "");
  if (!raw) return { ok: false, reason: "empty", error: "Who should the email go to?" };
  if (validEmail(raw)) return { ok: true, contact: null, address: raw, unverified: true };
  const rows = list(store, userId);
  const byEmail = rows.find((c) => (c.emails || []).some((e) => norm(e.address) === norm(raw)));
  if (byEmail) {
    const email = byEmail.emails.find((e) => norm(e.address) === norm(raw));
    return { ok: true, contact: publicContact(byEmail), address: email.address };
  }
  const res = find(store, userId, raw);
  const withEmail = res.contacts.filter((c) => c.emails.length);
  if (withEmail.length === 1) return { ok: true, contact: withEmail[0], address: withEmail[0].emails[0].address };
  if (withEmail.length > 1) {
    return {
      ok: false,
      reason: "ambiguous",
      options: withEmail.map((c) => ({ id: c.id, name: c.name, org: c.org, relationship: c.relationship, emails: c.emails })),
      error: `I found ${withEmail.length} contacts for “${raw}”: ${withEmail.map((c) => c.name + (c.org ? ` (${c.org})` : "")).join(", ")}. Which one?`,
    };
  }
  return { ok: false, reason: "not-found", error: `I have no email address for “${raw}”. Save the contact first, for example: “Save ${raw} as a contact with email name@example.com”.` };
}

/**
 * Change or add an address.
 * Replacing the only address needs { confirm: true }, so nothing is lost by accident.
 */
function updateEmail(store, userId, { name, id, email, label, replace = false, confirm = false, previous } = {}) {
  const rows = list(store, userId);
  const contact = id ? findById(rows, id) : rows.find((c) => norm(c.name) === norm(name));
  if (!contact) return { ok: false, reason: "not-found", error: `I have no contact called “${name || id}”.` };
  const address = validEmail(email);
  if (!address) return { ok: false, error: "That email address is not valid." };
  const old = previous ? contact.emails.find((e) => norm(e.address) === norm(previous)) : contact.emails[0];
  const exists = contact.emails.some((e) => norm(e.address) === norm(address));
  if (exists) return { ok: true, contact: publicContact(contact), unchanged: true };
  if ((replace || !old) && old && !confirm) {
    return {
      ok: false,
      reason: "needs-confirm",
      current: old.address,
      error: `${contact.name} already has ${old.address}. Say “confirm” to replace it with ${address}, or say “add another email” to keep both.`,
    };
  }
  if (replace && old) old.address = address;
  else contact.emails.push({ address, label: String(label || "").slice(0, 20) });
  contact.updatedAt = new Date().toISOString();
  saveList(store, userId, rows);
  return { ok: true, contact: publicContact(contact) };
}

function update(store, userId, id, patch = {}) {
  const rows = list(store, userId);
  const contact = findById(rows, id);
  if (!contact) return { ok: false, error: "Contact not found." };
  for (const key of ["name", "displayName", "org", "relationship", "preferredAccount", "notes"]) {
    if (typeof patch[key] === "string") contact[key] = patch[key].trim().slice(0, key === "notes" ? 300 : 80);
  }
  if (typeof patch.tone === "string" && TONES.includes(patch.tone)) contact.tone = patch.tone;
  if (Array.isArray(patch.phones)) contact.phones = patch.phones.map(String).filter(Boolean).slice(0, 5);
  contact.updatedAt = new Date().toISOString();
  saveList(store, userId, rows);
  return { ok: true, contact: publicContact(contact) };
}

function remove(store, userId, idOrName) {
  const rows = list(store, userId);
  const hit = rows.find((c) => c.id === idOrName || norm(c.name) === norm(idOrName));
  if (!hit) return { ok: false, error: "Contact not found." };
  saveList(store, userId, rows.filter((c) => c !== hit));
  return { ok: true, removed: hit.name };
}

/** Safe copy for the paired phone. Only saved fields, no free-form secrets. */
function forSync(store, userId) {
  return list(store, userId).slice(0, 200).map(publicContact);
}

/** Learn the tone profile for one contact from the user's approved preference. */
function toneFor(contact) {
  if (!contact) return "professional";
  if (contact.tone && TONES.includes(contact.tone)) return contact.tone;
  return defaultToneFor(contact.relationship, contact.org) || "professional";
}

module.exports = {
  TONES,
  list,
  add,
  find,
  findById,
  resolveRecipient,
  updateEmail,
  update,
  remove,
  forSync,
  toneFor,
  defaultToneFor,
  validEmail,
  publicContact,
  _internal: { list, saveList },
};
