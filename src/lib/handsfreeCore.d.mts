export type HandsFreeMode = "both" | "voice" | "gesture";

export type IntentType =
  | "move"
  | "move-by"
  | "click"
  | "double-click"
  | "right-click"
  | "press"
  | "release"
  | "right-press"
  | "right-release"
  | "drag"
  | "drop"
  | "scroll"
  | "freeze"
  | "resume"
  | "stop";

export interface HandBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface HandsFreeIntent {
  type: IntentType;
  /** Which mouse button a press or release acts on. Left by default. */
  button?: "left" | "right";
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  delta?: number;
  absolute?: boolean;
  release?: boolean;
}

export interface HandsFreeSettings {
  mode: HandsFreeMode;
  sensitivity: number;
  smoothing: number;
  speechConfidence: number;
  clickCooldownMs: number;
  scrollCooldownMs: number;
  sourceLockMs: number;
  dragHoldMs: number;
  gestureRightClick: string;
  gestureScroll: string;
  gestureFreeze: string;
  gestureResume: string;
  rightClickHoldMs: number;
  doubleClickWindowMs: number;
  pinchOn: number;
  pinchOff: number;
  calibration: HandBox;
  invertX: boolean;
}

export type PointerPhase =
  | "IDLE"
  | "POINTING"
  | "GESTURE_DETECTED"
  | "PRESSING"
  | "HOLDING"
  | "DRAGGING"
  | "SCROLLING"
  | "PAUSED"
  | "ERROR";

export interface PhaseChange {
  from: string;
  to: string;
  at: number;
  reason: string;
}

export interface RouterState {
  enabled: boolean;
  paused: boolean;
  frozen: boolean;
  halted: boolean;
  pressOwner: "gesture" | "voice" | "ui" | null;
  buttons: { left: boolean; right: boolean };
  lastIntent: string;
  lastSource: string;
  lastReason: string;
  lastAt: number;
}

export interface RouterDecision {
  allowed: boolean;
  reason: string;
  intent?: HandsFreeIntent;
}

export interface PointerRouter {
  submit(intent: HandsFreeIntent, source: "gesture" | "voice" | "ui", at?: number): RouterDecision;
  setEnabled(on: boolean): void;
  setPaused(on: boolean): void;
  setFrozen(on: boolean): void;
  reset(): void;
  setSettings(patch: Partial<HandsFreeSettings>): HandsFreeSettings;
  readonly settings: HandsFreeSettings;
  readonly snapshot: RouterState;
}

export type VoiceResult =
  | { kind: "intent"; intent: HandsFreeIntent; confidence: number; phrase: string }
  | { kind: "confirm"; phrase: string; label: string; question: string }
  | { kind: "ambiguous"; phrase: string }
  | { kind: "low-confidence"; phrase: string; confidence: number }
  | { kind: "ignored" };

export interface Smoother {
  push(point: { x: number; y: number }, at?: number): { x: number; y: number };
  snap(point: { x: number; y: number }): { x: number; y: number };
  reset(): void;
  readonly value: { x: number; y: number } | null;
  setSmoothing(value: number): void;
}

export interface OneEuroFilter {
  filter(next: number, at?: number): number;
  reset(): void;
  readonly value: number | null;
}

export type HandLandmark = { x: number; y: number; z?: number };

export type HandState = "idle" | "pointing" | "gesture";

export interface HandReading {
  present: boolean;
  gesture: string;
  pointing: boolean;
  fist: boolean;
  palm: boolean;
  victory: boolean;
  thumb: boolean;
  pinch: boolean;
  /** 0..1: how clear the hand shape is to the reader. */
  confidence?: number;
  pinchRatio: number;
  tip?: HandLandmark;
  center?: HandLandmark;
}

export type HandEvent =
  | { type: "click" }
  | { type: "double-click" }
  | { type: "right-click" }
  | { type: "drag" }
  | { type: "drop" }
  | { type: "freeze" }
  | { type: "resume" };

