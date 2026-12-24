/**
 * Victor hands-free pointer engine.
 *
 * One master switch starts two input engines:
 *  - the webcam hand tracker (MediaPipe, runs on this PC)
 *  - the microphone command listener (Web Speech, or ElevenLabs Scribe)
 *
 * Both send pointer intents to one router. The router decides what may run, so
 * a voice click and a gesture click cannot fight over the mouse button.
 *
 * Pointer operations go through the typed `window.radha.pointer*` bridge.
 * No shell command is used.
 */

import { bridge } from "./bridge";
import {
  buildSimHand,
  createHandGate,
  DEFAULT_SETTINGS,
  createRouter,
  createSmoother,
  describeIntent,
  mapPoint,
  parseVoiceCommand,
  simGestureLabel,
  SIM_POSES,
  type HandsFreeIntent,
  type HandsFreeSettings,
  type HandsFreeMode,
  type SimPose,
} from "./handsfreeCore.mjs";

export { SIM_POSES, DEFAULT_SETTINGS };
export type { SimPose };
import {
  setHandSink,
  setOverlayCursor,
  startCamera,
  stopCamera,
  vision,
  type HandFrame,
  type VisionStatus,
} from "./vision";
import {
  dictationSupported,
  dictatingNow,
  languageCode,
  startDictation,
  stopDictation,
  stopListening,
  voiceConversationOwner,
} from "./voice";
import { pointerArbiter } from "./inputArbiter.mjs";
import { handleVoicePointerUtterance, setGesturePointerActive } from "./voicePointer";

export type HandsFreeStatus = "off" | "starting" | "active" | "paused" | "frozen" | "halted" | "error";
export type MicStatus = "unknown" | "off" | "listening" | "ready" | "denied" | "error" | "unsupported";

export interface HandsFreeLogRow {
  id: string;
  text: string;
  tone: "ok" | "warn" | "error" | "info";
  ts: number;
}

export interface HandsFreeHand {
  present: boolean;
  state: "idle" | "pointing" | "gesture";
  gesture: string;
  /** Named state of the pointer machine: IDLE, POINTING, DRAGGING… */
  phase: string;
  /** 0..1: how clear the hand shape is to the reader. */
  confidence: number;
}

export interface HandsFreePerf {
  camera: number;
  tracking: number;
  pointer: number;
  /** Camera frame to mouse move, in milliseconds. */
  latency: number;
}

export type PointerActions =
  | "left-click"
  | "right-click"
  | "double-click"
  | "press"
  | "right-press"
  | "release"
  | "right-release"
  | "drag-start"
  | "drag-stop"
  | "scroll-up"
  | "scroll-down";

export interface HandsFreeSnapshot {
  status: HandsFreeStatus;
  enabled: boolean;
  paused: boolean;
  frozen: boolean;
  halted: boolean;
  mode: HandsFreeMode;
  settings: HandsFreeSettings;
  camera: { status: VisionStatus; error: string };
  mic: { status: MicStatus; detail: string };
  devices: { camera: number; mic: number };
  hand: HandsFreeHand;
  perf: HandsFreePerf;
  /** Which mouse buttons Windows has down right now. */
  buttons: { left: boolean; right: boolean };
  /** Developer test feed: fake hand frames, no camera needed. */
  sim: { on: boolean; pose: SimPose };
  listening: boolean;
  heard: string;
  lastIntent: string;
  lastSource: "" | "gesture" | "voice" | "ui";
  notice: string;
  error: string;
  pointerReady: boolean;
  screen: { width: number; height: number; scale: number } | null;
  cursor: { x: number; y: number } | null;
  calibrating: boolean;
  calibrationLeft: number;
  confirm: { phrase: string; label: string; question: string } | null;
  log: HandsFreeLogRow[];
}

const ROUTER_QUIET = new Set(["cooldown", "conflict", "move", "drag-move", "ok", "off", "paused", "frozen"]);

const nowId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

class HandsFreeStore {
  snapshot: HandsFreeSnapshot = {
    status: "off",
    enabled: false,
    paused: false,
    frozen: false,
    halted: false,
    mode: "both",
    settings: createRouter().settings,
    camera: { status: "off", error: "" },
    mic: { status: "unknown", detail: "" },
    devices: { camera: 0, mic: 0 },
    hand: { present: false, state: "idle", gesture: "none", phase: "IDLE", confidence: 0 },
    perf: { camera: 0, tracking: 0, pointer: 0, latency: 0 },
    buttons: { left: false, right: false },
    sim: { on: false, pose: "point" },
    listening: false,
    heard: "",
    lastIntent: "",
    lastSource: "",
    notice: "",
    error: "",
    pointerReady: false,
    screen: null,
    cursor: null,
    calibrating: false,
    calibrationLeft: 0,
    confirm: null,
    log: [],
  };

  private listeners = new Set<(s: HandsFreeSnapshot) => void>();

  subscribe(fn: (s: HandsFreeSnapshot) => void) {
    this.listeners.add(fn);
    fn(this.snapshot);
    return () => {
      this.listeners.delete(fn);
    };
  }

  patch(part: Partial<HandsFreeSnapshot>) {
    this.snapshot = { ...this.snapshot, ...part };
    this.listeners.forEach((fn) => fn(this.snapshot));
  }

  log(text: string, tone: HandsFreeLogRow["tone"] = "info") {
    const row: HandsFreeLogRow = { id: nowId(), text, tone, ts: Date.now() };
    this.patch({ log: [row, ...this.snapshot.log].slice(0, 14) });
  }
}

export const handsfree = new HandsFreeStore();

