/**
 * RADHA Hands-free core.
 *
 * One place decides which input engine may move the system pointer. Both the
 * gesture engine and the voice engine send "pointer intents" to this router.
 * It keeps one owner per action, applies cooldowns and blocks conflicts.
 *
 * This file is plain ESM with no DOM and no Electron use, so the app and the
 * tests run the same code.
 */

export const INTENTS = [
  "move",
  "move-by",
  "click",
  "double-click",
  "right-click",
  "press",
  "release",
  "right-press",
  "right-release",
  "drag",
  "drop",
  "scroll",
  "freeze",
  "resume",
  "stop",
];

/** Intents that press a button and keep it pressed. */
export const PRESS_INTENTS = ["press", "drag", "right-press"];
/** Intents that let the button go again. */
export const RELEASE_INTENTS = ["release", "drop", "right-release"];

/** Names a hand gesture can be mapped to in the settings. */
export const GESTURE_CHOICES = ["none", "pinch", "thumb", "fist", "palm", "victory", "point"];

/** The named states of the pointer machine, in the order they are reported. */
export const POINTER_PHASES = [
  "IDLE",
  "POINTING",
  "GESTURE_DETECTED",
  "PRESSING",
  "HOLDING",
  "DRAGGING",
  "SCROLLING",
  "PAUSED",
  "ERROR",
];

export const MODES = ["both", "voice", "gesture"];

export const DEFAULT_SETTINGS = {
  mode: "both",
  /** 0.4 slow and steady … 2.2 fast. A value of 1 uses the full screen. */
  sensitivity: 1,
  /** 0 sharp and shaky … 0.9 very smooth and slow. */
  smoothing: 0.4,
  /** A spoken command below this value is ignored. */
  speechConfidence: 0.55,
  clickCooldownMs: 450,
  /** Short gap between wheel steps, so a hand scroll looks smooth. */
  scrollCooldownMs: 16,
  /** A press or click from one engine blocks the other for this long. */
  sourceLockMs: 320,
  /** How long a pinch must hold before it becomes a drag. */
  dragHoldMs: 320,
  /** Which gesture fires a right click. "none" turns it off. */
  gestureRightClick: "thumb",
  /** Which gesture scrolls the page. "none" turns it off. */
  gestureScroll: "victory",
  /** Which gesture freezes the pointer. "none" turns it off. */
  gestureFreeze: "fist",
  /** Which gesture resumes the pointer. "none" turns it off. */
  gestureResume: "palm",
  /** A held gesture must stay this long before it fires one action. */
  rightClickHoldMs: 320,
  /** Two pinches inside this time make one double click. */
  doubleClickWindowMs: 420,
  /** Pinch distance as a part of palm width: on below, off above. */
  pinchOn: 0.42,
  pinchOff: 0.62,
  /** Hand box used to reach every screen edge. */
  calibration: { left: 0.16, right: 0.84, top: 0.14, bottom: 0.82 },
  invertX: true,
};

export const CALIBRATION_TARGETS = [
  { id: "top-left", label: "Top left", x: 0.2, y: 0.25 },
  { id: "top-right", label: "Top right", x: 0.8, y: 0.25 },
  { id: "bottom-right", label: "Bottom right", x: 0.8, y: 0.38 },
  { id: "bottom-left", label: "Bottom left", x: 0.2, y: 0.38 },
];

export function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return n < min ? min : n > max ? max : n;
}

/** Read a settings patch and keep every value inside a safe range. */
export function normalizeSettings(patch) {
  const next = { ...(patch || {}) };
  const out = {};
  if (next.mode !== undefined) out.mode = MODES.includes(next.mode) ? next.mode : "both";
  if (next.sensitivity !== undefined) out.sensitivity = clamp(next.sensitivity, 0.4, 2.2);
  if (next.smoothing !== undefined) out.smoothing = clamp(next.smoothing, 0, 0.9);
  if (next.speechConfidence !== undefined) out.speechConfidence = clamp(next.speechConfidence, 0.2, 0.95);
  if (next.clickCooldownMs !== undefined) out.clickCooldownMs = Math.round(clamp(next.clickCooldownMs, 120, 2000));
  if (next.scrollCooldownMs !== undefined) out.scrollCooldownMs = Math.round(clamp(next.scrollCooldownMs, 16, 1000));
  if (next.sourceLockMs !== undefined) out.sourceLockMs = Math.round(clamp(next.sourceLockMs, 0, 1500));
  if (next.dragHoldMs !== undefined) out.dragHoldMs = Math.round(clamp(next.dragHoldMs, 100, 1500));
  for (const key of ["gestureRightClick", "gestureScroll", "gestureFreeze", "gestureResume"]) {
    if (next[key] !== undefined) out[key] = GESTURE_CHOICES.includes(next[key]) ? next[key] : DEFAULT_SETTINGS[key];
  }
  if (next.rightClickHoldMs !== undefined) out.rightClickHoldMs = Math.round(clamp(next.rightClickHoldMs, 120, 1500));
  if (next.doubleClickWindowMs !== undefined) out.doubleClickWindowMs = Math.round(clamp(next.doubleClickWindowMs, 150, 1200));
  if (next.pinchOn !== undefined) out.pinchOn = clamp(next.pinchOn, 0.15, 0.6);
  if (next.pinchOff !== undefined) {
    const on = out.pinchOn ?? DEFAULT_SETTINGS.pinchOn;
    out.pinchOff = clamp(next.pinchOff, on + 0.05, 0.95);
  }
  if (next.invertX !== undefined) out.invertX = !!next.invertX;
  if (next.calibration) out.calibration = normalizeCalibration(next.calibration);
  return out;
}

