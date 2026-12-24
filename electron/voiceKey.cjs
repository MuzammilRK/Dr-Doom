/**
 * ElevenLabs API key vault.
 *
 * The key never goes to the renderer and is never logged. When Windows DPAPI
 * (Electron safeStorage) is available the key is encrypted on disk with
 * victor-eleven-key.dat in the app data folder. In a plain Node test run the
 * file is stored base64-encoded, so the tests can use a temporary folder.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

let baseDir = path.join(os.tmpdir(), "drdoom-voice-key");
let cachedKey = null;
let loaded = false;

function safeStorage() {
  try {
    const electron = require("electron");
    if (electron && electron.safeStorage && typeof electron.safeStorage.isEncryptionAvailable === "function") {
      return electron.safeStorage;
    }
  } catch {
    /* plain Node run (tests) */
  }
  return null;
}

function file() {
  return path.join(baseDir, "victor-eleven-key.dat");
}

/** Set the folder that holds the key file. Called once at app start. */
function setDir(dir) {
  if (!dir) return;
  if (baseDir !== dir) {
    baseDir = dir;
    cachedKey = null;
    loaded = false;
  }
}

function read() {
  if (loaded) return cachedKey;
  loaded = true;
  cachedKey = "";
  try {
    const f = file();
    if (!fs.existsSync(f)) return cachedKey;
    const raw = fs.readFileSync(f, "utf8").trim();
    if (raw.startsWith("enc:")) {
      const store = safeStorage();
      if (!store) return cachedKey;
      cachedKey = store.decryptString(Buffer.from(raw.slice(4), "base64"));
    } else if (raw.startsWith("plain:")) {
      cachedKey = Buffer.from(raw.slice(6), "base64").toString("utf8");
    }
    cachedKey = String(cachedKey || "").trim();
  } catch {
    cachedKey = "";
  }
  return cachedKey;
}

function save(rawKey) {
  const key = String(rawKey || "").trim();
  fs.mkdirSync(baseDir, { recursive: true });
  if (!key) return clear();
  const store = safeStorage();
  let payload;
  if (store && store.isEncryptionAvailable()) {
    payload = `enc:${store.encryptString(key).toString("base64")}`;
  } else {
    payload = `plain:${Buffer.from(key, "utf8").toString("base64")}`;
  }
  fs.writeFileSync(file(), payload, { encoding: "utf8", mode: 0o600 });
  cachedKey = key;
  loaded = true;
  return { ok: true, hasKey: true, protected: !!(store && store.isEncryptionAvailable()) };
}

function clear() {
  try {
    const f = file();
    if (fs.existsSync(f)) fs.unlinkSync(f);
  } catch {
    /* already gone */
  }
  cachedKey = "";
  loaded = true;
  return { ok: true, hasKey: false };
}

function load() {
  return read();
}

function has() {
  return !!read();
}

/** Safe label for logs and the UI. Never returns the full key. */
function mask(rawKey) {
  const key = String(rawKey === undefined ? read() : rawKey || "").trim();
  if (!key) return "";
  if (key.length <= 8) return `${key.slice(0, 2)}…`;
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

/** Reset the in-memory cache. Used by tests between cases. */
function resetForTests() {
  cachedKey = null;
  loaded = false;
}

module.exports = { setDir, save, clear, load, has, mask, file, resetForTests };
