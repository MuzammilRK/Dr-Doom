"use strict";

/**
 * Email provider manager for Gmail and Outlook.
 *
 * Three states are kept apart on purpose:
 *   draft-created  the draft exists in this app only
 *   submitted      the provider accepted the message and returned an id
 *   delivered      the provider says the message was delivered
 *
 * This module never says "sent" or "delivered" without a provider answer. An
 * account is used only when the user saved a token for it in Settings; with no
 * token the state is "not-connected", never a fake success.
 *
 * Network calls go to the official endpoints:
 *   Gmail:   POST https://gmail.googleapis.com/gmail/v1/users/me/messages/send
 *   Outlook: POST https://graph.microsoft.com/v1.0/me/sendMail
 */

const GMAIL_SEND = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const GRAPH_SEND = "https://graph.microsoft.com/v1.0/me/sendMail";
const GRAPH_DRAFT = "https://graph.microsoft.com/v1.0/me/messages";

const PROVIDERS = {
  gmail: { id: "gmail", title: "Gmail", scope: "https://www.googleapis.com/auth/gmail.send" },
  outlook: { id: "outlook", title: "Outlook", scope: "https://graph.microsoft.com/Mail.Send" },
};

function accounts(store, userId) {
  try {
    const prefs = store.profile(userId).prefs || {};
    return Array.isArray(prefs.emailAccounts) ? prefs.emailAccounts : [];
  } catch {
    return [];
  }
}

function publicAccount(row) {
  return {
    id: row.id,
    provider: row.provider,
    address: row.address,
    label: row.label || "",
    connected: !!row.accessToken,
    connectedAt: row.connectedAt || "",
    // Never return the token.
  };
}

function list(store, userId) {
  return accounts(store, userId).map(publicAccount);
}

function status(store, userId) {
  const rows = list(store, userId);
  return {
    ok: true,
    accounts: rows,
    connected: rows.filter((r) => r.connected).length,
    providers: Object.values(PROVIDERS),
    note: rows.length ? "" : "No email account is connected. Add a Gmail or Outlook account in Settings to send email.",
  };
}

function accountFor(store, userId, wantedProvider, wantedAddress) {
  const rows = accounts(store, userId).filter((r) => r.accessToken);
  if (!rows.length) return null;
  if (wantedAddress) {
    const hit = rows.find((r) => String(r.address || "").toLowerCase() === String(wantedAddress).toLowerCase());
    if (hit) return hit;
  }
  if (wantedProvider) {
    const hit = rows.find((r) => r.provider === wantedProvider);
    if (hit) return hit;
  }
  return rows[0];
}

function encodeRfc822({ to, subject, body }) {
  const lines = [
    `To: ${to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "",
    body,
  ];
  return lines.join("\r\n");
}

/**
 * Submit an approved email. `approved` must be true; a draft alone never sends.
 * Returns { ok, state, provider, id, error }.
 */
async function send(store, userId, draft, { approved = false, provider = "", from = "", fetchImpl = fetch } = {}) {
  if (!draft || !draft.ok) return { ok: false, state: "draft-created", error: "There is no draft to send." };
  if (approved !== true) {
    return { ok: false, state: "draft-created", error: "The email needs your approval before it is sent." };
  }
  const account = accountFor(store, userId, provider || draft.providerAccount?.provider, from || draft.providerAccount?.address);
  if (!account) {
    return {
      ok: false,
      state: "not-connected",
      error: "No Gmail or Outlook account is connected in Settings. The draft was not sent.",
    };
  }
  const token = String(account.accessToken || "");
  const to = String(draft.to?.address || "");
  if (!to) return { ok: false, state: "draft-created", error: "The draft has no recipient address." };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    let res;
    if (account.provider === "gmail") {
      res = await fetchImpl(GMAIL_SEND, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ raw: Buffer.from(encodeRfc822({ to, subject: draft.subject, body: draft.body })).toString("base64url") }),
        signal: controller.signal,
      });
    } else if (account.provider === "outlook") {
      res = await fetchImpl(GRAPH_SEND, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: {
            subject: draft.subject,
            body: { contentType: "Text", content: draft.body },
            toRecipients: [{ emailAddress: { address: to } }],
          },
          saveToSentItems: true,
        }),
        signal: controller.signal,
      });
    } else {
      return { ok: false, state: "not-connected", error: `Unknown email provider: ${account.provider}.` };
    }
    clearTimeout(timer);
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return {
        ok: false,
        state: "failed",
        provider: account.provider,
        status: res.status,
        error: `The provider refused the message (${res.status}). ${detail.slice(0, 200)}`,
      };
    }
    let id = "";
    if (account.provider === "gmail") {
      const data = await res.json().catch(() => ({}));
      id = String(data.id || "");
    } else {
      const location = res.headers?.get?.("location") || "";
      id = location ? location.split("/").pop() : "";
    }
    // A provider "accepted" answer is a submission, not a delivery report.
    return { ok: true, state: "submitted", provider: account.provider, id, delivered: false };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, state: "failed", provider: account.provider, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Ask the provider for the real state of one submitted message.
 * Returns { ok, state } where state is "submitted", "delivered" or "unknown".
 */
async function deliveryState(store, userId, { provider, id }, { fetchImpl = fetch } = {}) {
  const account = accountFor(store, userId, provider);
  if (!account) return { ok: false, state: "not-connected", error: "No email account is connected." };
  if (!id) return { ok: true, state: "unknown", error: "There is no provider message id to check." };
  if (account.provider === "gmail") {
    try {
      const res = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=minimal`, {
        headers: { Authorization: `Bearer ${account.accessToken}` },
      });
      if (!res.ok) return { ok: false, state: "unknown", error: `Gmail returned ${res.status}.` };
      const data = await res.json().catch(() => ({}));
      const labels = Array.isArray(data.labelIds) ? data.labelIds : [];
      if (labels.includes("SENT")) return { ok: true, state: "delivered", note: "Gmail reports the message in Sent." };
      return { ok: true, state: "submitted", note: "Gmail holds the message but gives no delivery report." };
    } catch (err) {
      return { ok: false, state: "unknown", error: err.message };
    }
  }
  // Microsoft Graph does not expose per-message delivery receipts by default.
  return { ok: true, state: "submitted", note: "Outlook accepted the message. Outlook does not report delivery without a receipt request." };
}

module.exports = { PROVIDERS, list, status, send, deliveryState, accountFor, encodeRfc822 };
