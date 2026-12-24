/**
 * Last measured voice values, shown in Victor Voice Center.
 * Values only change when a real check or transcript happens. Nothing here
 * is invented: before the first check the panel says "Not measured yet".
 */
import type { SpeakerCheck } from "../types";

export interface SpeakerTelemetry {
  decision: SpeakerCheck["decision"];
  score: number | null;
  enrolled: boolean;
  at: string;
  reason?: string;
}

export interface VoiceTelemetry {
  transcript: string;
  transcriptAt: string;
  speaker: SpeakerTelemetry | null;
}

let state: VoiceTelemetry = { transcript: "", transcriptAt: "", speaker: null };
const listeners = new Set<(value: VoiceTelemetry) => void>();

function emit() {
  listeners.forEach((cb) => cb(state));
}

export function recordSpeakerCheck(check: SpeakerCheck | null | undefined): void {
  if (!check || !check.enrolled) return;
  state = {
    ...state,
    speaker: {
      decision: check.decision,
      score: typeof check.score === "number" ? check.score : null,
      enrolled: true,
      at: new Date().toISOString(),
      reason: check.reason,
    },
  };
  emit();
}

export function recordTranscript(text: string): void {
  const clean = String(text || "").trim();
  if (!clean) return;
  state = { ...state, transcript: clean, transcriptAt: new Date().toISOString() };
  emit();
}

export function telemetrySnapshot(): VoiceTelemetry {
  return state;
}

export function subscribeTelemetry(cb: (value: VoiceTelemetry) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
