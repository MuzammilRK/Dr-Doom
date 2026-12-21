import { FilesetResolver, GestureRecognizer, type GestureRecognizerResult } from "@mediapipe/tasks-vision";

/**
 * Victor vision engine.
 *
 * Ported from the code in `computer vision/` (GestureHud tracker/controls,
 * hand-gesture-controller gesture_recognizer). The camera and MediaPipe run
 * inside the app window, so no Python service is needed.
 *
 * Gestures:
 *  - Open palm held 1s        -> arm or pause gesture mode
 *  - Closed fist held 0.6s    -> pause gesture mode
 *  - Open palm swipe L/R      -> previous or next screen
 *  - Victory sign moved U/D   -> scroll
 *  - Thumb + index pinch      -> select (click the control under the hand)
 *  - Thumb up / down held 0.7s-> rate the last finished task
 */

export type VisionStatus = "off" | "starting" | "on" | "error";

export interface VisionSnapshot {
  status: VisionStatus;
  armed: boolean;
  gesture: string;
  score: number;
  action: string;
  /** Hand tracking frames per second. */
  fps: number;
  /** Camera frames per second, as the camera delivers them. */
  camFps: number;
  presence: "present" | "away";
  error: string;
  hold: number;
  hand: { x: number; y: number } | null;
  /** One pointing finger moves the real Windows arrow. */
  pointer: boolean;
  cursor: { x: number; y: number } | null;
}

/** Raw hand input for the hands-free router. No pointer action happens here. */
export interface HandFrame {
  hand: { x: number; y: number; z: number }[] | null;
  gesture: string;
  now: number;
}

export type GestureAction =
  | { type: "next" }
  | { type: "prev" }
  | { type: "scroll"; delta: number }
  | { type: "select"; x: number; y: number }
  | { type: "arm"; on: boolean }
  | { type: "rate"; up: boolean }
  | { type: "away" }
  | { type: "back" };

const CATEGORY_NAMES: Record<string, string> = {
  None: "No hand",
  Closed_Fist: "Closed fist",
  Open_Palm: "Open palm",
  Pointing_Up: "Pointing up",
  Thumb_Down: "Thumb down",
  Thumb_Up: "Thumb up",
  Victory: "Victory sign",
  ILoveYou: "Love sign",
};

export const GESTURE_LABELS = CATEGORY_NAMES;

/* threshold set taken from the folder's config.py, tuned for a 30 fps stream */
const SWIPE_MIN_DX = 0.24;
const SWIPE_MAX_DY = 0.16;
const SWIPE_WINDOW_MS = 620;
const SWIPE_COOLDOWN_MS = 800;
const PALM_HOLD_MS = 1000;
const FIST_HOLD_MS = 600;
const THUMB_HOLD_MS = 700;
const PINCH_ENTER = 0.34;
const PINCH_EXIT = 0.56;
const PINCH_FRAMES = 3;
const PINCH_COOLDOWN_MS = 700;
const SCROLL_DEADZONE = 0.0008;
const SCROLL_GAIN = 2600;
/** The page scroll gets one small step per interval, not one per camera frame. */
const SCROLL_INTERVAL_MS = 50;
const SCROLL_MAX_STEP = 90;
const AWAY_MS = 3500;

class VisionStore {
  snapshot: VisionSnapshot = {
    status: "off",
    armed: false,
    gesture: "No hand",
    score: 0,
    action: "",
    fps: 0,
    camFps: 0,
    presence: "present",
    error: "",
    hold: 0,
    hand: null,
    pointer: false,
    cursor: null,
  };

  private listeners = new Set<(s: VisionSnapshot) => void>();

  subscribe(fn: (s: VisionSnapshot) => void) {
    this.listeners.add(fn);
    fn(this.snapshot);
    return () => {
      this.listeners.delete(fn);
    };
  }

  patch(part: Partial<VisionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...part };
    this.listeners.forEach((fn) => fn(this.snapshot));
  }
}

export const vision = new VisionStore();

let handler: ((action: GestureAction) => void) | null = null;
let handSink: ((frame: HandFrame) => void) | null = null;

/**
 * When Victor hands-free is on, hand frames go to the pointer router and the
 * app-navigation gestures step aside, so one hand cannot do two things.
 */
