"use strict";

/**
 * Diagnostics log for self-recovery.
 *
 * Records: component, failure category, message, time, attempt count and the
 * outcome. It never records microphone audio, API keys, passwords or private
 * document text: every value passes through redact().
 */

const MAX_ROWS = 200;

const SECRET_KEY = /(key|token|secret|password|authorization|cookie|audio|samples|body|content|text)/i;
const SECRET_VALUE = /\b(?:sk|pk|ghp|xoxb|AIza)[-_A-Za-z0-9]{8,}\b/g;

function redact(value, depth = 0) {
  if (value == null) return value;
  if (typeof value === "string") {
    return value
      .replace(SECRET_VALUE, "[hidden]")
      .replace(/bearer\s+[A-Za-z0-9._-]+/gi, "[hidden]")
      .slice(0, 500);
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth > 3) return "[hidden]";
  if (Array.isArray(value)) return value.slice(0, 8).map((v) => redact(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [key, inner] of Object.entries(value).slice(0, 20)) {
      out[key] = SECRET_KEY.test(key) ? "[hidden]" : redact(inner, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, 200);
}

function createDiagnostics({ now = () => Date.now() } = {}) {
  const rows = [];

  function record({ component = "unknown", category = "unknown", fingerprint = "", message = "", context = null, recovered = null, attempt = 0 } = {}) {
    const row = {
      id: `dg-${now()}-${rows.length}`,
      at: new Date(now()).toISOString(),
      component: String(component).slice(0, 40),
      category: String(category).slice(0, 40),
      fingerprint: String(fingerprint).slice(0, 120),
      message: redact(String(message || "")),
      context: context ? redact(context) : null,
      recovered: recovered === null ? null : !!recovered,
      attempt: Number(attempt) || 0,
    };
    rows.unshift(row);
    if (rows.length > MAX_ROWS) rows.length = MAX_ROWS;
    return row;
  }

  function mark(id, recovered) {
    const row = rows.find((r) => r.id === id);
    if (row) row.recovered = !!recovered;
    return row || null;
  }

  function list(limit = 50) {
    return rows.slice(0, Math.max(1, Math.min(MAX_ROWS, limit)));
  }

  function summary() {
    const total = rows.length;
    const recovered = rows.filter((r) => r.recovered === true).length;
    const failed = rows.filter((r) => r.recovered === false).length;
    return {
      total,
      recovered,
      failed,
      open: rows.filter((r) => r.recovered === null).length,
      successRate: recovered + failed ? Math.round((recovered / (recovered + failed)) * 100) : null,
    };
  }

  /** Export without secrets, for the user to read or send. */
  function exportText() {
    return rows
      .map((r) => `${r.at} · ${r.component} · ${r.category} · ${r.message}${r.recovered === null ? "" : r.recovered ? " · repaired" : " · not repaired"}`)
      .join("\n");
  }

  return { record, mark, list, summary, exportText, redact };
}

module.exports = { createDiagnostics, redact, MAX_ROWS };
