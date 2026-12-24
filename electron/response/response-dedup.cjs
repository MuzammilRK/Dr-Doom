"use strict";

/**
 * Repeat guard for Victor's spoken lines.
 *
 * The same sentence must not be said twice in a row. A wake line is also held
 * back for a while, so one spoken "Victor" cannot produce two greetings.
 */

const DEFAULT_WINDOW_MS = 20000;

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function createDedup({ windowMs = DEFAULT_WINDOW_MS, max = 20 } = {}) {
  /** key -> [{ text, at }] newest last */
  const seen = new Map();

  function rows(key) {
    if (!seen.has(key)) seen.set(key, []);
    return seen.get(key);
  }

  /** True when this exact line was said inside the window. */
  function isRepeat(key, text, now = Date.now()) {
    const norm = normalize(text);
    if (!norm) return false;
    return rows(key).some((row) => row.text === norm && now - row.at < windowMs);
  }

  /**
   * Returns the text to use. If it repeats, the alternative is used when it is
   * new; otherwise an empty string, so the caller stays quiet.
   */
  function check(key, text, alternative = "", now = Date.now()) {
    const clean = String(text || "").trim();
    if (!clean) return "";
    const list = rows(key);
    const live = list.filter((row) => now - row.at < windowMs);
    seen.set(key, live);
    if (!live.some((row) => row.text === normalize(clean))) {
      live.push({ text: normalize(clean), at: now });
      if (live.length > max) live.splice(0, live.length - max);
      return clean;
    }
    const alt = String(alternative || "").trim();
    if (alt && !live.some((row) => row.text === normalize(alt))) {
      live.push({ text: normalize(alt), at: now });
      return alt;
    }
    return "";
  }

  function reset(key) {
    if (key === undefined) seen.clear();
    else seen.delete(key);
  }

  return { check, isRepeat, reset, windowMs };
}

module.exports = { createDedup, normalize, DEFAULT_WINDOW_MS };