/** A hand box needs some width and height, or the pointer would jump. */
export function normalizeCalibration(box) {
  if (!box) return { ...DEFAULT_SETTINGS.calibration };
  const left = clamp01(box.left);
  const right = clamp01(box.right);
  const top = clamp01(box.top);
  const bottom = clamp01(box.bottom);
  const width = right - left;
  const height = bottom - top;
  if (width < 0.15 || height < 0.12) return { ...DEFAULT_SETTINGS.calibration };
  return { left, right, top, bottom };
}

/**
 * Turn a hand or voice point into a screen point in 0..1 space.
 * Sensitivity zooms around the middle, so a small hand move can reach the edge.
 */
export function mapPoint(point, calibration, sensitivity = 1) {
  const box = normalizeCalibration(calibration);
  const rawX = clamp01(point?.x);
  const rawY = clamp01(point?.y);
  let nx = (rawX - box.left) / (box.right - box.left);
  let ny = (rawY - box.top) / (box.bottom - box.top);
  nx = clamp01(nx);
  ny = clamp01(ny);
  const s = clamp(sensitivity, 0.4, 2.2);
  return {
    x: clamp01(0.5 + (nx - 0.5) * s),
    y: clamp01(0.5 + (ny - 0.5) * s),
  };
}

/** One small step towards the new point. A larger smoothing value moves slower. */
export function lowpass(prev, next, smoothing) {
  const s = clamp(smoothing, 0, 0.95);
  const a = 1 - s;
  return prev + a * (next - prev);
}

const FRAME_MS = 1000 / 60;

/**
 * One Euro filter (Casiez et al.).
 *
 * A still hand is smoothed hard, so the arrow does not shake. A moving hand
 * gets a high cutoff, so the arrow keeps up and does not float behind.
 * `minCutoff` is the steady cutoff in Hz; `beta` adds speed-adaptive lift.
 */
export function createOneEuroFilter(options = {}) {
  const minCutoff = clamp(options.minCutoff ?? 1, 0.05, 30);
  const beta = clamp(options.beta ?? 0, 0, 30);
  const dCutoff = clamp(options.dCutoff ?? 2, 0.05, 30);
  let value = null;
  let slope = 0;
  let lastAt = 0;
  const alphaOf = (cutoff, dt) => 1 / (1 + 1 / (2 * Math.PI * cutoff) / dt);
  return {
    filter(next, at) {
      const t = Number.isFinite(at) ? at : lastAt + FRAME_MS;
      if (value === null) {
        value = next;
        lastAt = t;
        slope = 0;
        return value;
      }
      const dt = Math.max(0.001, Math.min(0.25, (t - lastAt) / 1000));
      lastAt = t;
      const rawSlope = (next - value) / dt;
      slope += alphaOf(dCutoff, dt) * (rawSlope - slope);
      const a = alphaOf(minCutoff + beta * Math.abs(slope), dt);
      value += a * (next - value);
      return value;
    },
    reset() {
      value = null;
      slope = 0;
      lastAt = 0;
    },
    get value() {
      return value;
    },
  };
}

/** The smoothing slider becomes a One Euro cutoff. Higher = calmer, slower. */
export function cutoffForSmoothing(smoothing) {
  const s = clamp(smoothing, 0, 0.9);
  // 0 → 8 Hz (nearly raw), 0.9 → 0.7 Hz (very calm).
  return 8 * Math.pow(0.0875, s / 0.9);
}

/** More smoothing needs a stronger speed lift, or the arrow would trail. */
export function betaForSmoothing(smoothing) {
  return 0.5 + 2.5 * clamp(smoothing, 0, 0.9);
}

/**
 * Follow a point with an adaptive filter and a jump guard.
 * A wrong landmark reading cannot throw the arrow across the screen, and a
 * still hand stops the arrow instead of letting it crawl.
 */