const router = createRouter();
const smoother = createSmoother({ smoothing: router.settings.smoothing });
const gate = createHandGate();
let handSinkOn = false;
/** Real button state, kept in step with the Windows helper. */
const held = { left: false, right: false };
let lastPoint: { x: number; y: number } | null = null;
let targetPoint: { x: number; y: number } | null = null;
let targetActive = false;
let pointerLoop = 0;
let scrollLoop = 0;
let scrollTarget = 0;
let scrollSpeed = 0;
let scrollCarry = 0;
let scrollAt = 0;
/** How fast the wheel speed follows the hand, in seconds. */
const SCROLL_FOLLOW_TAU = 0.055;
/** Below this wheel speed (units per second) the scroll stops. */
const SCROLL_STOP_SPEED = 4;
let eventLabelAt = 0;
let lastHandSeenAt = 0;
let lastFrameAt = 0;
let latencyEma = 0;
let guardTimer = 0;
let stopKeyBound = false;
let calibrating = false;
let calibrationPoints: { x: number; y: number }[] = [];
let calibrationTimer = 0;
let language = "English";

/* Developer test feed: fake hand frames, no camera needed. */
let simOn = false;
let simPose: SimPose = "point";
let simFrame = 0;
let simStart = 0;
let simCount = 0;
let simAt = 0;
let simFps = 0;

/* Voice loop */
let voiceWanted = false;
let voiceMode: "web" | "dictation" = "web";
let turnBusy = false;
let restartTimer = 0;
let restartCount = 0;

function settingsNow(): HandsFreeSettings {
  return router.settings;
}

/** Restore saved settings from the user profile. */
export function loadSettings(saved: unknown) {
  if (!saved || typeof saved !== "object") return;
  const patch = { ...(saved as Partial<HandsFreeSettings>) };
  // Saved profiles from older builds kept the old 90 ms scroll gap. The wheel
  // now steps at the display rate, so drop that old value and use the new one.
  if (patch.scrollCooldownMs === 90) delete patch.scrollCooldownMs;
  router.setSettings(patch);
  smoother.setSmoothing(router.settings.smoothing);
  handsfree.patch({ settings: settingsNow(), mode: router.settings.mode });
}

export function setSettings(patch: Partial<HandsFreeSettings>) {
  router.setSettings(patch);
  const next = settingsNow();
  smoother.setSmoothing(next.smoothing);
  handsfree.patch({ settings: next, mode: next.mode });
  if (patch.mode && handsfree.snapshot.enabled) applyMode();
  void bridge()
    .savePrefs({ handsfree: next as unknown as Record<string, unknown> })
    .catch(() => undefined);
}

export function setLanguage(name: string) {
  language = name || "English";
}

export function setDataSink(data: { settings?: unknown } | null | undefined) {
  if (data?.settings) loadSettings(data.settings);
}

/* ————— Pointer output ————— */

function publishButtons() {
  handsfree.patch({ buttons: { ...held } });
}

/**
 * Press one button and keep it pressed.
 * Returns false when that button is already down: Windows never gets a second
 * mouse-down for the same button.
 */
function pressButton(button: "left" | "right"): boolean {
  if (held[button]) return false;
  held[button] = true;
  publishButtons();
  void bridge()
    .pointerDown(button)
    .then((res) => {
      if (res && res.ok === false) {
        held[button] = false;
        publishButtons();
        note(res.error || "Windows did not press the button.", "error");
      }
    })
    .catch(() => {
      held[button] = false;
      publishButtons();
      note("The press did not reach Windows.", "error");
    });
  return true;
}

/** Let one button go. A button that is not held is left alone. */
function releaseButton(button: "left" | "right"): boolean {
  if (!held[button]) return false;
  held[button] = false;
  publishButtons();
  void bridge()
    .pointerUp(button)
    .then((res) => {
      if (res && res.ok === false) note("Windows did not see the release. Press Stop.", "error");
    })
    .catch(() => undefined);
  return true;
}

/** Release every button. Used by stop, pause, freeze, camera loss and errors. */
function releaseButtons(reason = "") {
  if (!held.left && !held.right) return;
  held.left = false;
  held.right = false;
  publishButtons();
  void bridge().pointerReleaseAll().catch(() => undefined);
  if (reason) note(reason, "warn");
}

/** A click needs a free button, or the press and the click would mix. */
function clickAllowed(kind: string): boolean {
  if (held.left || held.right) {
    note(`A button is held. Release it before a ${kind}.`, "warn");
    return false;
  }
  return true;
}

function note(text: string, tone: HandsFreeLogRow["tone"] = "info") {
  handsfree.log(text, tone);
}

/**
 * The only way an intent reaches the system pointer.
 * Returns the router decision so the panel can show why nothing happened.
 */
function arbiterAction(intent: HandsFreeIntent): string {
  switch (intent.type) {
    case "move":
    case "move-by":
      return "move";
    case "click":
      return "click";
    case "double-click":
      return "double-click";
    case "right-click":
      return "right-click";
    case "press":
    case "drag":
      return "drag";
    case "right-press":
      return "right-press";
    case "release":
    case "drop":
    case "right-release":
      return "release";
    case "scroll":
      return "scroll";
    case "freeze":
    case "stop":
      return "stop";
    case "resume":
      return "move";
    default:
      return "other";
  }
}