export function setHandSink(fn: ((frame: HandFrame) => void) | null) {
  handSink = fn;
}
let recognizer: GestureRecognizer | null = null;
let stream: MediaStream | null = null;
let video: HTMLVideoElement | null = null;
let canvas: HTMLCanvasElement | null = null;
let running = false;
let raf = 0;
let frameCb = 0;
let lastMediaTime = -1;
let camCount = 0;
let camAt = 0;
let camFps = 0;
let trackCount = 0;
let trackAt = 0;
let trackFps = 0;
let hudAt = 0;
let hudPending: Partial<VisionSnapshot> = {};
let useRvfc = false;
let rvfcTicks = 0;
let overlayCursor: { x: number; y: number } | null = null;

/** The hands-free engine draws its own arrow ring without a panel re-render. */
export function setOverlayCursor(point: { x: number; y: number } | null) {
  overlayCursor = point;
}

/** The panel needs a live readout, not a re-render on every camera frame. */
function hudPatch(now: number, part: Partial<VisionSnapshot>, force = false) {
  hudPending = { ...hudPending, ...part };
  if (!force && now - hudAt < 90) return;
  hudAt = now;
  const next = hudPending;
  hudPending = {};
  vision.patch(next);
}

let trail: { t: number; x: number; y: number }[] = [];
let lastGesture = "";
let gestureSince = 0;
let lastSwipe = 0;
let lastPinch = 0;
let pinchFrames = 0;
let pinchClosed = false;
let lastScrollY: number | null = null;
let scrollAcc = 0;
let lastScrollEmit = 0;
let lastSeen = 0;
let lastFrameAt = 0;
let smoothX = 0.5;
let smoothY = 0.5;
let seenHand = false;
let awayFired = false;

/* system pointer state */
let pointerOn = false;
let pointerPressed = false;
let tipX = 0.5;
let tipY = 0.5;

/** Turn the system pointer mode on or off. The camera must be running. */
export function setPointerMode(on: boolean) {
  pointerOn = on;
  if (!on) releasePointer();
  vision.patch({ pointer: on, cursor: on ? vision.snapshot.cursor : null, action: on ? "Pointer control on" : "Pointer control off" });
}

export function pointerMode() {
  return pointerOn;
}

function releasePointer() {
  if (!pointerPressed) return;
  pointerPressed = false;
  void window.radha?.pointerUp?.();
}

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * The index fingertip steers the real Windows arrow, so it works on every app.
 * A thumb and index pinch presses the button and holds it for a drag.
 */
function updatePointer(hand: { x: number; y: number; z: number }[]) {
  const tip = hand[8];
  if (!tip) return;
  const nx = 1 - tip.x;
  const ny = tip.y;
  // Hand travel in the frame is smaller than the screen, so it is stretched.
  const sx = clamp01((nx - 0.16) / 0.68);
  const sy = clamp01((ny - 0.14) / 0.68);
  tipX = lowpass(tipX, sx, 0.62);
  tipY = lowpass(tipY, sy, 0.62);
  window.radha?.pointerMove?.({ x: tipX, y: tipY });

  const scale = Math.hypot(hand[0].x - hand[9].x, hand[0].y - hand[9].y) || 0.1;
  const pinch = Math.hypot(hand[4].x - hand[8].x, hand[4].y - hand[8].y) / scale;
  if (!pointerPressed && pinch < 0.42) {
    pointerPressed = true;
    void window.radha?.pointerDown?.();
    vision.patch({ action: "Press and hold to drag" });
  } else if (pointerPressed && pinch > 0.6) {
    releasePointer();
    vision.patch({ action: "Pointer control on" });
  }
  vision.patch({ cursor: { x: 1 - tip.x, y: tip.y } });
}

export function setGestureHandler(fn: ((action: GestureAction) => void) | null) {
  handler = fn;
}

export function visionVideo() {
  return video;
}

export function visionCanvas() {
  return canvas;
}

export function attachOverlay(el: HTMLCanvasElement | null) {
  canvas = el;
}

function emit(action: GestureAction, label: string) {
  vision.patch({ action: label });
  handler?.(action);
}

/** One Euro style filter (ported from GestureHud filter.py). */
function lowpass(prev: number, next: number, alpha: number) {
  return prev + alpha * (next - prev);
}