export function createSmoother(options = {}) {
  let smoothing = clamp(options.smoothing ?? DEFAULT_SETTINGS.smoothing, 0, 0.9);
  let maxSpeed = clamp(options.maxSpeed ?? 8, 1, 40);
  let deadband = clamp(options.deadband ?? 0.0008, 0, 0.02);
  let fx = null;
  let fy = null;
  let x = null;
  let y = null;
  let lastAt = -1;

  const build = () => {
    const minCutoff = cutoffForSmoothing(smoothing);
    const beta = betaForSmoothing(smoothing);
    fx = createOneEuroFilter({ minCutoff, beta, dCutoff: 2 });
    fy = createOneEuroFilter({ minCutoff, beta, dCutoff: 2 });
  };
  build();

  return {
    push(point, at) {
      const tx = clamp01(point?.x);
      const ty = clamp01(point?.y);
      const t = Number.isFinite(at) ? at : lastAt >= 0 ? lastAt + FRAME_MS : 0;
      if (x === null || y === null) {
        x = tx;
        y = ty;
        lastAt = t;
        fx.filter(tx, t);
        fy.filter(ty, t);
        return { x, y };
      }
      const dt = Math.max(0.001, Math.min(0.3, (t - lastAt) / 1000));
      lastAt = t;
      // A real hand cannot cross the screen many times per second.
      const maxStep = Math.max(0.04, maxSpeed * dt);
      const dx = tx - x;
      const dy = ty - y;
      const dist = Math.hypot(dx, dy);
      let gx = tx;
      let gy = ty;
      if (dist > maxStep) {
        const k = maxStep / dist;
        gx = x + dx * k;
        gy = y + dy * k;
      }
      const nx = fx.filter(gx, t);
      const ny = fy.filter(gy, t);
      // Keep the arrow dead still while the hand shakes in place.
      if (Math.hypot(nx - x, ny - y) >= deadband) {
        x = nx;
        y = ny;
      }
      return { x, y };
    },
    /** Place the arrow at once, with no catch-up glide. */
    snap(point) {
      x = clamp01(point?.x);
      y = clamp01(point?.y);
      build();
      return { x, y };
    },
    /** Use after freeze, calibration or a lost hand, so the arrow cannot glide. */
    reset() {
      x = null;
      y = null;
      lastAt = -1;
      build();
    },
    get value() {
      return x === null ? null : { x, y };
    },
    setSmoothing(value) {
      smoothing = clamp(value, 0, 0.9);
      build();
    },
  };
}

/**
 * The Pointer Intent Router.
 *
 * States: enabled (engine running), paused (user paused both engines),
 * frozen (user said "freeze": pointer sits still), halted (emergency stop).
 */
export function createRouter(initialSettings) {
  let settings = { ...DEFAULT_SETTINGS, ...normalizeSettings(initialSettings) };
  settings.calibration = normalizeCalibration(settings.calibration);
  const state = {
    enabled: false,
    paused: false,
    frozen: false,
    halted: false,
    pressOwner: null,
    /** Which mouse buttons the router believes are held. */
    buttons: { left: false, right: false },
    lastIntent: "",
    lastSource: "",
    lastReason: "",
    lastAt: 0,
  };

  const clearButtons = () => {
    state.buttons.left = false;
    state.buttons.right = false;
    state.pressOwner = null;
  };
  const lastAtByType = Object.create(null);
  const lastSourceByType = Object.create(null);

  const deny = (reason) => ({ allowed: false, reason });
  const allow = (reason, extra) => ({ allowed: true, reason, ...(extra || {}) });

  function setEnabled(on) {
    state.enabled = !!on;
    if (!state.enabled) {
      state.paused = false;
      clearButtons();
    } else {
      state.halted = false;
      state.paused = false;
    }
  }

  function setPaused(on) {
    state.paused = !!on;
    if (state.paused) clearButtons();
  }

  function setFrozen(on) {
    state.frozen = !!on;
  }

  function reset() {
    state.enabled = false;
    state.paused = false;
    state.frozen = false;
    state.halted = false;
    clearButtons();
    state.lastIntent = "";
    state.lastSource = "";
    state.lastReason = "";
  }

  function setSettings(patch) {
    const clean = normalizeSettings(patch);
    settings = { ...settings, ...clean };
    return settings;
  }

  function submit(intent, source, at = Date.now()) {
    const type = intent && intent.type;
    const time = Number.isFinite(at) ? at : Date.now();
    if (!INTENTS.includes(type)) return { ...deny("unknown"), intent };
    // "ui" is a panel button: a direct user command, not an input engine.
    if (source !== "gesture" && source !== "voice" && source !== "ui") return { ...deny("bad-source"), intent };

    // Emergency stop always works, from any engine, in any state.
    if (type === "stop") {
      state.halted = true;
      state.enabled = false;
      state.paused = false;
      state.frozen = false;
      clearButtons();
      state.lastIntent = type;
      state.lastSource = source;
      state.lastReason = "stop";
      state.lastAt = time;
      return { ...allow("stop"), intent: { ...intent, release: true } };
    }

    if (type === "resume") {
      if (state.halted) return deny("halted");
      if (!state.enabled) return deny("off");
      state.frozen = false;
      state.paused = false;
      state.lastIntent = type;
      state.lastSource = source;
      state.lastReason = "resume";
      state.lastAt = time;
      return { ...allow("resume"), intent };
    }

    if (!state.enabled) return deny("off");
    if (state.paused) return deny("paused");

    if (type === "freeze") {
      state.frozen = true;
      clearButtons();
      state.lastIntent = type;
      state.lastSource = source;
      state.lastReason = "freeze";
      state.lastAt = time;
      return { ...allow("freeze"), intent: { ...intent, release: true } };
    }

    if (state.frozen) return deny("frozen");

    // Optional advanced modes: gesture only or voice only. A panel button works in both.
    if (source !== "ui") {
      if (settings.mode === "voice" && source === "gesture") return deny("mode");
      if (settings.mode === "gesture" && source === "voice") return deny("mode");
    }

    const isPress = PRESS_INTENTS.includes(type);
    const isRelease = RELEASE_INTENTS.includes(type);
    const button = type === "right-press" || type === "right-release" || intent?.button === "right" ? "right" : "left";

    // One engine owns the buttons while it holds one. The other engine waits.
    if (state.pressOwner) {
      if (source !== state.pressOwner) return deny("conflict");
      if (type === "move" || type === "move-by") {
        state.lastIntent = type;
        state.lastSource = source;
        state.lastReason = "drag-move";
        state.lastAt = time;
        return { ...allow("drag-move"), intent };
      }
      if (isRelease) {
        clearButtons();
        state.lastIntent = type;
        state.lastSource = source;
        state.lastReason = "drop";
        state.lastAt = time;
        return { ...allow("drop"), intent };
      }
      // A second press while a button is held is never sent.
      return deny(isPress ? "already-held" : "conflict");
    }

    if (isRelease) return deny("no-drag");

    if (type === "move" || type === "move-by") {
      state.lastIntent = type;
      state.lastSource = source;
      state.lastReason = "move";
      state.lastAt = time;
      return { ...allow("move"), intent };
    }

    // A press is a deliberate hold, not a repeat action: no cooldown, and the
    // owner lock above already stops a duplicate down.
    if (!isPress) {
      const cooldown = type === "scroll" ? settings.scrollCooldownMs : settings.clickCooldownMs;
      const lastAt = lastAtByType[type] || 0;
      // Another engine acted a moment ago: keep the two engines apart first.
      if (lastSourceByType[type] && lastSourceByType[type] !== source && time - lastAt < settings.sourceLockMs) {
        return deny("conflict");
      }
      if (time - lastAt < cooldown) return deny("cooldown");
    }

    if (isPress) {
      state.pressOwner = source;
      state.buttons[button] = true;
    }

    lastAtByType[type] = time;
    lastSourceByType[type] = source;
    state.lastIntent = type;
    state.lastSource = source;
    state.lastReason = "ok";
    state.lastAt = time;
    return { ...allow("ok"), intent };
  }

  return {
    submit,
    setEnabled,
    setPaused,
    setFrozen,
    reset,
    setSettings,
    get settings() {
      return { ...settings };
    },
    get snapshot() {
      return { ...state, buttons: { ...state.buttons } };
    },
  };
}