function send(intent: HandsFreeIntent, source: "gesture" | "voice" | "ui") {
  const decision = router.submit(intent, source, performance.now());
  if (!decision.allowed) {
    if (!ROUTER_QUIET.has(decision.reason)) note(`Blocked: ${decision.reason}`, "warn");
    return decision;
  }
  // One mouse owner: the voice pointer and the hand gesture pointer must not
  // fight. Release and stop always pass so a button can never stay down.
  const gateDecision = pointerArbiter.request(source, arbiterAction(intent));
  if (!gateDecision.allowed) {
    if (gateDecision.reason !== "voice-priority" && gateDecision.reason !== "gesture-priority") {
      note(`Pointer busy: ${gateDecision.reason}`, "warn");
    }
    return { allowed: false, reason: gateDecision.reason } as typeof decision;
  }
  // A move happens up to 60 times a second. The panel only needs the label
  // once, or it would re-render on every camera frame. A click or a drag stays
  // on screen for a moment, so a person can read what just happened.
  const label = describeIntent(intent);
  const at = performance.now();
  // Move and scroll run many times a second. The panel only needs the label
  // once in a while, or it would re-render on every frame.
  if (intent.type === "move" || intent.type === "scroll") {
    if (at - eventLabelAt > 300 && handsfree.snapshot.lastIntent !== label) {
      handsfree.patch({ lastIntent: label, lastSource: source, notice: "" });
    }
  } else {
    eventLabelAt = at;
    handsfree.patch({ lastIntent: label, lastSource: source, notice: "" });
  }

  switch (intent.type) {
    case "move":
      if (typeof intent.x === "number" && typeof intent.y === "number") {
        bridge().pointerMove({ x: intent.x, y: intent.y });
      }
      break;
    case "move-by":
      void bridge()
        .pointerMoveBy({ dx: intent.dx || 0, dy: intent.dy || 0 })
        .catch(() => undefined);
      break;
    case "click":
      if (clickAllowed("click")) {
        void bridge().pointerClick().catch(() => undefined);
        note("Left click", "ok");
      }
      break;
    case "double-click":
      if (clickAllowed("double click")) {
        void bridge().pointerDouble().catch(() => undefined);
        note("Double click", "ok");
      }
      break;
    case "right-click":
      if (clickAllowed("right click")) {
        void bridge().pointerRight().catch(() => undefined);
        note("Right click", "ok");
      }
      break;
    case "press":
      if (pressButton(intent.button === "right" ? "right" : "left")) note("Left button down. It stays down until you release.", "ok");
      else note("The left button is already held.", "warn");
      break;
    case "right-press":
      if (pressButton("right")) note("Right button down. It stays down until you release.", "ok");
      else note("The right button is already held.", "warn");
      break;
    case "drag":
      if (pressButton("left")) note("Holding. Move, then release.", "ok");
      else note("The left button is already held.", "warn");
      break;
    case "release":
      if (releaseButton(intent.button === "right" ? "right" : "left")) note("Button released", "ok");
      else note("Nothing was pressed.", "warn");
      break;
    case "right-release":
      if (releaseButton("right")) note("Right button released", "ok");
      else note("The right button was not pressed.", "warn");
      break;
    case "drop":
      if (releaseButton("left")) note("Dropped", "ok");
      else note("Nothing was pressed.", "warn");
      break;
    case "scroll":
      void bridge().pointerWheel(intent.delta || 0).catch(() => undefined);
      break;
    case "freeze":
      releaseButtons("Frozen. Every button was released.");
      smoother.reset();
      stopScrollLoop();
      gate.reset();
      handsfree.patch({ frozen: true, status: "frozen" });
      note("Frozen. The pointer will not move.", "warn");
      break;
    case "resume":
      smoother.reset();
      handsfree.patch({ frozen: false, status: "active" });
      note("Resumed", "ok");
      break;
    default:
      break;
  }
  return decision;
}

/* ————— Gesture engine ————— */

/** 
 * Pointer speed, shown as "arrow updates per second".
 * Only the moves that reach the system count.
 */
let pointerPulses: number[] = [];
let perfAt = 0;
let displayAt = 0;

function countMove(now: number) {
  pointerPulses.push(now);
  if (pointerPulses.length > 90) pointerPulses.shift();
}

function pointerFps(now: number) {
  if (!pointerPulses.length) return 0;
  const span = Math.max(250, now - pointerPulses[0]);
  return Math.round((pointerPulses.length * 1000) / span);
}

/**
 * Move the arrow on the display refresh rate, not the camera rate.
 * It is the only place the arrow leaves the app.
 */
function ensurePointerLoop() {
  if (pointerLoop) return;
  const step = () => {
    const snaps = handsfree.snapshot;
    if (!snaps.enabled || snaps.paused || snaps.halted) {
      pointerLoop = 0;
      return;
    }
    pointerLoop = requestAnimationFrame(step);
    const now = performance.now();
    if (!targetActive || !targetPoint || snaps.frozen) return;
    const point = smoother.push(targetPoint, now);
    if (lastPoint && Math.hypot(point.x - lastPoint.x, point.y - lastPoint.y) < 0.0004) return;
    lastPoint = point;
    setOverlayCursor(point);
    send({ type: "move", x: point.x, y: point.y }, "gesture");
    countMove(now);
    // Time from the camera frame to this move. Shown as input latency.
    if (lastFrameAt) {
      const sample = now - lastFrameAt;
      if (sample >= 0 && sample < 500) latencyEma = latencyEma ? latencyEma * 0.8 + sample * 0.2 : sample;
    }
  };
  pointerLoop = requestAnimationFrame(step);
}

function stopPointerLoop() {
  if (pointerLoop) cancelAnimationFrame(pointerLoop);
  pointerLoop = 0;
  targetPoint = null;
  targetActive = false;
}

/**
 * Turn the hand speed into small wheel steps at the display rate.
 * A slow hand gives small steps, a fast hand gives bigger steps, and the wheel
 * eases to a stop when the hand stops. This is the only place a gesture scroll
 * reaches the system wheel.
 */
