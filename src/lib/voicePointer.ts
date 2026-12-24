/**
 * Voice Pointer Controller.
 *
 * A dedicated, independent pointer engine for spoken commands. It uses the
 * same Windows pointer bridge as the hand tracker, and the shared input
 * arbiter keeps the two from fighting over the mouse. Voice pointer does not
 * need the camera or the hands-free master switch.
 */
import { bridge } from "./bridge";
import { pointerArbiter } from "./inputArbiter.mjs";
import {
  DEFAULT_POINTER_SETTINGS,
  adjustSpeed,
  easedProgress,
  normalizePointerSettings,
  parseVoicePointerCommand,
  planMotion,
  type VoicePointerSettings,
} from "./voicePointerCore.mjs";
import { speak } from "./voice";

export type { VoicePointerSettings };

export interface VoicePointerSnapshot {
  enabled: boolean;
  moving: boolean;
  speed: number;
  stepPx: number;
  smoothMs: number;
  scrollStep: number;
  priority: "voice" | "gesture";
  feedback: boolean;
  lastAction: string;
  error: string;
  held: { left: boolean; right: boolean };
  supported: boolean;
  activeController: string;
}

interface MotionPlan {
  dx: number;
  dy: number;
  durationMs: number;
  startedAt: number;
  sentDistance: number;
  startX: number;
  startY: number;
}

const initial = normalizePointerSettings(DEFAULT_POINTER_SETTINGS);

export const voicePointerStore: { snapshot: VoicePointerSnapshot } = {
  snapshot: {
    enabled: false,
    moving: false,
    speed: initial.speed,
    stepPx: initial.stepPx,
    smoothMs: initial.smoothMs,
    scrollStep: initial.scrollStep,
    priority: initial.priority,
    feedback: initial.feedback,
    lastAction: "",
    error: "",
    held: { left: false, right: false },
    supported: true,
    activeController: "none",
  },
};

let settings: VoicePointerSettings = { ...initial };
let listeners = new Set<(snap: VoicePointerSnapshot) => void>();
let plan: MotionPlan | null = null;
let frameHandle = 0;
let timerHandle = 0;
let moveInFlight = false;
let initialized = false;

function patch(part: Partial<VoicePointerSnapshot>) {
  voicePointerStore.snapshot = {
    ...voicePointerStore.snapshot,
    ...part,
    activeController: pointerArbiter.snapshot().activeController,
  };
  listeners.forEach((cb) => {
    try {
      cb(voicePointerStore.snapshot);
    } catch {
      /* ignore */
    }
  });
}

export function subscribeVoicePointer(cb: (snap: VoicePointerSnapshot) => void): () => void {
  listeners.add(cb);
  cb(voicePointerStore.snapshot);
  return () => {
    listeners.delete(cb);
  };
}

export function snapshot(): VoicePointerSnapshot {
  return voicePointerStore.snapshot;
}

/** Load saved settings from the user profile. Does not enable the pointer. */
export function loadVoicePointerSettings(saved: unknown) {
  const clean = normalizePointerSettings((saved as Partial<VoicePointerSettings>) || {});
  settings = clean;
  pointerArbiter.setPriority(clean.priority);
  patch({ ...clean });
}

export function setVoicePointerSettings(patchIn: Partial<VoicePointerSettings>, persist = true) {
  settings = normalizePointerSettings({ ...settings, ...patchIn });
  pointerArbiter.setPriority(settings.priority);
  patch({ ...settings });
  if (persist) {
    void bridge()
      .savePrefs?.({
        voicePointer: { ...settings },
        voicePointerFeedback: settings.feedback,
        pointerPriority: settings.priority,
      } as unknown as Record<string, unknown>)
      .catch(() => undefined);
  }
  return { ...settings };
}

/** Keep the arbiter and the dock indicator up to date with the hand tracker. */
export function setGesturePointerActive(on: boolean) {
  pointerArbiter.setActive("gesture", !!on);
  patch({});
}

/** Wire the global emergency stop once. */
export function initVoicePointer() {
  if (initialized) return;
  initialized = true;
  try {
    bridge().onEvent?.((event) => {
      if (event.type === "handsfree:stop") {
        void disableVoicePointer(false);
      }
    });
  } catch {
    /* preview or test runtime */
  }
}

function clearMotionTimers() {
  if (frameHandle && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameHandle);
  frameHandle = 0;
  if (timerHandle) window.clearTimeout(timerHandle);
  timerHandle = 0;
}

function scheduleFrame() {
  if (frameHandle || timerHandle) return;
  if (typeof requestAnimationFrame === "function" && typeof document !== "undefined" && document.visibilityState !== "hidden") {
    frameHandle = requestAnimationFrame(onFrame);
  } else {
    timerHandle = window.setTimeout(() => {
      timerHandle = 0;
      onFrame(performance.now());
    }, 16);
  }
}

