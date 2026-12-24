"use strict";

/**
 * Numbered selection of one screen control.
 *
 * 1. A screen snapshot is read. Each matching control gets a temporary
 *    candidate id such as sel-3-2.
 * 2. If one control matches, the caller may act.
 * 3. If several match, Victor asks, shows "Select 1, 2, 3" with the context of
 *    each one, and keeps this exact set.
 * 4. The user answers "two", "select 3" or "the one under Account Settings".
 *    That answer is only a target choice. It never approves a sensitive action.
 * 5. The chosen control is checked again on the live screen before the click.
 *    If it is gone or changed, Victor asks again. He never picks a different
 *    control from a new search.
 */

const { matchControls, isRiskyLabel, targetWords } = require("./element-matcher.cjs");

const DEFAULT_TTL_MS = 120000;
const MAX_CANDIDATES = 12;

const WORD_NUMBERS = {
  one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4,
  five: 5, fifth: 5, six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, eighth: 8,
  nine: 9, ninth: 9, ten: 10, tenth: 10,
};

function createSelectionManager({ now = () => Date.now(), ttlMs = DEFAULT_TTL_MS } = {}) {
  let current = null;
  let counter = 0;

  /** Start a new selection set from the live screen. */
  function open({ query, controls, source, windowTitle = "", appId = "" } = {}) {
    const matches = matchControls(controls, query).slice(0, MAX_CANDIDATES);
    counter += 1;
    current = {
      snapshotId: `snap-${counter}`,
      query: String(query || ""),
      label: (targetWords(query).join(" ") || (matches.length && matches.every((m) => String(m.name || "").toLowerCase() === String(matches[0].name || "").toLowerCase()) ? matches[0].name : "") || String(query || "").trim()),
      source: source || (matches[0]?.source ?? "accessibility"),
      windowTitle,
      appId,
      createdAt: now(),
      candidates: matches.map((m, i) => ({
        candidateId: `sel-${counter}-${i + 1}`,
        number: i + 1,
        displayName: String(m.name || m.accessibleName || ""),
        role: String(m.role || ""),
        context: String(m.context || ""),
        windowTitle: windowTitle || String(m.windowTitle || ""),
        bounds: m.bounds || null,
        enabled: m.enabled !== false,
        visible: m.visible !== false,
        selected: !!m.selected,
        source: m.source || "accessibility",
        confidence: Number(m.confidence) || Number(m.score) || 0,
        raw: m,
      })),
    };
    return snapshot();
  }

  function live() {
    if (!current) return null;
    if (now() - current.createdAt > ttlMs) {
      current = null;
      return null;
    }
    return current;
  }

  function snapshot() {
    const set = live();
    if (!set) return { ok: false, reason: "expired", candidates: [], total: 0 };
    return {
      ok: true,
      label: set.label,
      snapshotId: set.snapshotId,
      query: set.query,
      source: set.source,
      windowTitle: set.windowTitle,
      createdAt: new Date(set.createdAt).toISOString(),
      total: set.candidates.length,
      needsChoice: set.candidates.length > 1,
      candidates: set.candidates.map((c) => ({
        candidateId: c.candidateId,
        number: c.number,
        displayName: c.displayName,
        role: c.role,
        context: c.context,
        windowTitle: c.windowTitle,
        bounds: c.bounds,
        enabled: c.enabled,
        selected: c.selected,
        source: c.source,
        confidence: c.confidence,
        risky: isRiskyLabel(c.displayName),
      })),
    };
  }

  /** The question Victor asks when the screen holds more than one match. */
  function question() {
    const snap = snapshot();
    if (!snap.ok) return "I lost that screen. Say the command again and I will look again.";
    if (!snap.total) return `I did not find “${snap.label}” on this screen.`;
    if (snap.total === 1) return "";
    const word = snap.total === 2 ? "two" : snap.total === 3 ? "three" : String(snap.total);
    const lines = [`I found ${word} ${snap.label} controls. Which one should I choose?`];
    for (const c of snap.candidates) {
      const where = [c.context, c.role].filter(Boolean).join(" · ");
      lines.push(`${c.number}. ${c.displayName}${where ? ` — ${where}` : ""}`);
    }
    lines.push("Say the number, or say the section name.");
    return lines.join("\n");
  }

  /** Read a spoken or typed answer and pick the matching candidate. */
  function resolve(answer, snapshotId = "") {
    const set = live();
    if (!set) return { ok: false, reason: "expired", error: "That screen has changed. Say the command again." };
    if (snapshotId && snapshotId !== set.snapshotId) {
      return { ok: false, reason: "stale", error: "The screen changed after my question. Say it again." };
    }
    const text = String(answer || "").toLowerCase().trim();
    if (!text) return { ok: false, reason: "empty", error: "Say which one." };

    // A section name, for example "the one under Account Settings", wins over
    // a stray number word such as "one".
    const contextHits = set.candidates.filter((c) => {
      const where = `${c.context} ${c.displayName}`.toLowerCase();
      return text.split(" ").filter((w) => w.length > 3).some((w) => where.includes(w));
    });
    if (contextHits.length === 1) return pick(set, contextHits[0], "context");

    let number = 0;
    const digit = text.match(/(?:^|\s)(?:number\s*|select\s*|select\s*)?(\d{1,2})(?:\s|$|\.|\))/) || text.match(/^#?(\d{1,2})$/);
    if (digit) number = Number(digit[1]);
    if (!number) {
      for (const [word, value] of Object.entries(WORD_NUMBERS)) {
        if (new RegExp(`\\b${word}\\b`).test(text)) {
          number = value;
          break;
        }
      }
    }
    if (number) {
      const hit = set.candidates.find((c) => c.number === number);
      if (!hit) return { ok: false, reason: "no-such-number", error: `There is no choice ${number}. The screen shows ${set.candidates.length}.` };
      return pick(set, hit, "number");
    }

    // A section name, for example "the one under Account Settings".
    const hits = set.candidates.filter((c) => {
      const where = `${c.context} ${c.displayName}`.toLowerCase();
      return text.split(" ").filter((w) => w.length > 3).some((w) => where.includes(w));
    });
    if (hits.length === 1) return pick(set, hits[0], "context");
    if (hits.length > 1) {
      return { ok: false, reason: "ambiguous", error: `More than one matches that. Say ${hits.map((c) => c.number).join(" or ")}.` };
    }
    return { ok: false, reason: "unmatched", error: `I did not understand “${answer}”. Say 1 to ${set.candidates.length}.` };
  }

  function pick(set, candidate, how) {
    return {
      ok: true,
      how,
      risky: isRiskyLabel(candidate.displayName),
      candidate: {
        candidateId: candidate.candidateId,
        number: candidate.number,
        displayName: candidate.displayName,
        role: candidate.role,
        context: candidate.context,
        bounds: candidate.bounds,
        source: candidate.source,
      },
      snapshotId: set.snapshotId,
    };
  }

  /**
   * Check the chosen control again on the live screen, right before the click.
   * The same candidate id and the same label must still be there.
   */
  function revalidate(candidate, controls) {
    if (!candidate) return { ok: false, error: "No control was chosen." };
    const list = Array.isArray(controls) ? controls : [];
    const same = list.find((c) => c && candidate.candidateId && c.candidateId === candidate.candidateId);
    if (same && (same.name || "") === candidate.displayName) {
      return { ok: true, control: same };
    }
    const samePlace = list.filter((c) => (c.name || "") === candidate.displayName && (c.context || "") === (candidate.context || ""));
    if (samePlace.length === 1) return { ok: true, control: samePlace[0], rematched: true };
    if (samePlace.length > 1) {
      return { ok: false, changed: true, error: `“${candidate.displayName}” is no longer unique on this screen. Ask me again.` };
    }
    const byLabel = list.filter((c) => (c.name || "") === candidate.displayName);
    if (byLabel.length === 0) {
      return { ok: false, changed: true, error: `“${candidate.displayName}” is gone from this screen. Nothing was clicked.` };
    }
    return { ok: false, changed: true, error: `“${candidate.displayName}” is gone from this screen. Nothing was clicked.` };
  }

  function clear() {
    current = null;
    return { ok: true };
  }

  return { open, snapshot, question, resolve, revalidate, clear, ttlMs };
}

module.exports = { createSelectionManager, DEFAULT_TTL_MS, MAX_CANDIDATES, WORD_NUMBERS };
