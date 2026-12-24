export interface VadMetrics {
  speech: boolean;
  speechLike: boolean;
  speechNow: boolean;
  probability: number;
  rmsDb: number;
  noiseFloorDb: number;
  snrDb: number;
  flatness: number;
  zcr: number;
  voiced: boolean;
  frameMs: number;
  speechMs: number;
  totalMs: number;
}

export interface VadSummary {
  speechMs: number;
  totalMs: number;
  speechRatio: number;
  frames: number;
  framesWithSpeech: number;
  noiseFloorDb: number | null;
  speechSnrDb: number;
}

export interface AdaptiveVad {
  analyze(samples: Float32Array, sampleRate?: number): VadMetrics;
  reset(): void;
  summary(): VadSummary;
  readonly active: boolean;
  readonly noiseFloorDb: number | null;
}

export function toDb(value: number): number;
export function rms(samples: Float32Array): number;
export function zeroCrossingRate(samples: Float32Array): number;
export function spectralFlatness(samples: Float32Array, sampleRate?: number): number;
export const DEFAULT_VAD: Record<string, number>;
export function createAdaptiveVad(options?: Partial<typeof DEFAULT_VAD>): AdaptiveVad;
