/**
 * Voice pointer core (plain ESM, no DOM, no Electron).
 *
 * Parses spoken pointer commands and does the smooth movement maths. The DOM
 * module voicePointer.ts sends the moves to the Windows bridge.
 *
 * Commands: activate voice pointer, disable voice pointer, move pointer
 * up/down/left/right, stop pointer, click, double click, right click,
 * scroll up/down, drag/start dragging, release, increase/decrease speed.
 */
export const DEFAULT_POINTER_SETTINGS = {
  speed: 1,
  /** Default move distance for one "move pointer up" in physical pixels. */
  stepPx: 160,
  /** Duration of one smooth move at speed 1, in ms. */
  smoothMs: 240,
  /** Wheel units for one "scroll up" command. */
  scrollStep: 120,
  /** Which controller wins when both are active. */
  priority: "voice",
  /** Speak "Voice pointer on/off" when enabled or disabled. */
  feedback: true,
};

export const POINTER_DIRECTIONS = ["up", "down", "left", "right"];

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return n < min ? min : n > max ? max : n;
}

export function normalizePointerSettings(patch) {
  const next = patch && typeof patch === "object" ? patch : {};
  const base = DEFAULT_POINTER_SETTINGS;
  return {
    speed: Math.round(clamp(next.speed ?? base.speed, 0.25, 3, base.speed) * 100) / 100,
    stepPx: Math.round(clamp(next.stepPx ?? base.stepPx, 20, 1200, base.stepPx)),
    smoothMs: Math.round(clamp(next.smoothMs ?? base.smoothMs, 60, 1500, base.smoothMs)),
    scrollStep: Math.round(clamp(next.scrollStep ?? base.scrollStep, 40, 1200, base.scrollStep)),
    priority: next.priority === "gesture" ? "gesture" : "voice",
    feedback: next.feedback === undefined ? base.feedback : !!next.feedback,
  };
}

const FILLERS = [
  "please",
  "kindly",
  "now",
  "victor",
  "hey victor",
  "dr doom",
  "can you",
  "could you",
  "would you",
  "for me",
];

/** Lower-case, strip punctuation, and remove polite words around the command. */
export function cleanPointerPhrase(text) {
  let out = String(text || "")
    .toLowerCase()
    .replace(/[.,!?;:"'`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const word of FILLERS) {
      if (out === word) {
        out = "";
        changed = true;
      } else if (out.startsWith(`${word} `)) {
        out = out.slice(word.length + 1).trim();
        changed = true;
      } else if (out.endsWith(` ${word}`)) {
        out = out.slice(0, -(word.length + 1)).trim();
        changed = true;
      }
    }
  }
  return out;
}

function directionOf(word) {
  if (word === "up" || word === "upward" || word === "top") return "up";
  if (word === "down" || word === "downward" || word === "bottom") return "down";
  if (word === "left") return "left";
  if (word === "right") return "right";
  return "";
}

/**
 * Read one sentence. Returns:
 *   { kind: "command", action, enabledRequired }  a real pointer command
 *   { kind: "ignored" }                           empty text
 *   { kind: "none" }                              not a pointer command
 */