function onFrame(now: number) {
  frameHandle = 0;
  timerHandle = 0;
  if (!plan || !voicePointerStore.snapshot.enabled) {
    plan = null;
    if (voicePointerStore.snapshot.moving) patch({ moving: false });
    return;
  }
  const elapsed = now - plan.startedAt;
  const progress = easedProgress(elapsed / plan.durationMs);
  const targetX = Math.trunc(plan.dx * progress);
  const targetY = Math.trunc(plan.dy * progress);
  const deltaX = targetX - plan.startX;
  const deltaY = targetY - plan.startY;
  if ((deltaX || deltaY) && !moveInFlight) {
    plan.startX = targetX;
    plan.startY = targetY;
    plan.sentDistance += Math.hypot(deltaX, deltaY);
    moveInFlight = true;
    void bridge()
      .pointerMoveBy({ dx: deltaX, dy: deltaY })
      .catch(() => undefined)
      .finally(() => {
        moveInFlight = false;
      });
  }
  if (elapsed >= plan.durationMs) {
    // Send any last pixel that is still due.
    const restX = plan.dx - plan.startX;
    const restY = plan.dy - plan.startY;
    if ((restX || restY) && !moveInFlight) {
      moveInFlight = true;
      void bridge()
        .pointerMoveBy({ dx: restX, dy: restY })
        .catch(() => undefined)
        .finally(() => {
          moveInFlight = false;
        });
    }
    plan = null;
    patch({ moving: false });
    return;
  }
  scheduleFrame();
}

function stopMotion() {
  clearMotionTimers();
  plan = null;
  if (voicePointerStore.snapshot.moving) patch({ moving: false });
}

function startMotion(action: { direction: string; amount?: number }) {
  stopMotion();
  const next = planMotion(action, settings);
  if (!next.dx && !next.dy) return false;
  plan = {
    dx: next.dx,
    dy: next.dy,
    durationMs: next.durationMs,
    startedAt: performance.now(),
    sentDistance: 0,
    startX: 0,
    startY: 0,
  };
  patch({ moving: true, lastAction: `Move ${action.direction}`, error: "" });
  scheduleFrame();
  return true;
}

function releaseOwnButtons() {
  const held = voicePointerStore.snapshot.held;
  const owner = pointerArbiter.snapshot().buttonOwner;
  if (!held.left && !held.right) return;
  // Only release buttons this controller pressed, not a button held by a hand gesture.
  if (owner && owner !== "voice" && owner !== "ui") return;
  const which = held.left ? "left" : "right";
  void bridge()
    .pointerUp(which)
    .catch(() => undefined);
  patch({ held: { left: false, right: false } });
  pointerArbiter.release("voice");
}

export async function enableVoicePointer(announce = true): Promise<{ ok: boolean; error?: string }> {
  if (voicePointerStore.snapshot.enabled) return { ok: true };
  let info: Awaited<ReturnType<ReturnType<typeof bridge>["pointerInfo"]>> | null = null;
  try {
    info = await bridge().pointerInfo();
  } catch {
    info = null;
  }
  if (!info || !info.ok) {
    const error = info && "error" in info && info.error ? info.error : "The system pointer is not available in this window.";
    patch({ supported: false, error });
    return { ok: false, error };
  }
  pointerArbiter.setPriority(settings.priority);
  pointerArbiter.setActive("voice", true);
  const held = info.held ? { left: !!info.held.left, right: !!info.held.right } : { left: false, right: false };
  patch({ enabled: true, supported: true, error: "", lastAction: "Voice pointer on", held });
  if (announce && settings.feedback) {
    void speak("Voice pointer on.", {}).catch(() => undefined);
  }
  return { ok: true };
}

export async function disableVoicePointer(announce = true): Promise<{ ok: boolean }> {
  const was = voicePointerStore.snapshot.enabled;
  stopMotion();
  releaseOwnButtons();
  pointerArbiter.setActive("voice", false);
  patch({ enabled: false, moving: false, held: { left: false, right: false }, lastAction: "Voice pointer off", error: "" });
  if (was && announce && settings.feedback) {
    void speak("Voice pointer off.", {}).catch(() => undefined);
  }
  return { ok: true };
}

export async function toggleVoicePointer(announce = true) {
  if (voicePointerStore.snapshot.enabled) return disableVoicePointer(announce);
  return enableVoicePointer(announce);
}

function runQuick(intent: string) {
  const res = pointerArbiter.request("voice", intent);
  if (!res.allowed) {
    return { ok: false, reason: res.reason, reply: `The gesture pointer is in control. ${res.reason === "gesture-priority" ? "Say stop pointer or wait a moment." : ""}`.trim() };
  }
  return { ok: true, reason: "ok", reply: "" };
}

