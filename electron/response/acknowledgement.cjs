"use strict";

/**
 * Short acknowledgements for simple operations.
 *
 * A simple order gets one short line that states what was done. It never gets
 * a paragraph about Victor, his guidelines or his abilities. Long progress
 * sentences ("I am now preparing to execute your task") are never produced.
 */

const ACK = [
  { test: /^move\s+(?:the\s+)?pointer\s+(up|down|left|right)\b/i, line: (m) => `Moving the pointer ${m[1].toLowerCase()}.` },
  { test: /^move\s+(?:the\s+)?(?:mouse|cursor)\s+(up|down|left|right)\b/i, line: (m) => `Moving the pointer ${m[1].toLowerCase()}.` },
  { test: /^(?:click|left click|tap)\b/i, line: () => "Clicked." },
  { test: /^(?:right click|secondary click)\b/i, line: () => "Right-clicked." },
  { test: /^(?:double click|double-click)\b/i, line: () => "Double-clicked." },
  { test: /^scroll\s+(up|down)\b/i, line: (m) => (m[1].toLowerCase() === "down" ? "Scrolling down." : "Scrolling up.") },
  { test: /^copy\b/i, line: () => "Copied." },
  { test: /^cut\b/i, line: () => "Cut." },
  { test: /^paste\b/i, line: () => "Pasted." },
  { test: /^select all\b/i, line: () => "Selected all." },
  { test: /^type\s+(.{1,60})$/i, line: () => "Typed." },
  { test: /^press\s+(?:the\s+)?(.{1,40})$/i, line: (m) => `Pressed ${m[1]}.` },
  { test: /^open\s+(?:the\s+)?app\s+(.{1,40})$/i, line: (m) => `Opening ${m[1]}.` },
  { test: /^open\s+(.{1,40})$/i, line: (m) => `Opening ${m[1]}.` },
  { test: /^(?:save|save this document)\b/i, line: () => "Saved." },
  { test: /^(?:undo|undo that)\b/i, line: () => "Undone." },
];

/** A one-line acknowledgement for a simple order, or "" when none fits. */
function ackFor(command) {
  const text = String(command || "").trim();
  if (!text) return "";
  for (const row of ACK) {
    const m = text.match(row.test);
    if (m) return row.line(m);
  }
  return "";
}

/** True when a line is only an empty progress message. */
function isEmptyProgress(text) {
  const t = String(text || "").trim();
  if (!t) return true;
  return [
    /^i am working on your (?:guidelines|instructions)\b/i,
    /^i am following your (?:guidelines|instructions)\b/i,
    /^(?:ok(?:ay)?,?\s+)?let me process your request\b/i,
    /^i am going through (?:everything|your request)\b/i,
    /^i am now preparing to execute your task\b/i,
    /^(?:understood,?\s+)?(?:boss|sir),?\s+i am ready to (?:provide|assist)\b/i,
    /^i am ready to (?:provide assistance|help you) (?:regarding|with)\b/i,
    /^(?:processing|working on it)\.?$/i,
  ].some((re) => re.test(t));
}

module.exports = { ackFor, isEmptyProgress };