async function ensureRecognizer() {
  if (recognizer) return recognizer;
  const fileset = await FilesetResolver.forVisionTasks("./mediapipe/wasm");
  recognizer = await GestureRecognizer.createFromOptions(fileset, {
    baseOptions: {
      modelAssetPath: "./models/gesture_recognizer.task",
      delegate: "GPU",
    },
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  return recognizer;
}

export async function startCamera(): Promise<{ ok: boolean; error?: string }> {
  if (running) return { ok: true };
  vision.patch({ status: "starting", error: "" });
  try {
    // A permission prompt that is never answered must not freeze the panel.
    // 640x480 is the fastest size for hand tracking, and 60 fps keeps the
    // arrow fluid. A camera that cannot do 60 falls back on its own.
    const ask = navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 60, min: 15 },
      },
      audio: false,
    });
    const timeout = new Promise<never>((_, reject) =>
      window.setTimeout(() => reject(new Error("The camera did not answer. Allow camera access, then try again.")), 15000),
    );
    stream = await Promise.race([ask, timeout]);
    ask.catch(() => undefined);
    if (!video) {
      video = document.createElement("video");
      video.playsInline = true;
      video.muted = true;
    }
    video.srcObject = stream;
    await video.play().catch(() => undefined);

    const rec = await ensureRecognizer();
    void rec;

    running = true;
    lastSeen = performance.now();
    lastFrameAt = 0;
    awayFired = false;
    lastMediaTime = -1;
    rvfcTicks = 0;
    camAt = performance.now();
    trackAt = camAt;
    camCount = 0;
    trackCount = 0;
    camFps = 0;
    trackFps = 0;
    vision.patch({ status: "on", armed: true, presence: "present", error: "" });
    useRvfc = typeof video.requestVideoFrameCallback === "function";
    schedule();
    // If the frame callback never answers, fall back to animation frames.
    window.setTimeout(() => {
      if (!running || rvfcTicks > 0 || !useRvfc) return;
      useRvfc = false;
      if (frameCb && video && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(frameCb);
      }
      frameCb = 0;
      schedule();
    }, 3000);
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : "The camera did not start.";
    vision.patch({ status: "error", error: message, armed: false });
    stopCamera();
    return { ok: false, error: message };
  }
}

export function stopCamera() {
  running = false;
  cancelAnimationFrame(raf);
  raf = 0;
  if (frameCb && video && typeof video.cancelVideoFrameCallback === "function") {
    video.cancelVideoFrameCallback(frameCb);
  }
  frameCb = 0;
  lastMediaTime = -1;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  if (video) {
    video.srcObject = null;
  }
  trail = [];
  lastScrollY = null;
  scrollAcc = 0;
  lastScrollEmit = 0;
  seenHand = false;
  releasePointer();
  vision.patch({
    status: "off",
    gesture: "No hand",
    action: "",
    fps: 0,
    camFps: 0,
    hand: null,
    armed: false,
    hold: 0,
    presence: "present",
    cursor: null,
    pointer: false,
  });
}

export function cameraOn() {
  return running;
}

export function setArmed(on: boolean) {
  vision.patch({ armed: on, action: on ? "Gesture mode on" : "Gesture mode paused", hold: 0 });
}

export function toggleArmed() {
  setArmed(!vision.snapshot.armed);
}

export function captureFrame(): string | null {
  if (!video || !video.videoWidth) return null;
  const shot = document.createElement("canvas");
  shot.width = video.videoWidth;
  shot.height = video.videoHeight;
  const ctx = shot.getContext("2d");
  if (!ctx) return null;
  ctx.translate(shot.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, shot.width, shot.height);
  return shot.toDataURL("image/jpeg", 0.82);
}

function holdProgress(name: string, now: number) {
  if (name !== lastGesture) return 0;
  const limits: Record<string, number> = {
    Open_Palm: PALM_HOLD_MS,
    Closed_Fist: FIST_HOLD_MS,
    Thumb_Up: THUMB_HOLD_MS,
    Thumb_Down: THUMB_HOLD_MS,
  };
  const limit = limits[name];
  if (!limit) return 0;
  return Math.min(1, (now - gestureSince) / limit);
}

/** Ask the browser for the next camera frame. No timer, so no old frames. */
function schedule() {
  if (!running) return;
  if (useRvfc && video && typeof video.requestVideoFrameCallback === "function") {
    frameCb = video.requestVideoFrameCallback(onFrame);
  } else {
    raf = requestAnimationFrame(onFrameFallback);
  }
}

function onFrameFallback(now: number) {
  if (!running) return;
  onFrame(now);
}

