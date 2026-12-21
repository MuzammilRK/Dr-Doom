/**
 * Victor wake-word core (plain ESM, no DOM, no network).
 *
 * The wake word is checked on text that was already transcribed on this PC.
 * No LLM and no paid speech service is used. A wake word only opens the
 * listening session. It never approves a sensitive action.
 */

export const WAKE_STATES = ["standby", "activated", "listening", "processing", "offline"];

export const DEFAULT_WAKE = {
  wakeWord: "Victor",
  altPhrase: "Hey Victor",
  /** 0.2 strict … 0.95 loose. Higher accepts more noise around the name. */
  sensitivity: 0.6,
  /** How long an activated session waits for an instruction, in ms. */
  timeoutMs: 8000,
};

export function normalizePhrase(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[.,!?;:"'`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function clampSensitivity(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_WAKE.sensitivity;
  return n < 0.2 ? 0.2 : n > 0.95 ? 0.95 : n;
}

/**
 * Read one local transcript.
 * Returns { wake, rest }. "rest" is the instruction said after the name.
 * The name must be a whole word at the start, so "victory" or "victorian"
 * never wakes Victor.
 */
export function parseWakePhrase(text, options = {}) {
  const wake = normalizePhrase(options.wakeWord || DEFAULT_WAKE.wakeWord);
  const alt = normalizePhrase(options.altPhrase || DEFAULT_WAKE.altPhrase);
  const sensitivity = clampSensitivity(options.sensitivity ?? DEFAULT_WAKE.sensitivity);
  const t = normalizePhrase(text);
  if (!t) return { wake: false, rest: "" };
  // Keep the original casing of the instruction, but compare words without case.
  const raw = String(text || "")
    .replace(/[.,!?;:"'`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const rawWords = raw ? raw.split(" ") : [];
  const normWords = t.split(" ");
  const phrases = [alt, wake].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const phrase of phrases) {
    const count = phrase.split(" ").length;
    if (normWords.length < count) continue;
    if (normWords.slice(0, count).join(" ") !== phrase) continue;
    return { wake: true, rest: rawWords.slice(count).join(" ").trim() };
  }
  // A loose setting also accepts a short filler before the name, such as "ok victor".
  if (sensitivity >= 0.8) {
    const m = t.match(/^(?:ok|okay|hi|hello)\s+(.+)$/);
    if (m) {
      const hit = parseWakePhrase(m[1], { ...options, sensitivity: 0.5 });
      if (hit.wake) return { wake: true, rest: hit.rest };
    }
  }
  return { wake: false, rest: "" };
}

/**
 * Four visible states plus offline:
 *  standby    → local monitoring, waiting for the name
 *  activated  → the name was heard, waiting for the instruction
 *  listening  → capturing the instruction
 *  processing → the instruction is being read
 *  offline    → monitoring is off or muted
 */
export function createWakeMachine(options = {}) {
  const cfg = {
    wakeWord: options.wakeWord || DEFAULT_WAKE.wakeWord,
    altPhrase: options.altPhrase || DEFAULT_WAKE.altPhrase,
    sensitivity: clampSensitivity(options.sensitivity ?? DEFAULT_WAKE.sensitivity),
    timeoutMs: Math.max(2000, Math.min(30000, Number(options.timeoutMs) || DEFAULT_WAKE.timeoutMs)),
  };
  let state = options.enabled === false ? "offline" : "standby";
  let muted = false;
  let activatedAt = 0;
  let activations = 0;
  let falseStarts = 0;
  let lastText = "";

  function setState(next) {
    if (state !== next) state = next;
  }

  function expire(now) {
    if ((state === "activated" || state === "listening") && activatedAt && now - activatedAt > cfg.timeoutMs) {
      activatedAt = 0;
      setState(muted ? "offline" : "standby");
      return true;
    }
    return false;
  }

  return {
    get state() {
      return state;
    },
    get snapshot() {
      return { state, muted, sensitivity: cfg.sensitivity, timeoutMs: cfg.timeoutMs, activations, falseStarts, lastText };
    },
    setEnabled(on) {
      if (!on) {
        activatedAt = 0;
        setState("offline");
      } else if (state === "offline") {
        setState("standby");
      }
    },
    mute() {
      muted = true;
      activatedAt = 0;
      setState("offline");
    },
    unmute() {
      muted = false;
      if (state === "offline") setState("standby");
    },
    setSensitivity(value) {
      cfg.sensitivity = clampSensitivity(value);
    },
    /** Call on a timer so an ignored activation returns to standby. */
    tick(now = Date.now()) {
      return expire(now);
    },
    /**
     * Feed one local transcript.
     * Returns { action: "none" | "activated" | "instruction", text, state }.
     */
    transcript(text, now = Date.now()) {
      lastText = String(text || "");
      if (state === "offline" || muted) return { action: "none", text: "", state };
      if (state === "standby") {
        const hit = parseWakePhrase(lastText, cfg);
        if (!hit.wake) {
          if (normalizePhrase(lastText)) falseStarts += 1;
          return { action: "none", text: "", state };
        }
        activations += 1;
        activatedAt = now;
        if (hit.rest) {
          setState("processing");
          return { action: "instruction", text: hit.rest, state };
        }
        setState("activated");
        return { action: "activated", text: "", state };
      }
      // Activated or listening: the next sentence is the instruction.
      const clean = String(text || "").trim();
      if (!clean) {
        setState("activated");
        return { action: "none", text: "", state };
      }
      activatedAt = now;
      setState("processing");
      return { action: "instruction", text: clean, state };
    },
    /** The instruction was handled; go back to standby. */
    done() {
      activatedAt = 0;
      setState(muted ? "offline" : "standby");
    },
  };
}
