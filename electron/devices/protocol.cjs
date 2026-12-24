/**
 * Victor device protocol cryptography.
 *
 * Pairing and reconnect use ECDH (P-256) to make a per-connection key, and
 * AES-256-GCM to encrypt every message after the handshake. The PC identity
 * key is pinned on the phone at pairing. See docs/DEVICE_PAIRING.md.
 */
const crypto = require("crypto");

const CURVE = "prime256v1";

function b64(buf) {
  return Buffer.from(buf).toString("base64");
}

function fromB64(text) {
  return Buffer.from(String(text || ""), "base64");
}

function sha256hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function hmacB64(key, text) {
  return crypto.createHmac("sha256", key).update(String(text)).digest("base64");
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** HKDF-SHA256 with a 32 byte output key. */
function kdf(shared, salt, info) {
  return Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.from(salt), Buffer.from(info), 32));
}

/** Long-term identity for a device (PC). Private key is a PEM string. */
function createIdentity(deviceId) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: CURVE });
  return {
    deviceId,
    publicKey: b64(publicKey.export({ type: "spki", format: "der" })),
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
}

function importPublic(spkiB64) {
  return crypto.createPublicKey({ key: fromB64(spkiB64), format: "der", type: "spki" });
}

function importPrivate(pkcs8Pem) {
  return crypto.createPrivateKey({ key: pkcs8Pem, format: "pem", type: "pkcs8" });
}

/** One-time ECDH key pair for a connection. */
function createEphemeral() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: CURVE });
  return {
    publicKey: b64(publicKey.export({ type: "spki", format: "der" })),
    privateKey,
  };
}

/** Shared secret from one private key and the peer SPKI public key. */
function sharedSecret(privateKey, peerPublicB64) {
  return crypto.diffieHellman({ privateKey, publicKey: importPublic(peerPublicB64) });
}

function sessionKey(shared, clientNonce, serverNonce) {
  return kdf(shared, `${clientNonce}.${serverNonce}`, "drdoom-session-v1");
}

function pskKey(code) {
  const clean = String(code || "").trim().toUpperCase();
  return kdf(Buffer.from(clean, "utf8"), "drdoom-pairing-v1", "psk");
}

function sign(privateKeyPem, text) {
  return crypto.sign("sha256", Buffer.from(String(text)), importPrivate(privateKeyPem)).toString("base64");
}

function verify(publicKeyB64, text, signatureB64) {
  try {
    return crypto.verify("sha256", Buffer.from(String(text)), importPublic(publicKeyB64), fromB64(signatureB64));
  } catch {
    return false;
  }
}

/** Encrypts one JSON object. Returns { n, d } (nonce, ciphertext+tag). */
function seal(key, value, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(String(aad), "utf8"));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { n: b64(iv), d: b64(Buffer.concat([body, tag])) };
}

/** Decrypts one { n, d } envelope. Throws if the tag or AAD is wrong. */
function open(key, envelope, aad) {
  const iv = fromB64(envelope && envelope.n);
  const raw = fromB64(envelope && envelope.d);
  if (iv.length !== 12 || raw.length < 17) throw new Error("Bad envelope.");
  const body = raw.subarray(0, raw.length - 16);
  const tag = raw.subarray(raw.length - 16);
  const opener = crypto.createDecipheriv("aes-256-gcm", key, iv);
  opener.setAAD(Buffer.from(String(aad), "utf8"));
  opener.setAuthTag(tag);
  const text = Buffer.concat([opener.update(body), opener.final()]).toString("utf8");
  return JSON.parse(text);
}

// Handshake transcripts. The Android client signs the same strings.
const pairRequestTranscript = (d) => `drdoom-pair-v1|${d.deviceId}|${d.deviceKey}|${d.ephemeralKey}|${d.nonce}`;
const pairAcceptTranscript = (d) =>
  `drdoom-pair-accept-v1|${d.deviceId}|${d.serverKey}|${d.serverEphemeral}|${d.serverNonce}|${d.sessionHash}`;
const authTranscript = (d) => `drdoom-auth-v1|${d.deviceId}|${d.ephemeralKey}|${d.nonce}`;
const authOkTranscript = (d) => `drdoom-auth-ok-v1|${d.deviceId}|${d.serverEphemeral}|${d.serverNonce}`;

module.exports = {
  b64,
  fromB64,
  sha256hex,
  hmacB64,
  safeEqual,
  kdf,
  createIdentity,
  createEphemeral,
  sharedSecret,
  sessionKey,
  pskKey,
  sign,
  verify,
  seal,
  open,
  pairRequestTranscript,
  pairAcceptTranscript,
  authTranscript,
  authOkTranscript,
};
