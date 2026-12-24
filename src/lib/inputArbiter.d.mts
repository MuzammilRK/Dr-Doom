export const ARBITER_SOURCES: string[];
export interface ArbiterDecision {
  allowed: boolean;
  source: string;
  action: string;
  reason: string;
}
export interface InputArbiter {
  request(source: string, action: string): ArbiterDecision;
  release(source: string): void;
  reset(): void;
  setPriority(next: string): void;
  setActive(source: string, on: boolean): void;
  readonly priority: string;
  readonly buttonOwner: string | null;
  readonly activeController: string;
  snapshot(): {
    priority: string;
    voiceEnabled: boolean;
    gestureActive: boolean;
    buttonOwner: string | null;
    activeController: string;
    lastReason: string;
    lastGranted: string;
    lastDenied: string;
  };
}
export function createInputArbiter(options?: { priority?: string }): InputArbiter;
export const pointerArbiter: InputArbiter;
