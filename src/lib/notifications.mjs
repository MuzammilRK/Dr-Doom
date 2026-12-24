/**
 * Central notification manager (plain ESM, no DOM).
 *
 * One row per notification id. If the same problem happens again while its
 * row is active, the row is updated (or left alone when the text is equal)
 * instead of adding a second row. A new row for that id can only appear after
 * the old one is dismissed or resolved.
 */
export function createNotificationManager(options = {}) {
  const now = options.now || (() => Date.now());
  let seq = 0;
  const active = new Map();

  function raise(input) {
    const raw = input || {};
    const id = String(raw.id || `n-${++seq}`);
    const text = String(raw.text || "").trim();
    if (!text) return { changed: false, notification: null };
    const prev = active.get(id);
    if (prev) {
      const sameText = prev.text === text;
      const sameTone = prev.tone === (raw.tone || prev.tone);
      if (sameText && sameTone) {
        prev.count += 1;
        prev.updatedAt = now();
        return { changed: false, updated: true, notification: { ...prev } };
      }
      prev.text = text;
      prev.tone = raw.tone || prev.tone;
      prev.sticky = raw.sticky !== undefined ? !!raw.sticky : prev.sticky;
      prev.count += 1;
      prev.updatedAt = now();
      return { changed: true, updated: true, notification: { ...prev } };
    }
    const row = {
      id,
      text,
      tone: raw.tone || "info",
      sticky: !!raw.sticky,
      count: 1,
      createdAt: now(),
      updatedAt: now(),
    };
    active.set(id, row);
    return { changed: true, updated: false, notification: { ...row } };
  }

  function resolve(id) {
    const key = String(id || "");
    if (!active.has(key)) return false;
    active.delete(key);
    return true;
  }

  function dismiss(id) {
    return resolve(id);
  }

  function has(id) {
    return active.has(String(id || ""));
  }

  function get(id) {
    const row = active.get(String(id || ""));
    return row ? { ...row } : null;
  }

  function list() {
    return [...active.values()].map((row) => ({ ...row }));
  }

  function clear() {
    active.clear();
  }

  return { raise, resolve, dismiss, has, get, list, clear };
}
