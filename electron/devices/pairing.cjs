"use strict";

/**
 * Pairing link for the Dr Doom Android companion.
 *
 * The QR code holds a short-lived invitation only:
 *   - the PC address and gateway port,
 *   - a one-use pairing code,
 *   - the expiry time,
 *   - a random challenge for this invitation,
 *   - the PC device id (a public name, not a secret).
 *
 * It never holds a password, a private key or a token that grants access
 * after the invitation expires. Both devices keep their own long-term keys
 * after the first successful pairing.
 */

const SCHEME = "drdoom";
const VERSION = 2;
const MAX_AGE_MS = 10 * 60 * 1000;

function cleanHost(value) {
  return String(value || "").trim().replace(/[^0-9a-zA-Z.:\-]/g, "");
}

/** Build the text that is drawn as a QR code. */
function buildPayload({ host, port, code, expiresAt, challenge, pcDeviceId, pcName } = {}) {
  const h = cleanHost(host);
  const p = Number(port);
  const c = String(code || "").trim().toUpperCase();
  if (!h) return { ok: false, error: "This PC has no local network address." };
  if (!Number.isFinite(p) || p <= 0 || p > 65535) return { ok: false, error: "The gateway port is not valid." };
  if (!/^[A-Z0-9]{6,12}$/.test(c)) return { ok: false, error: "The pairing code is not valid." };
  const exp = Number(expiresAt);
  if (!Number.isFinite(exp) || exp <= Date.now()) return { ok: false, error: "The invitation has expired." };
  const ch = String(challenge || "").trim();
  const params = new URLSearchParams({
    v: String(VERSION),
    host: h,
    port: String(p),
    code: c,
    exp: String(Math.floor(exp)),
  });
  if (ch) params.set("ch", ch.slice(0, 64));
  if (pcDeviceId) params.set("pc", String(pcDeviceId).slice(0, 64));
  if (pcName) params.set("name", String(pcName).slice(0, 40));
  return {
    ok: true,
    text: `${SCHEME}://pair?${params.toString()}`,
    host: h,
    port: p,
    code: c,
    expiresAt: exp,
    challenge: ch,
    pcDeviceId: String(pcDeviceId || ""),
    pcName: String(pcName || ""),
    shortSecret: true,
  };
}

/** Read a scanned or pasted pairing link. Rejects an expired invitation. */
function parsePayload(text, now = Date.now()) {
  const raw = String(text || "").trim();
  if (!raw) return { ok: false, error: "The pairing link is empty." };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "This is not a Dr Doom pairing link." };
  }
  if (url.protocol !== `${SCHEME}:`) return { ok: false, error: "This QR code is not from Dr Doom." };
  if (!/^\/?pair$/i.test(url.pathname || "") && url.hostname !== "pair") {
    return { ok: false, error: "This Dr Doom link is not a pairing link." };
  }
  const q = url.searchParams;
  const version = Number(q.get("v"));
  if (version !== VERSION) return { ok: false, error: `This pairing link is version ${q.get("v") || "?"}. This app needs version ${VERSION}.` };
  const host = cleanHost(q.get("host"));
  const port = Number(q.get("port"));
  const code = String(q.get("code") || "").trim().toUpperCase();
  const exp = Number(q.get("exp"));
  if (!host) return { ok: false, error: "The pairing link has no PC address." };
  if (!Number.isFinite(port) || port <= 0) return { ok: false, error: "The pairing link has no port." };
  if (!/^[A-Z0-9]{6,12}$/.test(code)) return { ok: false, error: "The pairing link has no valid code." };
  if (!Number.isFinite(exp)) return { ok: false, error: "The pairing link has no expiry time." };
  if (exp <= now) return { ok: false, error: "This pairing invitation has expired. Make a new one on the PC." };
  if (exp - now > MAX_AGE_MS) return { ok: false, error: "This invitation has an invalid expiry time." };
  return {
    ok: true,
    host,
    port,
    code,
    expiresAt: exp,
    challenge: String(q.get("ch") || "").slice(0, 64),
    pcDeviceId: String(q.get("pc") || "").slice(0, 64),
    pcName: String(q.get("name") || "").slice(0, 40),
  };
}

module.exports = { buildPayload, parsePayload, SCHEME, VERSION, MAX_AGE_MS };
