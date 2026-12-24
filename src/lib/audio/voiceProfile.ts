/**
 * Voice profile sample recording for "Recognise my voice".
 *
 * Each sample is one short, clean sentence recorded through the same capture
 * pipeline as normal speech. The raw PCM stays in memory until the user
 * presses Save; nothing is written to disk and nothing leaves this PC.
 */
import {
  acquireMic,
  configure as configureMic,
  micErrorMessage,
  subscribeMicStatus,
  type MicLease,
  type MicSettings,
} from "./micManager";
import { createAdaptiveVad } from "./vadCore.mjs";

export interface VoiceSample {
  /** Base64 of 16 kHz signed 16-bit mono PCM. */
  audio: string;
  durationMs: number;
  speechMs: number;
  snrDb: number;
  noiseFloorDb: number;
  clipping: boolean;
  transcript?: string;
  settings?: MicSettings;
}

export interface RecordSampleResult {
  ok: boolean;
  sample?: VoiceSample;
  error?: string;
}

export function encodePcm16Base64(samples: Float32Array): string {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(v * 32767), true);
  }
  const bytes = new Uint8Array(buf);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

const MAX_SAMPLE_MS = 8000;
const MAX_WAIT_SPEECH_MS = 8000;
const TARGET_SPEECH_MS = 1800;
const END_SILENCE_MS = 900;

export function recordVoiceSample(options: { deviceId?: string; noiseSuppression?: boolean } = {}): Promise<RecordSampleResult> {
  return new Promise((resolve) => {
    let lease: MicLease | null = null;
    let unsubscribe: (() => void) | null = null;
    let done = false;
    let startedAt = 0;
    let lastSpeechAt = 0;
    let speechMs = 0;
    let clipping = false;
    const chunks: Float32Array[] = [];
    const snrValues: number[] = [];
    const vad = createAdaptiveVad();

    const finish = (result: RecordSampleResult) => {
      if (done) return;
      done = true;
      try {
        unsubscribe?.();
      } catch {
        /* ignore */
      }
      unsubscribe = null;
      if (lease) {
        lease.release();
        lease = null;
      }
      resolve(result);
    };

    if (options.deviceId !== undefined || options.noiseSuppression !== undefined) {
      configureMic({ deviceId: options.deviceId, noiseSuppression: options.noiseSuppression !== false });
    }
    void (async () => {
      try {
        lease = await acquireMic((frame) => {
        if (!lease || done) return;
        const now = performance.now();
        if (!startedAt) startedAt = now;
        chunks.push(frame.samples);
        if (frame.clipping) clipping = true;
        const m = vad.analyze(frame.samples, frame.sampleRate);
        if (m.speechNow) {
          speechMs += m.frameMs;
          lastSpeechAt = now;
          snrValues.push(m.snrDb);
        }
        const elapsed = now - startedAt;
        const quietFor = lastSpeechAt ? now - lastSpeechAt : elapsed;
        const enough = speechMs >= TARGET_SPEECH_MS && quietFor >= END_SILENCE_MS;
        const tooLong = elapsed >= MAX_SAMPLE_MS;
        const noSpeech = !lastSpeechAt && elapsed >= MAX_WAIT_SPEECH_MS;
        if (enough || tooLong || noSpeech) {
          if (speechMs < 1000) {
            finish({
              ok: false,
              error: "I heard too little speech for a voice sample. Speak for about 2 seconds, closer to the microphone.",
            });
            return;
          }
          const total = chunks.reduce((n, c) => n + c.length, 0);
          const flat = new Float32Array(total);
          let at = 0;
          for (const c of chunks) {
            flat.set(c, at);
            at += c.length;
          }
          const summary = vad.summary();
          const avgSnr = snrValues.length ? snrValues.reduce((a, b) => a + b, 0) / snrValues.length : summary.speechSnrDb;
          finish({
            ok: true,
            sample: {
              audio: encodePcm16Base64(flat),
              durationMs: Math.round((flat.length / 16000) * 1000),
              speechMs: Math.round(speechMs),
              snrDb: Math.round(avgSnr * 10) / 10,
              noiseFloorDb: summary.noiseFloorDb ?? 0,
              clipping,
              settings: lease.settings || undefined,
            },
          });
        }
      }, { frameMs: 100 });
        if (done) {
          lease?.release();
          lease = null;
          return;
        }
        unsubscribe = subscribeMicStatus((snap) => {
          if (["disconnected", "unavailable", "denied", "busy", "unsupported"].includes(snap.status)) {
            finish({ ok: false, error: snap.error || "The microphone stopped." });
          }
        });
      } catch (err) {
        finish({ ok: false, error: micErrorMessage(err) });
      }
    })();
  });
}