export function parseVoicePointerCommand(text, options = {}) {
  const phrase = cleanPointerPhrase(text);
  if (!phrase) return { kind: "ignored" };
  const settings = normalizePointerSettings(options.settings);

  // Activate / enable.
  if (
    /^(?:activate|enable|start|turn on|switch on)(?: the)?(?: voice)?(?: pointer| mouse control)$/.test(phrase) ||
    /^voice pointer (?:on|activate)$/.test(phrase)
  ) {
    return { kind: "command", action: { type: "activate" }, enabledRequired: false };
  }

  // Disable / deactivate. ("Stop pointer" only stops movement.)
  if (
    /^(?:disable|deactivate|turn off|switch off)(?: the)?(?: voice)?(?: pointer| mouse control)$/.test(phrase) ||
    /^voice pointer (?:off|disable)$/.test(phrase)
  ) {
    return { kind: "command", action: { type: "disable" }, enabledRequired: true };
  }

  // Stop movement at once (does not turn voice pointer off).
  if (/^(?:stop|halt)(?: moving| controlling)?(?: the)?(?: voice)? pointer$/.test(phrase) || /^(?:stop|halt) moving$/.test(phrase)) {
    return { kind: "command", action: { type: "stop" }, enabledRequired: true };
  }

  // Smooth move in one direction, with an optional distance in pixels.
  const move = phrase.match(
    /^(?:move|nudge|go|shift)(?: the)?(?: voice)?(?: pointer| mouse| cursor)?(?: (?:to the )?(up|upward|down|downward|left|right))(?:(?: by)? (\d{1,4}))?(?: px| pixels?)?$/,
  );
  if (move) {
    const direction = directionOf(move[1]);
    const amount = move[2] ? clamp(Number(move[2]), 10, 2000, settings.stepPx) : settings.stepPx;
    return { kind: "command", action: { type: "move", direction, amount }, enabledRequired: true };
  }
  const pointerFirst = phrase.match(
    /^(?:voice)?(?: pointer| mouse| cursor) (move )?(up|upward|down|downward|left|right)(?:(?: by)? (\d{1,4}))?(?: px| pixels?)?$/,
  );
  if (pointerFirst) {
    const direction = directionOf(pointerFirst[2]);
    const amount = pointerFirst[3] ? clamp(Number(pointerFirst[3]), 10, 2000, settings.stepPx) : settings.stepPx;
    return { kind: "command", action: { type: "move", direction, amount }, enabledRequired: true };
  }

  if (/^(?:double click|double tap|double-click)$/.test(phrase)) {
    return { kind: "command", action: { type: "double-click" }, enabledRequired: true };
  }
  if (/^(?:right click|right-click|context click|secondary click)$/.test(phrase)) {
    return { kind: "command", action: { type: "right-click" }, enabledRequired: true };
  }
  if (/^(?:left click|single click|click|tap|click here)$/.test(phrase)) {
    return { kind: "command", action: { type: "click" }, enabledRequired: true };
  }

  const scroll = phrase.match(/^scroll (up|upward|down|downward)(?:(?: by)? (\d{1,3}))?$/);
  if (scroll) {
    const direction = directionOf(scroll[1]);
    const times = scroll[2] ? clamp(Number(scroll[2]), 1, 15, 1) : 1;
    const delta = (direction === "up" ? 1 : -1) * settings.scrollStep * times;
    return { kind: "command", action: { type: "scroll", direction, delta }, enabledRequired: true };
  }

  if (
    /^(?:drag|start drag|start dragging|start controlled drag|controlled drag|hold pointer|hold the button|press and hold)$/.test(
      phrase,
    )
  ) {
    return { kind: "command", action: { type: "drag" }, enabledRequired: true };
  }
  if (/^(?:release|release drag|release dragging|stop dragging|drop|drop it|let go)$/.test(phrase)) {
    return { kind: "command", action: { type: "release" }, enabledRequired: true };
  }

  if (
    /^(?:increase|raise|speed up)(?: the)?(?: voice)? pointer(?: speed)?$/.test(phrase) ||
    /^pointer speed (?:up|faster)$/.test(phrase) ||
    /^faster pointer$/.test(phrase)
  ) {
    return { kind: "command", action: { type: "speed", delta: 0.25 }, enabledRequired: true };
  }
  if (
    /^(?:decrease|lower|slow down)(?: the)?(?: voice)? pointer(?: speed)?$/.test(phrase) ||
    /^pointer speed (?:down|slower)$/.test(phrase) ||
    /^slower pointer$/.test(phrase)
  ) {
    return { kind: "command", action: { type: "speed", delta: -0.25 }, enabledRequired: true };
  }

  return { kind: "none" };
}

/** Unit vector and pixel distance for a direction. */
export function movementVector(direction, amountPx) {
  const amount = clamp(amountPx, 10, 2000, 160);
  if (direction === "up") return { dx: 0, dy: -amount };
  if (direction === "down") return { dx: 0, dy: amount };
  if (direction === "left") return { dx: -amount, dy: 0 };
  if (direction === "right") return { dx: amount, dy: 0 };
  return { dx: 0, dy: 0 };
}

/** Ease-out curve for one smooth pointer move. */
export function easedProgress(t) {
  const p = Math.max(0, Math.min(1, Number(t) || 0));
  return 1 - Math.pow(1 - p, 3);
}

/**
 * Plan one smooth move. A faster speed covers the same distance in less time;
 * the distance stays as configured.
 */
export function planMotion(action, settingsInput) {
  const settings = normalizePointerSettings(settingsInput);
  const vec = movementVector(action.direction, action.amount ?? settings.stepPx);
  const dx = Math.round(vec.dx);
  const dy = Math.round(vec.dy);
  const distance = Math.hypot(dx, dy);
  const durationMs = Math.max(40, Math.round(settings.smoothMs / Math.max(0.25, settings.speed)));
  return { dx, dy, distance, durationMs, speed: settings.speed, direction: action.direction };
}

/** Next increment while following the plan. */
export function nextMotionStep(plan, elapsedMs, sentDistance, carry = 0) {
  const targetDistance = plan.distance * easedProgress(elapsedMs / plan.durationMs);
  const remaining = targetDistance - sentDistance;
  if (remaining < 0.5) {
    return { dx: 0, dy: 0, moved: 0, totalSent: sentDistance, carry, done: elapsedMs >= plan.durationMs };
  }
  const unitX = plan.distance ? plan.dx / plan.distance : 0;
  const unitY = plan.distance ? plan.dy / plan.distance : 0;
  const stepX = Math.round(unitX * remaining);
  const stepY = Math.round(unitY * remaining);
  const moved = Math.hypot(stepX, stepY);
  return {
    dx: stepX,
    dy: stepY,
    moved,
    totalSent: sentDistance + moved,
    carry: 0,
    done: elapsedMs >= plan.durationMs && remaining < 1,
  };
}

export function adjustSpeed(current, delta) {
  const settings = normalizePointerSettings({ speed: current });
  return normalizePointerSettings({ speed: settings.speed + Number(delta || 0) }).speed;
}