function ensureScrollLoop() {
  if (scrollLoop) return;
  scrollAt = 0;
  const step = () => {
    const snaps = handsfree.snapshot;
    if (!snaps.enabled || snaps.paused || snaps.halted || snaps.frozen) {
      stopScrollLoop();
      return;
    }
    scrollLoop = requestAnimationFrame(step);
    const now = performance.now();
    if (!scrollAt) {
      scrollAt = now;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - scrollAt) / 1000));
    scrollAt = now;
    const k = 1 - Math.exp(-dt / SCROLL_FOLLOW_TAU);
    scrollSpeed += k * (scrollTarget - scrollSpeed);
    if (Math.abs(scrollTarget) < 1 && Math.abs(scrollSpeed) < SCROLL_STOP_SPEED) {
      stopScrollLoop();
      return;
    }
    scrollCarry += scrollSpeed * dt;
    const whole = Math.trunc(scrollCarry);
    if (!whole) return;
    const decision = send({ type: "scroll", delta: whole }, "gesture");
    // If the router holds the step back, keep it for the next frame, but never
    // more than a moment of scroll, or a held-back scroll would burst later.
    if (decision.allowed) {
      scrollCarry -= whole;
    } else {
      scrollCarry = Math.max(-240, Math.min(240, scrollCarry));
    }
  };
  scrollLoop = requestAnimationFrame(step);
}

function stopScrollLoop() {
  if (scrollLoop) cancelAnimationFrame(scrollLoop);
  scrollLoop = 0;
  scrollTarget = 0;
  scrollSpeed = 0;
  scrollCarry = 0;
  scrollAt = 0;
}

/** Keep the panel readout near 10 updates a second, not one per camera frame. */
function publishHand(now: number, hand: HandsFreeHand) {
  if (now - displayAt < 90) return;
  displayAt = now;
  handsfree.patch({
    hand,
    cursor: lastPoint,
    perf: {
      camera: vision.snapshot.camFps,
      tracking: simOn ? simFps : vision.snapshot.fps,
      pointer: pointerFps(now),
      latency: Math.round(latencyEma * 10) / 10,
    },
  });
}

/* ————— Developer test feed ————— */

/** A slow figure of eight, so the arrow travels over the whole screen. */
function simPoint(t: number) {
  return { x: 0.5 + 0.3 * Math.sin(t * 1.1), y: 0.5 + 0.26 * Math.sin(t * 1.7 + 1) };
}

/**
 * Send fake hand frames to the engine at the display rate.
 * The camera stays off. The rest of the engine cannot tell the difference.
 */
function ensureSimLoop() {
  if (simFrame) return;
  simCount = 0;
  simAt = performance.now();
  const step = () => {
    const snaps = handsfree.snapshot;
    if (!simOn || !snaps.enabled || snaps.paused) {
      simFrame = 0;
      return;
    }
    simFrame = requestAnimationFrame(step);
    const now = performance.now();
    if (!simStart) simStart = now;
    const t = (now - simStart) / 1000;
    const hand = simPose === "none" ? null : buildSimHand(simPose, simPoint(t), 1);
    onHandFrame({ hand, gesture: simGestureLabel(simPose), now });
    simCount += 1;
    if (now - simAt >= 1000) {
      simFps = Math.round((simCount * 1000) / (now - simAt));
      simCount = 0;
      simAt = now;
    }
  };
  simFrame = requestAnimationFrame(step);
}

function stopSimLoop() {
  if (simFrame) cancelAnimationFrame(simFrame);
  simFrame = 0;
  simFps = 0;
  simStart = 0;
}

/** Turn the developer test feed on or off, and pick the pose it shows. */
export async function setSim(on: boolean, pose?: SimPose) {
  const next = pose && SIM_POSES.includes(pose) ? pose : simPose;
  simPose = next;
  simOn = on;
  handsfree.patch({ sim: { on, pose: next } });

  if (!on) {
    stopSimLoop();
    if (handsfree.snapshot.enabled && vision.snapshot.status !== "on") {
      pauseHandsFree();
      handsfree.patch({ notice: "Test feed off. Hands-free is paused because no camera was started." });
    }
    return;
  }

  if (settingsNow().mode === "voice") {
    handsfree.patch({ notice: "The test feed needs a hand mode. Pick Hand only or Hand + voice." });
    return;
  }
  if (!handsfree.snapshot.enabled || handsfree.snapshot.paused || handsfree.snapshot.halted) {
    const res = await enableHandsFree();
    if (!res.ok) return;
  }
  simStart = 0;
  ensureSimLoop();
  note(`Test feed on: ${next} pose.`, "ok");
}

let gestureArbiterOn = false;
function setGestureControl(on: boolean) {
  if (gestureArbiterOn === on) return;
  gestureArbiterOn = on;
  setGesturePointerActive(on);
}