/**
 * One camera frame, one inference. A frame that is already handled is dropped
 * and a slow inference never builds a queue of old pictures.
 */
function onFrame(now: number, meta?: { mediaTime?: number }) {
  if (!running) return;
  schedule();
  rvfcTicks += 1;
  const at = performance.now();
  if (!video || !recognizer || video.readyState < 2) return;
  const mediaTime = typeof meta?.mediaTime === "number" ? meta.mediaTime : video.currentTime;
  if (mediaTime === lastMediaTime) return;
  lastMediaTime = mediaTime;
  lastFrameAt = at;
  camCount += 1;
  if (at - camAt >= 1000) {
    camFps = Math.round((camCount * 1000) / (at - camAt));
    camCount = 0;
    camAt = at;
  }
  let result: GestureRecognizerResult;
  try {
    result = recognizer.recognizeForVideo(video, at);
  } catch {
    return;
  }
  handleResult(result, at);
}

function handleResult(result: GestureRecognizerResult, now: number) {
  trackCount += 1;
  if (now - trackAt >= 1000) {
    trackFps = Math.round((trackCount * 1000) / (now - trackAt));
    trackCount = 0;
    trackAt = now;
  }

  const hand = result.landmarks?.[0] || null;
  const top = result.gestures?.[0]?.[0];
  const rawName = top?.categoryName || "None";
  const score = top?.score || 0;
  const name = CATEGORY_NAMES[rawName] || rawName;

  if (!hand) {
    releasePointer();
    if (seenHand) {
      seenHand = false;
      lastSeen = now;
    }
    const away = !awayFired && now - lastSeen > AWAY_MS;
    if (away) awayFired = true;
    hudPatch(
      now,
      { gesture: "No hand", hold: 0, hand: null, fps: trackFps, camFps, presence: away ? "away" : "present" },
      away,
    );
    if (away && !handSink) emit({ type: "away" }, "You left the camera");
    drawOverlay(null, null, true);
    if (handSink) {
      handSink({ hand: null, gesture: "None", now });
      return;
    }
    return;
  }

  seenHand = true;
  lastSeen = now;
  if (awayFired) {
    awayFired = false;
    hudPatch(now, { presence: "present" }, true);
    if (!handSink) emit({ type: "back" }, "Welcome back");
  }

  smoothX = lowpass(smoothX, hand[9].x, 0.5);
  smoothY = lowpass(smoothY, hand[9].y, 0.5);

  trail.push({ t: now, x: smoothX, y: smoothY });
  trail = trail.filter((p) => now - p.t < SWIPE_WINDOW_MS);

  if (name !== lastGesture) {
    lastGesture = name;
    gestureSince = now;
    lastScrollY = null;
    scrollAcc = 0;
    lastScrollEmit = 0;
  }
  const hold = holdProgress(rawName, now);

  hudPatch(now, {
    gesture: name,
    score,
    fps: trackFps,
    camFps,
    hold,
    hand: { x: 1 - smoothX, y: smoothY },
    presence: "present",
  });

  if (handSink) {
    handSink({ hand, gesture: rawName, now });
    // Hands-free mode still shows the skeleton and the arrow on the preview.
    drawOverlay(hand, overlayCursor, false);
    return;
  }

  const armed = vision.snapshot.armed;
  drawOverlay(hand, pointerOn ? (vision.snapshot.cursor || { x: 1 - smoothX, y: smoothY }) : { x: 1 - smoothX, y: smoothY }, false);

  // palm held -> arm, fist held -> pause
  if (rawName === "Open_Palm" && hold >= 1 && now - lastPinch > 300) {
    lastPinch = now;
    const next = !armed;
    setArmed(next);
  }
  if (rawName === "Closed_Fist" && hold >= 1) {
    if (armed) setArmed(false);
    gestureSince = now;
  }
  if (!armed) {
    releasePointer();
    return;
  }

  // one pointing finger drives the real system arrow
  if (pointerOn) {
    updatePointer(hand);
    return;
  }

  // swipe: a palm that crosses the frame quickly
  if (rawName === "Open_Palm" && trail.length > 2 && now - lastSwipe > SWIPE_COOLDOWN_MS) {
    const first = trail[0];
    const last = trail[trail.length - 1];
    const dx = last.x - first.x;
    const dy = Math.abs(last.y - first.y);
    if (Math.abs(dx) > SWIPE_MIN_DX && dy < SWIPE_MAX_DY) {
      lastSwipe = now;
      trail = [];
      emit(dx < 0 ? { type: "next" } : { type: "prev" }, dx < 0 ? "Swipe right · next screen" : "Swipe left · previous screen");
      return;
    }
  }

  // scroll with the victory sign
  if (rawName === "Victory") {
    if (lastScrollY === null) {
      lastScrollY = smoothY;
      scrollAcc = 0;
      lastScrollEmit = now;
      return;
    }
    const dy = smoothY - lastScrollY;
    lastScrollY = smoothY;
    if (Math.abs(dy) > SCROLL_DEADZONE) scrollAcc += dy * SCROLL_GAIN;
    // Small, steady steps are smoother than one big jump per few frames.
    // The unused part stays in the accumulator, so slow moves still add up.
    if (now - lastScrollEmit >= SCROLL_INTERVAL_MS && Math.abs(scrollAcc) >= 2) {
      const step = Math.max(-SCROLL_MAX_STEP, Math.min(SCROLL_MAX_STEP, Math.round(scrollAcc)));
      if (step) {
        scrollAcc = Math.max(-SCROLL_MAX_STEP, Math.min(SCROLL_MAX_STEP, scrollAcc - step));
        lastScrollEmit = now;
        emit({ type: "scroll", delta: step }, step > 0 ? "Scroll down" : "Scroll up");
      }
    }
    return;
  }

  // pinch to select
  const scale = Math.hypot(hand[0].x - hand[9].x, hand[0].y - hand[9].y) || 0.1;
  const pinch = Math.hypot(hand[4].x - hand[8].x, hand[4].y - hand[8].y) / scale;
  if (!pinchClosed && pinch < PINCH_ENTER) {
    pinchFrames += 1;
    if (pinchFrames >= PINCH_FRAMES && now - lastPinch > PINCH_COOLDOWN_MS) {
      pinchClosed = true;
      pinchFrames = 0;
      lastPinch = now;
      emit({ type: "select", x: 1 - smoothX, y: smoothY }, "Pinch · select");
    }
  } else if (pinch > PINCH_EXIT) {
    pinchFrames = 0;
    pinchClosed = false;
  }

  // thumbs rate a finished result
  if ((rawName === "Thumb_Up" || rawName === "Thumb_Down") && hold >= 1 && now - lastPinch > 700) {
    lastPinch = now;
    gestureSince = now;
    emit({ type: "rate", up: rawName === "Thumb_Up" }, rawName === "Thumb_Up" ? "Thumb up" : "Thumb down");
  }
}

