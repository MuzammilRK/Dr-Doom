export type WakeState = "standby" | "activated" | "listening" | "processing" | "offline";

export const WAKE_STATES: WakeState[];

export const DEFAULT_WAKE: {
  wakeWord: string;
  altPhrase: string;
  sensitivity: number;
  timeoutMs: number;
};

export interface WakeOptions {
  wakeWord?: string;
  altPhrase?: string;
  sensitivity?: number;
  timeoutMs?: number;
  enabled?: boolean;
}

export interface WakeSnapshot {
  state: WakeState;
  muted: boolean;
  sensitivity: number;
  timeoutMs: number;
  activations: number;
  falseStarts: number;
  lastText: string;
}

export function normalizePhrase(text: string): string;
export function clampSensitivity(value: unknown): number;
export function parseWakePhrase(text: string, options?: WakeOptions): { wake: boolean; rest: string };

export function createWakeMachine(options?: WakeOptions): {
  readonly state: WakeState;
  readonly snapshot: WakeSnapshot;
  setEnabled(on: boolean): void;
  mute(): void;
  unmute(): void;
  setSensitivity(value: number): void;
  tick(now?: number): boolean;
  transcript(text: string, now?: number): { action: "none" | "activated" | "instruction"; text: string; state: WakeState };
  done(): void;
};
