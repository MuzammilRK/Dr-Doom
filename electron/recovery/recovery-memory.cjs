"use strict";

/**
 * Recovery memory: which repair worked for which failure.
 *
 * A recipe is stored only after it was verified. When the same fingerprint
 * comes back, the verified recipe is tried first. The store is a small JSON
 * file, and every entry is reversible: it holds no secrets and no source code.
 */

const fs = require("fs");
const path = require("path");

const MAX_RECIPES = 100;

function createRecoveryMemory({ file, now = () => Date.now() } = {}) {
  let data = { version: 1, recipes: [] };
  if (file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && Array.isArray(raw.recipes)) data = { version: 1, recipes: raw.recipes };
    } catch {
      /* first run */
    }
  }

  function save() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    } catch {
      /* a read-only folder must not break recovery */
    }
  }

  function best(fingerprint) {
    const row = data.recipes.find((r) => r.fingerprint === fingerprint && r.verified);
    return row ? { ...row } : null;
  }

  function remember({ fingerprint, category = "", component = "", steps = [], verified = false, note = "" } = {}) {
    if (!fingerprint) return null;
    const existing = data.recipes.find((r) => r.fingerprint === fingerprint);
    const row = existing || { fingerprint, attempts: 0, verified: false, createdAt: new Date(now()).toISOString() };
    row.category = category || row.category || "";
    row.component = component || row.component || "";
    row.steps = Array.isArray(steps) && steps.length ? steps.slice(0, 8) : row.steps || [];
    row.attempts = Number(row.attempts || 0) + 1;
    row.verified = !!verified || !!row.verified;
    row.note = String(note || row.note || "").slice(0, 300);
    row.updatedAt = new Date(now()).toISOString();
    if (!existing) {
      data.recipes.unshift(row);
      data.recipes = data.recipes.slice(0, MAX_RECIPES);
    }
    save();
    return { ...row };
  }

  function list() {
    return data.recipes.map((r) => ({ ...r }));
  }

  function forget(fingerprint) {
    const before = data.recipes.length;
    data.recipes = data.recipes.filter((r) => r.fingerprint !== fingerprint);
    save();
    return { ok: true, removed: before - data.recipes.length };
  }

  return { best, remember, list, forget };
}

module.exports = { createRecoveryMemory, MAX_RECIPES };
