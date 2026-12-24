/**
 * Adaptive voice activity detection (plain ESM, no DOM, no network).
 *
 * Loudness alone is not speech. Each frame is scored with:
 *   - level above an adaptive noise floor (dB),
 *   - spectral flatness (noise is flat, voiced speech is not),
 *   - zero-crossing rate (clicks and hiss cross much more often).
 *
 * The noise floor follows the room while nobody speaks. It rises slowly so
 * background talk cannot quickly make the detector more sensitive.
 */

export function toDb(value) {
  return 20 * Math.log10(Math.max(Number(value) || 0, 1e-8));
}

export function rms(samples) {
  if (!samples || !samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

export function zeroCrossingRate(samples) {
  if (!samples || samples.length < 2) return 0;
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) {
    if ((samples[i - 1] >= 0 && samples[i] < 0) || (samples[i - 1] < 0 && samples[i] >= 0)) crossings += 1;
  }
  return crossings / (samples.length - 1);
}

/** In-place radix-2 FFT. `re` and `im` length must be a power of two. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < len / 2; k++) {
        const uRe = re[i + k];
        const uIm = im[i + k];
        const vRe = re[i + k + len / 2] * curRe - im[i + k + len / 2] * curIm;
        const vIm = re[i + k + len / 2] * curIm + im[i + k + len / 2] * curRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + len / 2] = uRe - vRe;
        im[i + k + len / 2] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

/**
 * Spectral flatness in the speech band (100 Hz … 4 kHz): 0 = tonal, 1 = flat noise.
 * Uses a 512-point Hann-windowed FFT from the centre of the frame.
 */
export function spectralFlatness(samples, sampleRate = 16000) {
  const N = 512;
  if (!samples || samples.length < 64) return 0.5;
  const start = Math.max(0, Math.floor((samples.length - N) / 2));
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const s = start + i < samples.length ? samples[start + i] : 0;
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
    re[i] = s * w;
  }
  fft(re, im);
  const kMin = Math.max(1, Math.round((100 * N) / sampleRate));
  const kMax = Math.min(N / 2 - 1, Math.round((4000 * N) / sampleRate));
  let sum = 0;
  let logSum = 0;
  let count = 0;
  for (let k = kMin; k <= kMax; k++) {
    const p = re[k] * re[k] + im[k] * im[k] + 1e-12;
    sum += p;
    logSum += Math.log(p);
    count += 1;
  }
  if (!count || sum <= 0) return 1;
  const arith = sum / count;
  const geo = Math.exp(logSum / count);
  return Math.min(1, Math.max(0, geo / arith));
}

export const DEFAULT_VAD = {
  /** SNR needed to start speech, in dB above the room noise floor. */
  startSnrDb: 8.5,
  /** Lower SNR while speech is already running (hysteresis). */
  endSnrDb: 4.5,
  /** Minimum speech before a frame counts as voice. */
  minSpeechMs: 120,
  /** Pause that ends one spoken sentence. */
  silenceMs: 800,
  /** Signals flatter than this look like noise, not voiced speech. */
  maxFlatness: 0.55,
  minZcr: 0.004,
  maxZcr: 0.38,
  /** Noise floor movement per frame, in dB per dB of difference. */
  noiseAdaptUp: 0.02,
  noiseAdaptDown: 0.15,
  /** Absolute level below this is treated as silence, in dBFS. */
  floorLimitDb: -55,
};

/**
 * Create a stateful detector. Feed one frame at a time with analyze().
 */