/* ————— Voice ————— */

const FILLERS = [
  "please",
  "radha",
  "hey radha",
  "victor",
  "hey victor",
  "dr doom",
  "now",
  "kindly",
  "the mouse",
  "the pointer",
  "the cursor",
  "mouse",
  "pointer",
  "cursor",
];

function clean(text) {
  let out = String(text || "")
    .toLowerCase()
    .replace(/[.,!?;:"']/g, " ")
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

const CONSEQUENTIAL = [
  { re: /\b(shut ?down|power off|turn off the (pc|computer)|restart|reboot|sleep)\b/, label: "Restart or shut down the computer" },
  { re: /\b(delete|remove|erase|uninstall|format)\b/, label: "Delete or remove something" },
  { re: /\b(send|post|publish|pay|transfer|buy)\b/, label: "Send, publish or pay" },
  { re: /\b(close (all|everything)|quit everything|kill)\b/, label: "Close every window" },
  { re: /\b(sign out|log out|lock)\b/, label: "Sign out or lock the computer" },
];

const AMBIGUOUS_VERBS =
  /\b(click|press|tap|move|go|drag|drop|scroll|open|close|select|choose|type|say|show|switch|change|make)\b/;

const DIRECTIONS = {
  left: "left",
  right: "right",
  up: "up",
  down: "down",
  top: "up",
  bottom: "down",
  forward: "up",
  back: "down",
};

function intent(type, extra) {
  return { type, ...(extra || {}) };
}

/**
 * Read one spoken sentence.
 *
 * Returns one of:
 *  - { kind: "intent", intent, confidence, phrase }        run it
 *  - { kind: "confirm", phrase, question, label }          ask the user first
 *  - { kind: "ambiguous", phrase }                          do nothing, say why
 *  - { kind: "low-confidence", phrase, confidence }         do nothing
 *  - { kind: "ignored" }                                    empty speech
 *
 * A command must match a known pointer phrase as a whole sentence, so
 * "click the thing on the left" is never guessed.
 */
export function parseVoiceCommand(text, confidence, settings) {
  const opts = { ...DEFAULT_SETTINGS, ...normalizeSettings(settings) };
  const phrase = clean(text);
  const conf = Number.isFinite(confidence) ? clamp(confidence, 0, 1) : 0.9;
  if (!phrase) return { kind: "ignored" };
  if (conf < opts.speechConfidence) return { kind: "low-confidence", phrase, confidence: conf };

  for (const rule of CONSEQUENTIAL) {
    if (rule.re.test(phrase)) {
      return {
        kind: "confirm",
        phrase,
        label: rule.label,
        question: `You said “${phrase}”. That is outside pointer control. Do you want Victor to do it?`,
      };
    }
  }

  if (/^(emergency )?stop( everything| all| listening| control)?$/.test(phrase) || /^halt$/.test(phrase)) {
    return { kind: "intent", intent: intent("stop"), confidence: conf, phrase };
  }
  if (/^(freeze|freeze pointer|hold|pause)( the pointer| pointer control)?$/.test(phrase)) {
    return { kind: "intent", intent: intent("freeze"), confidence: conf, phrase };
  }
  if (/^(resume|unfreeze|continue|carry on|resume pointer)( control)?$/.test(phrase)) {
    return { kind: "intent", intent: intent("resume"), confidence: conf, phrase };
  }
  if (/^(double click|double tap|open it|open this)$/.test(phrase)) {
    return { kind: "intent", intent: intent("double-click"), confidence: conf, phrase };
  }
  if (/^(right click|right click here|context menu|secondary click)$/.test(phrase)) {
    return { kind: "intent", intent: intent("right-click"), confidence: conf, phrase };
  }
  if (/^((left )?click|tap|click here|press)$/.test(phrase)) {
    return { kind: "intent", intent: intent("click"), confidence: conf, phrase };
  }
  if (/^(start drag|drag|hold mouse|hold the button|press and hold)$/.test(phrase)) {
    return { kind: "intent", intent: intent("drag"), confidence: conf, phrase };
  }
  if (/^(drop|release|let go|drop it|stop drag)$/.test(phrase)) {
    return { kind: "intent", intent: intent("drop"), confidence: conf, phrase };
  }

  const scroll = phrase.match(/^(scroll|page) (up|down)(?: (?:by )?(\d{1,3}))?$/);
  if (scroll) {
    const amount = scroll[3] ? clamp(Number(scroll[3]), 1, 15) : scroll[1] === "page" ? 5 : 3;
    const delta = scroll[2] === "up" ? amount * 120 : -amount * 120;
    return { kind: "intent", intent: intent("scroll", { delta }), confidence: conf, phrase };
  }

  if (/^(move to|go to|center|centre)( the)?( center| centre| middle)$/.test(phrase) || /^center( the)?( pointer| cursor| mouse)$/.test(phrase)) {
    return { kind: "intent", intent: intent("move", { x: 0.5, y: 0.5, absolute: true }), confidence: conf, phrase };
  }

  const corner = phrase.match(/^(move to|go to)( the)? (top|bottom)( left| right)?( corner)?$/);
  if (corner) {
    const y = corner[3] === "top" ? 0.05 : 0.95;
    const x = corner[4]?.includes("left") ? 0.05 : corner[4]?.includes("right") ? 0.95 : 0.5;
    return { kind: "intent", intent: intent("move", { x, y, absolute: true }), confidence: conf, phrase };
  }

  const move = phrase.match(/^(?:move|go)( (?:the )?(?:mouse|pointer|cursor))? (left|right|up|down)(?: (?:by )?(\d{1,4}))?$/);
  if (move) {
    const dir = DIRECTIONS[move[2]];
    const amount = move[3] ? clamp(Number(move[3]), 10, 2000) : 160;
    const dx = dir === "left" ? -amount : dir === "right" ? amount : 0;
    const dy = dir === "up" ? -amount : dir === "down" ? amount : 0;
    return { kind: "intent", intent: intent("move-by", { dx, dy }), confidence: conf, phrase };
  }

  if (AMBIGUOUS_VERBS.test(phrase)) {
    return { kind: "ambiguous", phrase };
  }
  return { kind: "ambiguous", phrase };
}

export function describeIntent(intent) {
  const type = intent?.type;
  switch (type) {
    case "move":
      return "Move the pointer";
    case "move-by":
      return "Nudge the pointer";
    case "click":
      return "Click";
    case "double-click":
      return "Double click";
    case "right-click":
      return "Right click";
    case "press":
    case "drag":
      return "Left button down";
    case "right-press":
      return "Right button down";
    case "release":
    case "drop":
      return "Button released";
    case "right-release":
      return "Right button released";
    case "scroll":
      return "Scroll";
    case "freeze":
      return "Freeze";
    case "resume":
      return "Resume";
    case "stop":
      return "Emergency stop";
    default:
      return "Nothing";
  }
}

/* ————— Synthetic hand: developer test feed ————— */

/** Poses the test feed can show. "none" means the hand left the camera. */
export const SIM_POSES = ["point", "pinch", "fist", "thumb", "palm", "victory", "none"];

/**
 * Build 21 landmark points for one named pose, centred on a point in 0..1.
 * The shape is close to a real MediaPipe reading, so the same classifier runs.
 * It is only used by the developer test feed and by the tests.
 */
export function buildSimHand(pose = "point", point = { x: 0.5, y: 0.5 }, size = 1) {
  const s = clamp(size, 0.4, 2.5);
  const out = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  const put = (i, x, y) => {
    out[i] = { x, y, z: 0 };
  };

  const fingers = [
    { mcp: 5, x: 0.035, y: -0.1 },
    { mcp: 9, x: 0.012, y: -0.11 },
    { mcp: 13, x: -0.012, y: -0.105 },
    { mcp: 17, x: -0.038, y: -0.095 },
  ];
  const shapes = {
    point: [true, false, false, false],
    pinch: [true, false, false, false],
    fist: [false, false, false, false],
    thumb: [false, false, false, false],
    palm: [true, true, true, true],
    victory: [true, true, false, false],
  };
  const shape = shapes[pose] || shapes.point;

  fingers.forEach((f, k) => {
    const bx = f.x * s;
    const by = f.y * s;
    put(f.mcp, bx, by);
    if (shape[k]) {
      put(f.mcp + 1, bx, by - 0.055 * s);
      put(f.mcp + 2, bx, by - 0.095 * s);
      put(f.mcp + 3, bx, by - 0.127 * s);
    } else {
      // A folded finger comes back towards the palm, so its tip is near the wrist.
      put(f.mcp + 1, bx, by - 0.05 * s);
      put(f.mcp + 2, bx, by - 0.035 * s);
      put(f.mcp + 3, bx, by + 0.005 * s);
    }
  });

  if (pose === "pinch") {
    // The thumb tip meets the index tip, and the index still reaches forward.
    put(1, 0.05 * s, -0.03 * s);
    put(2, 0.068 * s, -0.1 * s);
    put(3, 0.05 * s, -0.18 * s);
    put(4, 0.035 * s, -0.223 * s);
  } else if (pose === "thumb" || pose === "palm" || pose === "victory") {
    put(1, 0.06 * s, -0.02 * s);
    put(2, 0.1 * s, -0.035 * s);
    put(3, 0.14 * s, -0.05 * s);
    put(4, 0.175 * s, -0.06 * s);
  } else {
    put(1, 0.055 * s, -0.015 * s);
    put(2, 0.06 * s, -0.04 * s);
    put(3, 0.035 * s, -0.06 * s);
    put(4, 0.005 * s, -0.075 * s);
  }

  // Move the shape so the fingertip (or the palm for other poses) sits on the point.
  const anchor = pose === "point" || pose === "pinch" ? 8 : 9;
  const dx = clamp01(point?.x ?? 0.5) - out[anchor].x;
  const dy = clamp01(point?.y ?? 0.5) - out[anchor].y;
  out.forEach((p) => {
    p.x = clamp(p.x + dx, 0.02, 0.98);
    p.y = clamp(p.y + dy, 0.02, 0.98);
  });
  return out;
}

/** The model label that goes with a test pose. */
export function simGestureLabel(pose) {
  switch (pose) {
    case "fist":
      return "Closed_Fist";
    case "palm":
      return "Open_Palm";
    case "victory":
      return "Victory";
    case "thumb":
      return "Thumb_Up";
    case "point":
    case "pinch":
      return "Pointing_Up";
    default:
      return "None";
  }
}

/* ————— Hand reading: pointing, gesture, no hand ————— */

/** A fingertip counts as out when it is clearly farther from the wrist. */
export function fingerStates(hand) {
  if (!Array.isArray(hand) || hand.length < 21) return null;
  const d = (a, b) => Math.hypot(hand[a].x - hand[b].x, hand[a].y - hand[b].y);
  const palm = Math.max(0.02, d(0, 9));
  const out = (tip, pip) => d(0, tip) > d(0, pip) * 1.06;
  return {
    index: out(8, 6),
    middle: out(12, 10),
    ring: out(16, 14),
    pinky: out(20, 18),
    // How far each finger is from the out/folded line, as a ratio. Used only
    // for the confidence readout, so a clear hand scores higher.
    margin: {
      index: d(0, 8) / Math.max(0.001, d(0, 6)),
      middle: d(0, 12) / Math.max(0.001, d(0, 10)),
      ring: d(0, 16) / Math.max(0.001, d(0, 14)),
      pinky: d(0, 20) / Math.max(0.001, d(0, 18)),
    },
    thumb: d(4, 17) / palm > 0.95,
    // In a closed fist the index tip sits back near the palm. A real pinch
    // reaches forward, so this tells a pinch apart from a fist.
    indexForward: d(0, 8) > d(0, 5) * 1.03,
    palm,
    pinch: d(4, 8) / palm,
    tip: hand[8],
    center: hand[9],
  };
}

/**
 * Read one hand and name what it shows.
 * The pointing check needs the index finger out and the other three folded, so
 * a victory sign or an open palm never drags the arrow.
 */
export function classifyHand(hand, modelGesture = "") {
  const f = fingerStates(hand);
  if (!f) {
    return { present: false, gesture: "none", pointing: false, fist: false, palm: false, victory: false, thumb: false, pinch: false, confidence: 0, indexForward: false, pinchRatio: 1 };
  }
  const { index, middle, ring, pinky } = f;
  const pointShape = index && !middle && !ring && !pinky;
  const fist = !index && !middle && !ring && !pinky;
  const palmShape = index && middle && ring && pinky;
  const victory = index && middle && !ring && !pinky;
  const thumb = fist && f.thumb;
  const pinch = f.pinch < 0.42 && f.indexForward && modelGesture !== "Closed_Fist";
  // Confidence is the distance of each finger from its threshold, so a clear
  // shape reads high and a half-open hand reads low.
  const marginOf = (r) => clamp01(Math.abs(r - 1) / 0.3);
  const shapeConfidence = (marginOf(f.margin.index) + marginOf(f.margin.middle) + marginOf(f.margin.ring) + marginOf(f.margin.pinky)) / 4;
  const pinchConfidence = clamp01((0.62 - f.pinch) / 0.32);
  const confidence = pinch ? Math.round(pinchConfidence * 100) / 100 : Math.round(shapeConfidence * 100) / 100;
  let gesture = "open";
  if (pointShape) gesture = "point";
  else if (victory) gesture = "victory";
  else if (palmShape) gesture = "palm";
  else if (fist) gesture = thumb ? "thumb" : "fist";
  else if (index) gesture = "point";
  if (pinch) gesture = "pinch";
  if (gesture === "open" && modelGesture === "Pointing_Up") gesture = "point";
  return {
    present: true,
    gesture,
    pointing: pointShape,
    fist,
    palm: palmShape,
    victory,
    thumb,
    pinch,
    confidence,
    indexForward: f.indexForward,
    pinchRatio: f.pinch,
    tip: f.tip,
    center: f.center,
  };
}

/**
 * The hand state machine.
 *
 *  pointing → only the index fingertip moves the arrow
 *  gesture  → the arrow stays, the gesture runs where the arrow is
 *  idle     → no hand: the arrow stays exactly where it stopped
 *
 * Events are one-shot: a pinch gives one click, a held pinch gives one drag,
 * a held fist gives one freeze. Nothing fires again on the next frame.
 */
/** Hand scroll tuning. The hand speed becomes a smooth wheel speed in units per second. */
const SCROLL_GAIN = 1500;
const SCROLL_MAX_RATE = 1500;
/** Below this hand speed (frame heights per second) the hand counts as still. */
const SCROLL_DEADZONE = 0.02;
/** Time constants for the hand position and speed filters, in seconds. */
const SCROLL_POSITION_TAU = 0.035;
const SCROLL_SPEED_TAU = 0.06;
/** A pause longer than this re-anchors the scroll, so the page does not jump. */
const SCROLL_RESUME_GAP = 0.25;

export function createHandGate(options = {}) {
  const opt = {
    dragHoldMs: DEFAULT_SETTINGS.dragHoldMs,
    clickCooldownMs: DEFAULT_SETTINGS.clickCooldownMs,
    scrollCooldownMs: DEFAULT_SETTINGS.scrollCooldownMs,
    freezeHoldMs: 700,
    resumeHoldMs: 700,
    pinchOn: DEFAULT_SETTINGS.pinchOn,
    pinchOff: DEFAULT_SETTINGS.pinchOff,
    rightClickHoldMs: DEFAULT_SETTINGS.rightClickHoldMs,
    doubleClickWindowMs: DEFAULT_SETTINGS.doubleClickWindowMs,
    gestureRightClick: DEFAULT_SETTINGS.gestureRightClick,
    gestureScroll: DEFAULT_SETTINGS.gestureScroll,
    gestureFreeze: DEFAULT_SETTINGS.gestureFreeze,
    gestureResume: DEFAULT_SETTINGS.gestureResume,
    ...options,
  };

  let state = "idle";
  let phase = "IDLE";
  let gesture = "none";
  let pinching = false;
  let pinchFrames = 0;
  let pinchAt = 0;
  let dragging = false;
  let lastClickAt = 0;
  let holdName = "";
  let holdSince = 0;
  let holdDone = false;
  let scrollSmoothY = null;
  let scrollLastAt = 0;
  let scrollSpeed = 0;
  let scrollRate = 0;
  let confidence = 0;
  let clock = 0;
  // The pointer is a small state machine. Every change is kept, so the panel
  // can show why the pointer did what it did.
  const transitions = [];
  const MAX_LOG = 26;

  function setPhase(next, at, reason) {
    if (next === phase) return;
    transitions.unshift({ from: phase, to: next, at, reason });
    if (transitions.length > MAX_LOG) transitions.pop();
    phase = next;
  }

  function reset(reason = "reset") {
    state = "idle";
    gesture = "none";
    pinching = false;
    pinchFrames = 0;
    pinchAt = 0;
    dragging = false;
    holdName = "";
    holdSince = 0;
    holdDone = false;
    scrollSmoothY = null;
    scrollLastAt = 0;
    scrollSpeed = 0;
    scrollRate = 0;
    confidence = 0;
    setPhase("IDLE", clock, reason);
  }

  function endDrag(events) {
    if (!dragging) return;
    dragging = false;
    events.push({ type: "drop" });
  }

  function update(hand, at, live = {}) {
    const now = Number.isFinite(at) ? at : Date.now();
    const events = [];

    clock = now;

    if (!hand || !Array.isArray(hand) || hand.length < 21) {
      endDrag(events);
      reset("no-hand");
      setPhase(live.frozen ? "PAUSED" : "IDLE", now, "no-hand");
      return { state: "idle", gesture: "none", point: null, events, dragging: false, present: false, pinch: 0, phase, confidence: 0, scrollRate: 0 };
    }

    const c = classifyHand(hand, live.model || "");
    const tip = c.tip ? { x: c.tip.x, y: c.tip.y } : null;
    confidence = c.confidence || 0;
    const dragHoldMs = live.dragHoldMs ?? opt.dragHoldMs;
    const clickCooldownMs = live.clickCooldownMs ?? opt.clickCooldownMs;
    const pinchOn = live.pinchOn ?? opt.pinchOn;
    const pinchOff = Math.max(pinchOn + 0.05, live.pinchOff ?? opt.pinchOff);
    const doubleWindow = live.doubleClickWindowMs ?? opt.doubleClickWindowMs;
    const rightHold = live.rightClickHoldMs ?? opt.rightClickHoldMs;
    const rightGesture = live.gestureRightClick ?? opt.gestureRightClick;
    const scrollGesture = live.gestureScroll ?? opt.gestureScroll;
    const freezeGesture = live.gestureFreeze ?? opt.gestureFreeze;
    const resumeGesture = live.gestureResume ?? opt.gestureResume;

    // Pinch with hysteresis, so one pinch is one event. A closed fist has the
    // thumb near the folded index finger, so it must never count as a pinch.
    const closing = c.indexForward && c.pinchRatio < pinchOn && (live.model || "") !== "Closed_Fist";
    const opened = c.pinchRatio > pinchOff || !c.indexForward;
    if (!pinching) {
      if (closing) {
        pinchFrames += 1;
        if (pinchFrames >= 2) {
          pinching = true;
          pinchAt = now;
        }
      } else {
        pinchFrames = 0;
      }
    } else if (opened) {
      pinching = false;
      pinchFrames = 0;
      if (dragging) {
        endDrag(events);
      } else if (now - pinchAt <= dragHoldMs) {
        // A short pinch is a click. Two quick pinches are one double click.
        const gap = now - lastClickAt;
        const isDouble = lastClickAt > 0 && gap <= doubleWindow;
        if (isDouble || gap >= clickCooldownMs) {
          // Reset after a double, so a third pinch starts a new pair.
          lastClickAt = isDouble ? 0 : now;
          events.push({ type: isDouble ? "double-click" : "click" });
        } else {
          lastClickAt = now;
        }
      }
    } else if (!dragging && now - pinchAt > dragHoldMs) {
      dragging = true;
      events.push({ type: "drag" });
    }

    if (pinching) {
      state = "gesture";
      gesture = "pinch";
      holdName = "";
      holdDone = false;
      scrollSmoothY = null;
      scrollSpeed = 0;
      scrollRate = 0;
      setPhase(dragging ? "DRAGGING" : "PRESSING", now, dragging ? "pinch-held" : "pinch");
      return { state, gesture, point: tip, events, dragging, present: true, pinch: c.pinchRatio, phase, confidence, scrollRate: 0 };
    }

    // Stay pointing while the index stays out, so one shaky frame is not a stop.
    const keepPointing =
      state === "pointing" && c.index && !c.fist && !c.palm && !c.victory && !c.thumb;
    if (c.pointing || keepPointing) {
      state = "pointing";
      gesture = "point";
      holdName = "";
      holdDone = false;
      scrollSmoothY = null;
      scrollSpeed = 0;
      scrollRate = 0;
      setPhase("POINTING", now, "index");
      return { state, gesture, point: tip, events, dragging: false, present: true, pinch: c.pinchRatio, phase, confidence, scrollRate: 0 };
    }

    state = "gesture";
    gesture = c.gesture;

    if (gesture !== holdName) {
      holdName = gesture;
      holdSince = now;
      holdDone = false;
    }

    if (gesture === freezeGesture && !holdDone && now - holdSince >= opt.freezeHoldMs) {
      holdDone = true;
      events.push({ type: "freeze" });
    }
    if (gesture === resumeGesture && !holdDone && now - holdSince >= opt.resumeHoldMs) {
      holdDone = true;
      events.push({ type: "resume" });
    }
    // The right-click gesture fires once per hold, never on every frame.
    if (gesture === rightGesture && !holdDone && now - holdSince >= rightHold) {
      holdDone = true;
      events.push({ type: "right-click" });
    }

    // The scroll gesture gives a smooth wheel speed from the hand speed.
    // Hand down scrolls the page down (negative wheel units).
    scrollRate = 0;
    if (gesture === scrollGesture && scrollGesture !== "none" && c.center) {
      const y = c.center.y;
      const atSec = now / 1000;
      if (scrollSmoothY === null || atSec - scrollLastAt > SCROLL_RESUME_GAP) {
        // First frame, or the hand came back after a gap: start slow, no jump.
        scrollSmoothY = y;
        scrollLastAt = atSec;
        scrollSpeed = 0;
      } else {
        const dt = atSec - scrollLastAt;
        if (dt >= 0.004) {
          scrollLastAt = atSec;
          const step = Math.min(0.2, dt);
          const posAlpha = 1 - Math.exp(-step / SCROLL_POSITION_TAU);
          const nextY = scrollSmoothY + posAlpha * (y - scrollSmoothY);
          const rawSpeed = (nextY - scrollSmoothY) / step;
          scrollSmoothY = nextY;
          const speedAlpha = 1 - Math.exp(-step / SCROLL_SPEED_TAU);
          scrollSpeed += speedAlpha * (rawSpeed - scrollSpeed);
          if (Math.abs(scrollSpeed) < SCROLL_DEADZONE) scrollSpeed = 0;
          scrollRate = Math.max(-SCROLL_MAX_RATE, Math.min(SCROLL_MAX_RATE, -scrollSpeed * SCROLL_GAIN));
          if (Math.abs(scrollRate) < 1) scrollRate = 0;
        }
      }
    }

    setPhase(gesture === scrollGesture && scrollGesture !== "none" ? "SCROLLING" : "GESTURE_DETECTED", now, gesture);
    return { state, gesture, point: tip, events, dragging: false, present: true, pinch: c.pinchRatio, phase, confidence, scrollRate };
  }

  return {
    update,
    reset,
    /** Mark an external fault, so the panel can show ERROR. */
    fail(at, reason = "error") {
      clock = Number.isFinite(at) ? at : clock;
      setPhase("ERROR", clock, reason);
    },
    get state() {
      return state;
    },
    get phase() {
      return phase;
    },
    get dragging() {
      return dragging;
    },
    /** The last state changes, newest first. */
    get log() {
      return transitions.map((t) => ({ ...t }));
    },
  };
}