function onHandFrame(frame: HandFrame) {
  const snaps = handsfree.snapshot;
  if (!snaps.enabled || snaps.paused) {
    setGestureControl(false);
    return;
  }
  const settings = settingsNow();
  const now = frame.now;

  if (calibrating) {
    const tip = frame.hand?.[8];
    if (tip) calibrationPoints.push({ x: settings.invertX ? 1 - tip.x : tip.x, y: tip.y });
    return;
  }

  lastFrameAt = now;
  const res = gate.update(frame.hand, now, {
    dragHoldMs: settings.dragHoldMs,
    clickCooldownMs: settings.clickCooldownMs,
    scrollCooldownMs: settings.scrollCooldownMs,
    pinchOn: settings.pinchOn,
    pinchOff: settings.pinchOff,
    doubleClickWindowMs: settings.doubleClickWindowMs,
    rightClickHoldMs: settings.rightClickHoldMs,
    gestureRightClick: settings.gestureRightClick,
    gestureScroll: settings.gestureScroll,
    gestureFreeze: settings.gestureFreeze,
    gestureResume: settings.gestureResume,
    frozen: handsfree.snapshot.frozen,
    model: frame.gesture,
  });

  // One shot each: the gate never repeats an event on the next frame.
  for (const ev of res.events) {
    switch (ev.type) {
      case "click":
        send({ type: "click" }, "gesture");
        break;
      case "double-click":
        send({ type: "double-click" }, "gesture");
        break;
      case "right-click":
        send({ type: "right-click" }, "gesture");
        break;
      case "drag":
        send({ type: "drag" }, "gesture");
        break;
      case "drop":
        send({ type: "drop" }, "gesture");
        break;
      case "freeze":
        if (!handsfree.snapshot.frozen) send({ type: "freeze" }, "gesture");
        break;
      case "resume":
        if (handsfree.snapshot.frozen) send({ type: "resume" }, "gesture");
        break;
      default:
        break;
    }
  }

  // The scroll gesture gives a wheel speed. A separate loop turns it into
  // small wheel steps at the display rate, so a slow camera cannot make it jerk.
  scrollTarget = res.scrollRate || 0;
  if (scrollTarget !== 0 && !handsfree.snapshot.frozen) ensureScrollLoop();

  // Only a pointing index finger, or a finger that is dragging, moves the arrow.
  // The arrow itself runs on its own 60 Hz loop, so a slow camera never makes
  // the pointer stutter.
  const canMove = res.point && (res.state === "pointing" || res.dragging) && !handsfree.snapshot.frozen;
  setGestureControl(!!(res.present && canMove));
  if (canMove && res.point && !handsfree.snapshot.frozen) {
    const raw = { x: settings.invertX ? 1 - res.point.x : res.point.x, y: res.point.y };
    const mapped = mapPoint(raw, settings.calibration, settings.sensitivity);
    // A hand that just came back must not drag the arrow across the screen.
    if (!lastHandSeenAt || now - lastHandSeenAt > 260) {
      smoother.snap(mapped);
      lastPoint = null;
    }
    targetPoint = mapped;
    targetActive = true;
    ensurePointerLoop();
  } else {
    targetActive = false;
  }

  if (res.present) {
    lastHandSeenAt = now;
  } else if (lastHandSeenAt && now - lastHandSeenAt > 260) {
    smoother.reset();
    lastPoint = null;
    targetPoint = null;
    stopScrollLoop();
  }

  publishHand(now, {
    present: res.present,
    state: res.state,
    gesture: res.gesture,
    phase: res.phase || "IDLE",
    confidence: res.confidence || 0,
  });

  if (now - perfAt > 250) {
    perfAt = now;
    vision.patch({
      pointer: res.state === "pointing",
      cursor: lastPoint,
      hand: res.point ? { x: settings.invertX ? 1 - res.point.x : res.point.x, y: res.point.y } : null,
    });
  }
}

/* ————— Voice engine ————— */

function handleSpoken(text: string, confidence: number) {
  const clean = String(text || "").trim();
  if (!clean) return;
  // Victor's conversation controller owns speech while always-listening is on.
  if (voiceConversationOwner() === "voice-loop") return;
  handsfree.patch({ heard: clean });
  // Spoken pointer commands use the dedicated Voice Pointer Controller when
  // they match. Short hand commands such as “click” still reach the gesture
  // router when the voice pointer is off.
  void handleVoicePointerUtterance(clean)
    .then((vp) => {
      if (!vp.handled) {
        handleSpokenRest(clean, confidence);
        return;
      }
      handsfree.patch({
        lastIntent: "voice pointer",
        lastSource: "voice",
        notice: vp.reply || (vp.silent ? "Voice pointer command." : ""),
      });
      if (vp.reply && !vp.silent) note(vp.reply, vp.ok ? "ok" : "warn");
    })
    .catch(() => handleSpokenRest(clean, confidence));
}