export interface HandGateFrame {
  state: HandState;
  gesture: string;
  point: { x: number; y: number } | null;
  events: HandEvent[];
  dragging: boolean;
  present: boolean;
  pinch: number;
  phase: PointerPhase;
  confidence: number;
  /** Wheel speed in units per second from the scroll gesture. Negative scrolls the page down. */
  scrollRate: number;
}

export interface HandGateLive {
  dragHoldMs?: number;
  clickCooldownMs?: number;
  scrollCooldownMs?: number;
  pinchOn?: number;
  pinchOff?: number;
  doubleClickWindowMs?: number;
  rightClickHoldMs?: number;
  gestureRightClick?: string;
  gestureScroll?: string;
  gestureFreeze?: string;
  gestureResume?: string;
  frozen?: boolean;
  model?: string;
}

export interface HandGate {
  update(hand: HandLandmark[] | null | undefined, at?: number, live?: HandGateLive): HandGateFrame;
  reset(): void;
  /** Mark an external fault, so the panel can show ERROR. */
  fail(at?: number, reason?: string): void;
  readonly state: HandState;
  readonly phase: PointerPhase;
  readonly dragging: boolean;
  /** The last state changes, newest first. */
  readonly log: PhaseChange[];
}

export declare const DEFAULT_SETTINGS: HandsFreeSettings;
export declare const MODES: HandsFreeMode[];
export declare const INTENTS: IntentType[];
export declare const PRESS_INTENTS: string[];
export declare const RELEASE_INTENTS: string[];
export declare const GESTURE_CHOICES: string[];
export declare const POINTER_PHASES: PointerPhase[];
export declare function clamp01(value: number): number;
export declare function clamp(value: number, min: number, max: number): number;
export declare function normalizeSettings(patch?: Partial<HandsFreeSettings> | Record<string, unknown>): Partial<HandsFreeSettings>;
export declare function normalizeCalibration(box?: Partial<HandBox> | null): HandBox;
export declare function mapPoint(
  point: { x?: number; y?: number },
  calibration: HandBox | undefined,
  sensitivity?: number,
): { x: number; y: number };
export declare function lowpass(prev: number, next: number, smoothing: number): number;
export declare function createSmoother(options?: { smoothing?: number; maxSpeed?: number; deadband?: number }): Smoother;
export declare function createOneEuroFilter(options?: { minCutoff?: number; beta?: number; dCutoff?: number }): OneEuroFilter;
export declare function cutoffForSmoothing(smoothing: number): number;
export declare function betaForSmoothing(smoothing: number): number;
export declare function fingerStates(
  hand: HandLandmark[],
): {
  index: boolean;
  middle: boolean;
  ring: boolean;
  pinky: boolean;
  thumb: boolean;
  indexForward: boolean;
  palm: number;
  pinch: number;
  tip: HandLandmark;
  center: HandLandmark;
} | null;
export declare function classifyHand(hand: HandLandmark[] | null | undefined, modelGesture?: string): HandReading;
export declare function createHandGate(options?: {
  dragHoldMs?: number;
  clickCooldownMs?: number;
  scrollCooldownMs?: number;
  freezeHoldMs?: number;
  resumeHoldMs?: number;
  pinchOn?: number;
  pinchOff?: number;
  rightClickHoldMs?: number;
  doubleClickWindowMs?: number;
  gestureRightClick?: string;
  gestureScroll?: string;
  gestureFreeze?: string;
  gestureResume?: string;
}): HandGate;

export type SimPose = "point" | "pinch" | "fist" | "thumb" | "palm" | "victory" | "none";
export declare const SIM_POSES: SimPose[];
export declare function buildSimHand(
  pose?: SimPose,
  point?: { x?: number; y?: number },
  size?: number,
): Array<{ x: number; y: number; z: number }>;
export declare function simGestureLabel(pose?: SimPose | string): string;
export declare function createRouter(initialSettings?: Partial<HandsFreeSettings>): PointerRouter;
export declare function parseVoiceCommand(
  text: string,
  confidence?: number,
  settings?: Partial<HandsFreeSettings>,
): VoiceResult;
export declare function describeIntent(intent: Partial<HandsFreeIntent> | null | undefined): string;
