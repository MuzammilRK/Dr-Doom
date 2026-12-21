/**
 * Small, local time parser for reminders.
 *
 * It understands a few clear shapes: "in 20 minutes", "in 2 hours",
 * "at 7 pm", "tomorrow at 9 am", "tomorrow", "tonight at 8".
 * It never guesses a time that the user did not say.
 */

const AT = /\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
const IN = /\bin\s+(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b/i;
const TOMORROW = /\btomorrow\b/i;
const TONIGHT = /\b(tonight|today)\b/i;
const AT_NIGHT = /\b(morning|afternoon|evening)\b/i;

function clockHour(hour, ampm) {
  let h = Number(hour);
  if (!Number.isFinite(h) || h < 0 || h > 24) return null;
  if (ampm) {
    const pm = /^p/i.test(ampm);
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
  }
  return h;
}

function startOfDay(base) {
  const day = new Date(base);
  day.setHours(0, 0, 0, 0);
  return day;
}

/**
 * Finds a time in the text. Returns { when, phrase } or null.
 * `when` is a Date, or null when the text only says the day.
 */
function findWhen(text, now = new Date()) {
  const source = String(text || "");
  let m;

  if ((m = source.match(IN))) {
    const amount = Number(m[1]);
    const unit = m[2].toLowerCase();
    const ms = /^s/.test(unit) ? 1000 : /^m/.test(unit) ? 60000 : /^h/.test(unit) ? 3600000 : 86400000;
    return { when: new Date(now.getTime() + amount * ms), phrase: m[0] };
  }

  const dayWord = TOMORROW.test(source) ? "tomorrow" : TONIGHT.test(source) ? "today" : null;
  const clock = source.match(AT);
  const part = source.match(AT_NIGHT);

  if (!dayWord && !clock && !part) return null;

  const base = new Date(now);
  if (dayWord === "tomorrow") base.setDate(base.getDate() + 1);

  if (clock) {
    const hour = clockHour(clock[1], clock[3]);
    if (hour === null) return null;
    base.setHours(hour, Number(clock[2] || 0), 0, 0);
    if (!dayWord && base.getTime() <= now.getTime()) base.setDate(base.getDate() + 1);
    const phrase = [dayWord || source.match(TONIGHT)?.[0] || "", clock[0]].filter(Boolean).join(" ");
    return { when: base, phrase };
  }

  if (part) {
    const word = part[1].toLowerCase();
    const hour = word === "morning" ? 9 : word === "afternoon" ? 15 : 19;
    base.setHours(hour, 0, 0, 0);
    return { when: base, phrase: [dayWord || "", word].filter(Boolean).join(" ") };
  }

  // Only the day was said, for example "tomorrow". Use 9 in the morning.
  const fallback = startOfDay(base);
  if (dayWord === "tomorrow") fallback.setDate(fallback.getDate() + 1);
  fallback.setHours(9, 0, 0, 0);
  return { when: fallback, phrase: dayWord || "" };
}

/** Removes the time words so the reminder keeps only its content. */
function stripWhen(text) {
  return String(text || "")
    .replace(IN, " ")
    .replace(/\b(tomorrow|tonight|today)\b/i, " ")
    .replace(AT, " ")
    .replace(AT_NIGHT, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+(on|at|by|in)$/i, "")
    .trim();
}

module.exports = { findWhen, stripWhen };