function handleSpokenRest(clean: string, confidence: number) {
  handsfree.patch({ heard: clean });

  const pending = handsfree.snapshot.confirm;
  if (pending) {
    if (/^(yes|yes please|do it|confirm|okay|ok)$/i.test(clean)) {
      handsfree.patch({ confirm: null });
      handsfree.log(`Confirmed: ${pending.phrase}`, "warn");
      handsfree.patch({ notice: "Confirmed. Victor has the request in the dock." });
      confirmRunner?.(pending.phrase);
      return;
    }
    if (/^(no|no thanks|cancel|stop|do not|don't)$/i.test(clean)) {
      handsfree.patch({ confirm: null, notice: "Cancelled. Nothing was done." });
      handsfree.log("Cancelled a spoken request", "warn");
      return;
    }
    handsfree.patch({ notice: "Say yes or no to the request on screen." });
    return;
  }

  const result = parseVoiceCommand(clean, confidence, settingsNow());
  switch (result.kind) {
    case "intent":
      if (result.intent.type === "stop") {
        void emergencyStop("voice");
        return;
      }
      send(result.intent, "voice");
      break;
    case "confirm":
      handsfree.patch({
        confirm: { phrase: result.phrase, label: result.label, question: result.question },
        notice: "",
      });
      handsfree.log(`Needs your yes: ${result.label}`, "warn");
      break;
    case "low-confidence":
      handsfree.patch({ notice: `I heard “${clean}” but I am not sure enough. Nothing moved.` });
      break;
    case "ambiguous":
      handsfree.patch({ notice: `I did not act on “${clean}”. Use short commands like “click” or “scroll down”.` });
      handsfree.log(`Not run: ${clean}`, "warn");
      break;
    default:
      break;
  }
}

let confirmRunner: ((phrase: string) => void) | null = null;

/** The panel gives this a function that hands the confirmed sentence to Victor. */
export function setConfirmRunner(fn: ((phrase: string) => void) | null) {
  confirmRunner = fn;
}

function clearRestart() {
  if (restartTimer) window.clearTimeout(restartTimer);
  restartTimer = 0;
}

function scheduleRestart() {
  clearRestart();
  if (!voiceWanted) return;
  restartCount += 1;
  if (restartCount > 200) {
    voiceWanted = false;
    handsfree.patch({ listening: false, mic: { status: "error", detail: "The microphone listener stopped too many times." } });
    return;
  }
  restartTimer = window.setTimeout(() => {
    if (!voiceWanted) return;
    if (voiceMode === "dictation") void dictationLoop();
    else startWebVoice();
  }, 550);
}

function startWebVoice() {
  if (!voiceWanted) return;
  // Speech command input uses the local engine only. Nothing goes to a cloud
  // speech service.
  void dictationLoop();
}

// One microphone pipeline: hands-free voice commands use the shared local
// dictation stream, never a second browser microphone capture.
async function dictationLoop() {
  if (!voiceWanted || turnBusy) return;
  turnBusy = true;
  // Yield the microphone while Victor's voice loop owns the conversation.
  if (voiceConversationOwner() === "voice-loop") {
    turnBusy = false;
    handsfree.patch({ listening: false, mic: { status: "listening", detail: "Victor always-listening owns the microphone." } });
    window.setTimeout(() => void dictationLoop(), 1000);
    return;
  }
  handsfree.patch({ listening: true, mic: { status: "listening", detail: "Listening for one short command." } });
  const ok = await startDictation(
    {
      onFinal: (text) => {
        turnBusy = false;
        handsfree.patch({ listening: false });
        if (voiceConversationOwner() === "voice-loop") {
          window.setTimeout(() => void dictationLoop(), 800);
          return;
        }
        handleSpoken(text, 0.92);
        window.setTimeout(() => void dictationLoop(), 400);
      },
      onError: (message) => {
        turnBusy = false;
        handsfree.patch({
          listening: false,
          mic: { status: "error", detail: message || "The microphone did not answer." },
        });
        // A quiet room is normal: keep the loop alive unless the input failed.
        if (/permission|denied|not allowed|not ready|missing|not installed|local speech/i.test(message || "")) voiceWanted = false;
        else window.setTimeout(() => void dictationLoop(), 900);
      },
    },
    languageCode(language),
  );
  if (!ok) {
    turnBusy = false;
    voiceWanted = false;
  }
}

function stopVoice() {
  voiceWanted = false;
  clearRestart();
  turnBusy = false;
  stopListening();
  if (dictatingNow()) stopDictation();
  handsfree.patch({ listening: false });
}

/* ————— Devices and calibration ————— */

export async function checkDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) {
    handsfree.patch({
      devices: { camera: 0, mic: 0 },
      mic: { status: "unsupported", detail: "This window cannot ask for a microphone." },
    });
    return { camera: 0, mic: 0 };
  }
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    const camera = list.filter((d) => d.kind === "videoinput").length;
    const mic = list.filter((d) => d.kind === "audioinput").length;
    handsfree.patch({ devices: { camera, mic } });
    if (mic === 0) {
      handsfree.patch({ mic: { status: "unsupported", detail: "Windows reports no microphone." } });
    }
    return { camera, mic };
  } catch {
    return { camera: 0, mic: 0 };
  }
}

export async function checkPointer() {
  try {
    const info = await bridge().pointerInfo();
    if (info.held) {
      held.left = !!info.held.left;
      held.right = !!info.held.right;
      publishButtons();
    }
    handsfree.patch({
      pointerReady: !!info.ok,
      screen: info.ok ? info.screen : null,
      error: info.ok ? "" : info.error || "The system pointer is not available.",
    });
    return info.ok;
  } catch {
    handsfree.patch({ pointerReady: false, error: "The system pointer is not available in this window." });
    return false;
  }
}

export function startCalibration(seconds = 6) {
  if (!handsfree.snapshot.enabled) return false;
  calibrating = true;
  calibrationPoints = [];
  handsfree.patch({ calibrating: true, calibrationLeft: seconds });
  const startedAt = Date.now();
  window.clearInterval(calibrationTimer);
  calibrationTimer = window.setInterval(() => {
    const left = Math.max(0, seconds - Math.round((Date.now() - startedAt) / 1000));
    handsfree.patch({ calibrationLeft: left });
    if (left <= 0) finishCalibration();
  }, 400);
  return true;
}

function finishCalibration() {
  window.clearInterval(calibrationTimer);
  calibrationTimer = 0;
  calibrating = false;
  const pts = calibrationPoints;
  calibrationPoints = [];
  if (pts.length < 8) {
    handsfree.patch({ calibrating: false, calibrationLeft: 0, notice: "I did not see your hand. Keep it in the frame and try again." });
    return;
  }
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const box = {
    left: Math.min(...xs) - 0.02,
    right: Math.max(...xs) + 0.02,
    top: Math.min(...ys) - 0.02,
    bottom: Math.max(...ys) + 0.02,
  };
  setSettings({ calibration: box });
  smoother.reset();
  handsfree.patch({ calibrating: false, calibrationLeft: 0 });
  note("Calibrated to your hand reach.", "ok");
}

/* ————— Master control ————— */