export function createAdaptiveVad(options = {}) {
  const cfg = { ...DEFAULT_VAD, ...options };
  let noiseFloorDb = null;
  let active = false;
  let silenceRunMs = 0;
  let speechMs = 0;
  let totalMs = 0;
  let framesWithSpeech = 0;
  let frames = 0;
  const snrHistory = [];

  function reset() {
    noiseFloorDb = null;
    active = false;
    silenceRunMs = 0;
    speechMs = 0;
    totalMs = 0;
    framesWithSpeech = 0;
    frames = 0;
    snrHistory.length = 0;
  }

  function analyze(samples, sampleRate = 16000) {
    const frameSamples = samples ? samples.length : 0;
    const frameMs = Math.max(1, Math.round((frameSamples / sampleRate) * 1000));
    totalMs += frameMs;
    frames += 1;
    const level = rms(samples);
    const rmsDb = toDb(level);
    const zcr = zeroCrossingRate(samples);
    const flatness = spectralFlatness(samples, sampleRate);

    if (noiseFloorDb === null) noiseFloorDb = Math.min(rmsDb, -30);

    // Track the room only while speech is not running.
    if (!active) {
      const diff = rmsDb - noiseFloorDb;
      const rate = diff < 0 ? cfg.noiseAdaptDown : cfg.noiseAdaptUp;
      noiseFloorDb += rate * diff;
    } else if (rmsDb < noiseFloorDb) {
      noiseFloorDb += cfg.noiseAdaptDown * (rmsDb - noiseFloorDb);
    }
    noiseFloorDb = Math.max(-80, Math.min(0, noiseFloorDb));
    const snrDb = rmsDb - noiseFloorDb;

    const zcrOk = zcr >= cfg.minZcr && zcr <= cfg.maxZcr;
    const voiced = flatness <= cfg.maxFlatness && zcrOk;
    const above = rmsDb > cfg.floorLimitDb && snrDb >= (active ? cfg.endSnrDb : cfg.startSnrDb);
    const speechLike = above && voiced;

    const snrScore = Math.max(0, Math.min(1, (snrDb - 2) / 16));
    const flatScore = Math.max(0, Math.min(1, (0.65 - flatness) / 0.45));
    const zcrScore = zcrOk ? 1 : 0.15;
    let probability = 0.55 * snrScore + 0.35 * flatScore + 0.1 * zcrScore;
    if (!speechLike) probability = Math.min(probability, 0.35);
    if (rmsDb <= cfg.floorLimitDb) probability = 0;
    probability = Math.max(0, Math.min(1, Math.round(probability * 100) / 100));

    if (!active && speechLike) {
      active = true;
      silenceRunMs = 0;
    }
    let speechNow = false;
    if (active) {
      const ongoing = rmsDb > cfg.floorLimitDb && snrDb >= cfg.endSnrDb;
      if (ongoing) {
        silenceRunMs = 0;
        speechMs += frameMs;
        speechNow = true;
      } else {
        silenceRunMs += frameMs;
      }
      if (silenceRunMs > cfg.silenceMs) {
        active = false;
        silenceRunMs = 0;
      }
    }
    if (speechNow) {
      framesWithSpeech += 1;
      snrHistory.push(snrDb);
      if (snrHistory.length > 50) snrHistory.shift();
    }

    return {
      speech: active,
      speechLike,
      speechNow,
      probability,
      rmsDb: Math.round(rmsDb * 10) / 10,
      noiseFloorDb: Math.round(noiseFloorDb * 10) / 10,
      snrDb: Math.round(snrDb * 10) / 10,
      flatness: Math.round(flatness * 1000) / 1000,
      zcr: Math.round(zcr * 1000) / 1000,
      voiced,
      frameMs,
      speechMs,
      totalMs,
    };
  }

  function summary() {
    const avgSnr = snrHistory.length ? snrHistory.reduce((a, b) => a + b, 0) / snrHistory.length : 0;
    return {
      speechMs,
      totalMs,
      speechRatio: totalMs ? Math.round((speechMs / totalMs) * 1000) / 1000 : 0,
      frames,
      framesWithSpeech,
      noiseFloorDb: noiseFloorDb === null ? null : Math.round(noiseFloorDb * 10) / 10,
      speechSnrDb: Math.round(avgSnr * 10) / 10,
    };
  }

  return {
    analyze,
    reset,
    summary,
    get active() {
      return active;
    },
    get noiseFloorDb() {
      return noiseFloorDb === null ? null : Math.round(noiseFloorDb * 10) / 10;
    },
  };
}
