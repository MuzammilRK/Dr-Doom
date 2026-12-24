"use strict";

/**
 * Match one spoken or typed target to the controls on the current screen.
 *
 * The matcher never decides for the user when more than one control fits. It
 * returns every confident candidate, in reading order, so the selection
 * manager can show "Select 1, 2, 3" and the user picks one.
 *
 * Sources, in order of trust: accessibility tree, browser DOM, OCR.
 */

const SOURCE_RANK = { accessibility: 0, dom: 1, ocr: 2 };
const ACTION_WORDS = new Set([
  "click", "press", "tap", "select", "choose", "open", "hit", "push", "activate",
  "the", "a", "an", "button", "link", "tab", "field", "checkbox", "option", "menu", "item",
]);

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words that only describe the action, not the target. */
function targetWords(text) {
  return norm(text)
    .split(" ")
    .filter((w) => w && !ACTION_WORDS.has(w));
}

function scoreLabel(label, query) {
  const name = norm(label);
  const target = norm(query);
  if (!name || !target) return 0;
  if (name === target) return 1;
  const words = targetWords(query);
  if (words.length && name === words.join(" ")) return 0.98;
  if (name.startsWith(target) || words.length && name.startsWith(words.join(" "))) return 0.9;
  if (name.includes(target)) return 0.8;
  if (words.length && words.every((w) => name.split(" ").includes(w))) return 0.72;
  if (target.includes(name)) return 0.6;
  return 0;
}

function readingOrder(a, b) {
  const ay = a.bounds?.y ?? 0;
  const by = b.bounds?.y ?? 0;
  if (Math.abs(ay - by) > 8) return ay - by;
  return (a.bounds?.x ?? 0) - (b.bounds?.x ?? 0);
}

/**
 * controls: array of { id, name, role, context, windowTitle, bounds, enabled,
 * visible, selected, source, confidence }
 * Returns [] when nothing fits.
 */
function matchControls(controls, query, { minScore = 0.6, includeHidden = false } = {}) {
  const list = Array.isArray(controls) ? controls : [];
  const scored = [];
  for (const control of list) {
    if (!control) continue;
    if (!includeHidden && control.visible === false) continue;
    const names = [control.name, control.accessibleName, control.context].filter(Boolean);
    let best = Number(control.confidence) || 0;
    for (const label of names) {
      const s = scoreLabel(label, query);
      if (s > best) best = s;
    }
    if (best < minScore) continue;
    scored.push({ ...control, score: Math.round(best * 100) / 100 });
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const sr = (SOURCE_RANK[a.source] ?? 9) - (SOURCE_RANK[b.source] ?? 9);
    if (sr) return sr;
    return readingOrder(a, b);
  });
  return scored;
}

/** True when the chosen control may change something important. */
function isRiskyLabel(text) {
  return /\b(?:delete|remove|purchase|buy|pay|send|confirm|upload|transfer|format|uninstall|reset)\b/i.test(String(text || ""));
}

module.exports = { matchControls, scoreLabel, targetWords, isRiskyLabel, readingOrder, norm };