function attachHands(on: boolean) {
  handSinkOn = on;
  if (!on) setGestureControl(false);
  // While the test feed runs, real camera frames must not fight the fake ones.
  setHandSink(
    on
      ? (frame) => {
          if (!simOn) onHandFrame(frame);
        }
      : null,
  );
  if (!on) vision.patch({ pointer: false, cursor: null });
}

export async function enableHandsFree(): Promise<{ ok: boolean; error?: string }> {
  const current = handsfree.snapshot;
  if (current.enabled && !current.paused && !current.halted) return { ok: true };

  handsfree.patch({ status: "starting", error: "", notice: "" });
  const devices = await checkDevices();
  const mode = settingsNow().mode;

  if (mode !== "voice" && devices.camera === 0 && !simOn) {
    const message = "Windows reports no camera. Plug one in, then try again.";
    handsfree.patch({ status: "error", error: message });
    return { ok: false, error: message };
  }

  const pointerOk = await checkPointer();
  if (!pointerOk) {
    const message = handsfree.snapshot.error || "The system pointer needs the Windows app.";
    handsfree.patch({ status: "error", error: message });
    return { ok: false, error: message };
  }

  if (mode !== "gesture" && devices.mic === 0) {
    if (mode === "voice") {
      const message = "Voice-only mode needs a microphone. Windows reports none.";
      handsfree.patch({
        status: "error",
        error: message,
        mic: { status: "unsupported", detail: "Windows reports no microphone." },
      });
      return { ok: false, error: message };
    }
    handsfree.patch({
      notice: "No microphone found. Gesture control still works.",
      mic: { status: "unsupported", detail: "Windows reports no microphone." },
    });
  }

  if (mode !== "voice" && !simOn) {
    const cam = await startCamera();
    if (!cam.ok) {
      const message = cam.error || "The camera did not start.";
      handsfree.patch({ status: "error", error: message, camera: { status: "error", error: message } });
      return { ok: false, error: message };
    }
  } else {
    handsfree.patch({ camera: { status: "off", error: "" } });
  }

  router.setEnabled(true);
  router.setFrozen(false);
  router.setPaused(false);
  ensureGuard();
  ensureStopKey();
  gate.reset();
  smoother.reset();
  stopPointerLoop();
  stopScrollLoop();
  lastPoint = null;
  lastHandSeenAt = 0;
  pointerPulses = [];
  attachHands(mode !== "voice");
  handsfree.patch({
    enabled: true,
    paused: false,
    frozen: false,
    halted: false,
    status: "active",
    mode,
    camera: { status: vision.snapshot.status, error: vision.snapshot.error },
    error: "",
  });

  if (mode !== "gesture" && devices.mic > 0) {
    voiceWanted = true;
    voiceMode = "web";
    startWebVoice();
  }

  if (simOn) {
    simStart = 0;
    ensureSimLoop();
    note("Test feed on. Fake hand frames move the arrow.", "ok");
  } else if (mode !== "voice") {
    note("Camera on. Point one finger to move the arrow.", "ok");
  }
  if (mode !== "gesture" && devices.mic > 0) note("Microphone on. Short commands only.", "ok");
  return { ok: true };
}

/** Keep the running engines in step with the selected mode. */
function applyMode() {
  const snaps = handsfree.snapshot;
  const mode = settingsNow().mode;
  if (mode === "voice" && snaps.devices.mic === 0) {
    pauseHandsFree();
    handsfree.patch({
      status: "error",
      error: "Voice-only mode needs a microphone. Windows reports none. Pick Hand + voice or Hand only.",
    });
    return;
  }
  attachHands(mode !== "voice");
  if (mode === "gesture") stopVoice();
  else if (!voiceWanted && snaps.devices.mic > 0 && !snaps.paused) {
    voiceWanted = true;
    startWebVoice();
  }
  handsfree.patch({ status: snaps.frozen ? "frozen" : snaps.paused ? "paused" : "active", error: "" });
}

/** Second activation: both engines pause. Nothing moves. */
export function pauseHandsFree() {
  if (!handsfree.snapshot.enabled) return;
  releaseButtons();
  gate.reset();
  attachHands(false);
  stopVoice();
  router.setPaused(true);
  smoother.reset();
  stopPointerLoop();
  stopScrollLoop();
  stopSimLoop();
  pointerPulses = [];
  lastPoint = null;
  handsfree.patch({
    paused: true,
    status: "paused",
    hand: { present: false, state: "idle", gesture: "none", phase: "IDLE", confidence: 0 },
    perf: { camera: 0, tracking: 0, pointer: 0, latency: 0 },
    notice: "Paused. Nothing moves.",
  });
  note("Hands-free paused", "warn");
}

export function resumeHandsFree() {
  const snaps = handsfree.snapshot;
  if (!snaps.enabled || snaps.halted) return;
  if (settingsNow().mode === "voice" && snaps.devices.mic === 0) {
    handsfree.patch({
      status: "error",
      error: "Voice-only mode needs a microphone. Windows reports none. Pick Hand + voice or Hand only.",
    });
    return;
  }
  if (snaps.frozen) send({ type: "resume" }, "voice");
  router.setPaused(false);
  attachHands(settingsNow().mode !== "voice");
  if (simOn) {
    simStart = 0;
    ensureSimLoop();
  }
  if (settingsNow().mode !== "gesture" && handsfree.snapshot.devices.mic > 0) {
    voiceWanted = true;
    startWebVoice();
  }
  handsfree.patch({ paused: false, status: handsfree.snapshot.frozen ? "frozen" : "active", notice: "" });
}