/* connections drawn between the hand landmarks, same idea as the folder's overlay.py */
const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

function drawOverlay(
  hand: { x: number; y: number; z: number }[] | null,
  cursor: { x: number; y: number } | null,
  empty: boolean,
) {
  if (!canvas || !video) return;
  const w = canvas.clientWidth || 320;
  const h = canvas.clientHeight || 210;
  if (canvas.width !== w * 2 || canvas.height !== h * 2) {
    canvas.width = w * 2;
    canvas.height = h * 2;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (empty || !hand) return;

  const px = (p: { x: number }) => (1 - p.x) * w;
  const py = (p: { y: number }) => p.y * h;

  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(18,181,165,0.85)";
  BONES.forEach(([a, b]) => {
    ctx.beginPath();
    ctx.moveTo(px(hand[a]), py(hand[a]));
    ctx.lineTo(px(hand[b]), py(hand[b]));
    ctx.stroke();
  });

  hand.forEach((p, i) => {
    const tip = [4, 8, 12, 16, 20].includes(i);
    ctx.beginPath();
    ctx.arc(px(p), py(p), tip ? 4.2 : 2.6, 0, Math.PI * 2);
    ctx.fillStyle = tip ? "#FF7A1A" : "#FFFDF9";
    ctx.fill();
    if (tip) {
      ctx.strokeStyle = "#FF7A1A";
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
  });

  if (cursor) {
    ctx.beginPath();
    ctx.arc(cursor.x * w, cursor.y * h, 12, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255,122,26,0.9)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cursor.x * w, cursor.y * h, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = "#FF7A1A";
    ctx.fill();
  }
}

export function resetVisionState() {
  trail = [];
  lastGesture = "";
  gestureSince = 0;
  lastScrollY = null;
  scrollAcc = 0;
  lastScrollEmit = 0;
  pinchClosed = false;
  pinchFrames = 0;
}
