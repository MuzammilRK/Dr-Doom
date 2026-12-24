export type LoopState = "off" | "standby" | "activated" | "listening" | "thinking" | "speaking";

export interface VoiceLoopSnapshot {
  state: LoopState;
  turns: number;
  wakeCount: number;
}

export interface VoiceLoopCore {
  readonly state: LoopState;
  readonly turns: number;
  readonly wakeCount: number;
  snapshot(): VoiceLoopSnapshot;
  start(): LoopState;
  stop(): LoopState;
  wake(): boolean;
  ackDone(): boolean;
  heard(text: string): string | null;
  replyStart(): boolean;
  /** The instruction was handled silently (for example a pointer move). Listen again. */
  replySkipped(): boolean;
  replyEnd(keepListening?: boolean): boolean;
  bargeIn(): boolean;
  silence(): boolean;
  fail(): LoopState;
  toStandby(): LoopState;
}

export const LOOP_STATES: LoopState[];
export function createVoiceLoopCore(): VoiceLoopCore;