export async function toggleHandsFree(): Promise<{ ok: boolean; error?: string }> {
  const snaps = handsfree.snapshot;
  if (snaps.halted) return enableHandsFree();
  if (!snaps.enabled || snaps.paused) {
    if (snaps.enabled && snaps.paused) {
      resumeHandsFree();
      return { ok: true };
    }
    return enableHandsFree();
  }
  pauseHandsFree();
  return { ok: true };
}

export async function emergencyStop(source: "gesture" | "voice" | "user" = "user") {
  if (source !== "user") router.submit({ type: "stop" }, source, performance.now());
  releaseButtons();
  if (guardTimer) window.clearInterval(guardTimer);
  guardTimer = 0;
  gate.reset();
  attachHands(false);
  stopVoice();
  stopCamera();
  router.reset();
  smoother.reset();
  stopPointerLoop();
  stopScrollLoop();
  simOn = false;
  stopSimLoop();
  lastPoint = null;
  setOverlayCursor(null);
  pointerPulses = [];
  try {
    await bridge().pointerStop();
  } catch {
    /* the helper may already be closed */
  }
  handsfree.patch({
    enabled: false,
    paused: false,
    frozen: false,
    halted: true,
    status: "halted",
    cursor: null,
    calibrating: false,
    listening: false,
    hand: { present: false, state: "idle", gesture: "none", phase: "IDLE", confidence: 0 },
    perf: { camera: 0, tracking: 0, pointer: 0, latency: 0 },
    buttons: { left: false, right: false },
    sim: { on: false, pose: simPose },
    camera: { status: "off", error: "" },
    notice: "Stopped. Nothing can move the pointer.",
  });
  note("Emergency stop", "error");
}

/** Called from the global Stop button. */
export function stopHandsFree() {
  void emergencyStop("user");
}

/** Panel buttons: freeze and resume without an input engine. */
export function freezePointer() {
  if (!handsfree.snapshot.enabled || handsfree.snapshot.paused) return;
  send({ type: "freeze" }, "ui");
}

export function resumePointer() {
  if (!handsfree.snapshot.enabled || handsfree.snapshot.halted) return;
  send({ type: "resume" }, "ui");
}

/** Settings back to the values a new install uses. */
export function resetSettings() {
  setSettings({ ...DEFAULT_SETTINGS });
  note("Settings restored to defaults.", "ok");
}

/**
 * Pointer buttons in the panel. Each one sends a real Windows mouse action
 * through the same router the gestures use, so they cannot fight each other.
 */
export function panelAction(action: PointerActions) {
  switch (action) {
    case "left-click":
      return send({ type: "click" }, "ui");
    case "right-click":
      return send({ type: "right-click" }, "ui");
    case "double-click":
      return send({ type: "double-click" }, "ui");
    case "press":
      return send({ type: "press", button: "left" }, "ui");
    case "right-press":
      return send({ type: "right-press" }, "ui");
    case "release":
      return send({ type: "release", button: "left" }, "ui");
    case "right-release":
      return send({ type: "right-release" }, "ui");
    case "drag-start":
      return send({ type: "drag" }, "ui");
    case "drag-stop":
      return send({ type: "drop" }, "ui");
    case "scroll-up":
      return send({ type: "scroll", delta: 120 }, "ui");
    case "scroll-down":
      return send({ type: "scroll", delta: -120 }, "ui");
    default:
      return { allowed: false, reason: "unknown" };
  }
}

/**
 * Watch every running second. If the camera stops or the hand is gone while a
 * button is held, let the button go. A stuck button must never outlive its hand.
 */
function ensureGuard() {
  if (guardTimer) return;
  guardTimer = window.setInterval(() => {
    const snaps = handsfree.snapshot;
    if (!snaps.enabled || snaps.paused || snaps.halted) return;
    // The test feed has no camera, so only a real camera can be lost.
    const cameraLost = !snaps.sim.on && vision.snapshot.status !== "on";
    const handGone = lastHandSeenAt > 0 && performance.now() - lastHandSeenAt > 1500;
    if (!cameraLost && !handGone) return;
    if (!held.left && !held.right) {
      if (cameraLost) {
        gate.fail(performance.now(), "camera-lost");
        pauseHandsFree();
        handsfree.patch({ status: "error", error: "The camera stopped. Hands-free is paused." });
        note("Camera lost. Hands-free paused.", "error");
      }
      return;
    }
    releaseButtons(cameraLost ? "The camera stopped. Every button was released." : "No hand for 1.5 s. Every button was released.");
    gate.fail(performance.now(), cameraLost ? "camera-lost" : "hand-lost");
    if (cameraLost) {
      pauseHandsFree();
      handsfree.patch({ status: "error", error: "The camera stopped. Hands-free is paused." });
      note("Camera lost. Hands-free paused.", "error");
    }
  }, 500);
}

/** The Windows app sends a stop event for the Ctrl+Alt+X emergency key. */
function ensureStopKey() {
  if (stopKeyBound) return;
  try {
    const api = bridge();
    if (typeof api?.onEvent !== "function") return;
    stopKeyBound = true;
    api.onEvent((event) => {
      if (event?.type === "handsfree:stop") void emergencyStop("user");
    });
  } catch {
    /* the preview has no shortcut */
  }
}

export function dismissConfirm() {
  handsfree.patch({ confirm: null, notice: "Cancelled. Nothing was done." });
}

export function handsFreeActive() {
  const s = handsfree.snapshot;
  return s.enabled && !s.paused;
}

export function handsFreeBlockingReason(): string {
  const s = handsfree.snapshot;
  if (s.halted) return "halted";
  if (!s.enabled) return "off";
  if (s.paused) return "paused";
  if (s.frozen) return "frozen";
  return "";
}