async function perform(action: Record<string, unknown>, announce: boolean): Promise<{ ok: boolean; reply: string; silent?: boolean }> {
  const type = String(action.type || "");
  if (type === "activate") {
    const res = await enableVoicePointer(announce);
    return res.ok ? { ok: true, reply: "Voice pointer on." } : { ok: false, reply: res.error || "The pointer is not available." };
  }
  if (type === "disable") {
    await disableVoicePointer(announce);
    return { ok: true, reply: "Voice pointer off." };
  }
  if (!voicePointerStore.snapshot.enabled) {
    return { ok: false, reply: "Voice pointer is off. Say activate voice pointer first." };
  }
  if (type === "stop") {
    stopMotion();
    patch({ lastAction: "Pointer stopped" });
    return { ok: true, reply: "", silent: true };
  }
  if (type === "move") {
    const direction = String(action.direction || "right");
    const moved = startMotion({ direction, amount: typeof action.amount === "number" ? action.amount : undefined });
    return moved ? { ok: true, reply: "", silent: true } : { ok: false, reply: "The pointer did not move." };
  }
  if (type === "speed") {
    const next = adjustSpeed(settings.speed, typeof action.delta === "number" ? action.delta : 0.25);
    setVoicePointerSettings({ speed: next });
    patch({ lastAction: `Pointer speed ${next.toFixed(2)}` });
    return { ok: true, reply: `Pointer speed ${next.toFixed(2)}.` };
  }

  // Pressing or clicking needs a free button.
  const held = voicePointerStore.snapshot.held;
  if (type === "click" || type === "double-click" || type === "right-click") {
    if (held.left || held.right) return { ok: false, reply: "A mouse button is held. Say release first." };
    const check = runQuick(type === "right-click" ? "right-click" : type);
    if (!check.ok) return check;
    try {
      if (type === "click") await bridge().pointerClick();
      else if (type === "double-click") await bridge().pointerDouble();
      else await bridge().pointerRight();
    } catch {
      return { ok: false, reply: "The click did not reach Windows." };
    }
    patch({ lastAction: type === "right-click" ? "Right click" : type === "double-click" ? "Double click" : "Click" });
    return { ok: true, reply: "", silent: true };
  }
  if (type === "scroll") {
    const check = runQuick("scroll");
    if (!check.ok) return check;
    try {
      await bridge().pointerWheel(Number(action.delta) || (action.direction === "up" ? settings.scrollStep : -settings.scrollStep));
    } catch {
      return { ok: false, reply: "The scroll did not reach Windows." };
    }
    patch({ lastAction: `Scroll ${action.direction || ""}`.trim() });
    return { ok: true, reply: "", silent: true };
  }
  if (type === "drag") {
    if (held.left) return { ok: true, reply: "", silent: true };
    const check = runQuick("drag");
    if (!check.ok) return check;
    try {
      const res = await bridge().pointerDown("left");
      if (!res.ok && !res.skipped) return { ok: false, reply: res.error || "Windows did not press the button." };
    } catch {
      return { ok: false, reply: "The drag did not start." };
    }
    patch({ held: { ...held, left: true }, lastAction: "Dragging" });
    return { ok: true, reply: "Holding. Move the pointer, then say release.", silent: false };
  }
  if (type === "release") {
    if (!held.left && !held.right) {
      return { ok: true, reply: "Nothing is held.", silent: false };
    }
    const which = held.left ? "left" : "right";
    const check = runQuick("release");
    if (!check.ok) return check;
    try {
      await bridge().pointerUp(which);
    } catch {
      /* release all as a safe fallback */
      await bridge().pointerReleaseAll().catch(() => undefined);
    }
    pointerArbiter.release("voice");
    patch({ held: { left: false, right: false }, lastAction: "Released" });
    return { ok: true, reply: "Released.", silent: true };
  }
  return { ok: false, reply: "" };
}

/**
 * Called by the conversation controller before the normal brain.
 * Returns { handled } when the sentence was a voice pointer command.
 */
export async function handleVoicePointerUtterance(
  text: string,
): Promise<{ handled: boolean; reply?: string; silent?: boolean; ok?: boolean }> {
  const parsed = parseVoicePointerCommand(text, { settings });
  if (parsed.kind !== "command") return { handled: false };
  const action = parsed.action;
  const enabled = voicePointerStore.snapshot.enabled;
  if (!enabled && action.type !== "activate") {
    // A short word such as "click" belongs to normal conversation when the
    // pointer is not on. Explicit pointer phrases get a clear reminder.
    if (action.type === "click" || action.type === "double-click" || action.type === "right-click" || action.type === "speed") {
      return { handled: false };
    }
    return { handled: true, ok: false, reply: "Voice pointer is off. Say activate voice pointer first." };
  }
  if (enabled && action.type === "activate") {
    return { handled: true, ok: true, reply: "Voice pointer is already on." };
  }
  const res = await perform(action as unknown as Record<string, unknown>, false);
  return { handled: true, ...res };
}

/** Panel and Dock buttons: run one command directly. */
export async function runVoicePointerAction(action: Record<string, unknown>, announce = true) {
  return perform(action, announce);
}
