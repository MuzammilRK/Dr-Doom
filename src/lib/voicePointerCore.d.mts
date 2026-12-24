export interface VoicePointerSettings {
  speed: number;
  stepPx: number;
  smoothMs: number;
  scrollStep: number;
  priority: "voice" | "gesture";
  feedback: boolean;
}
export const DEFAULT_POINTER_SETTINGS: VoicePointerSettings;
export const POINTER_DIRECTIONS: string[];
export function normalizePointerSettings(patch?: Partial<VoicePointerSettings> | Record<string, unknown> | null): VoicePointerSettings;
export function cleanPointerPhrase(text: string): string;
export type VoicePointerAction =
  | { type: "activate" | "disable" | "stop" | "click" | "double-click" | "right-click" | "drag" | "release" }
  | { type: "move"; direction: string; amount: number }
  | { type: "scroll"; direction: string; delta: number }
  | { type: "speed"; delta: number };
export function parseVoicePointerCommand(
  text: string,
  options?: { settings?: Partial<VoicePointerSettings>; enabled?: boolean },
): { kind: "command"; action: VoicePointerAction; enabledRequired: boolean } | { kind: "ignored" } | { kind: "none" };
export function movementVector(direction: string, amountPx: number): { dx: number; dy: number };
export function easedProgress(t: number): number;
export function planMotion(action: { direction: string; amount?: number }, settings?: Partial<VoicePointerSettings>): {
  dx: number;
  dy: number;
  distance: number;
  durationMs: number;
  speed: number;
  direction: string;
};
export function nextMotionStep(
  plan: { dx: number; dy: number; distance: number; durationMs: number },
  elapsedMs: number,
  sentDistance: number,
  carry?: number,
): { dx: number; dy: number; moved: number; totalSent: number; carry: number; done: boolean };
export function adjustSpeed(current: number, delta: number): number;
