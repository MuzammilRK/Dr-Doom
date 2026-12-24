/**
 * Wake-word test: streams short 16 kHz frames from the shared microphone to
 * the local keyword spotter and reports whether "Victor" is heard. It uses
 * the same engine and sensitivity as always-listening; no cloud service.
 */
import { bridge } from "./bridge";
import { acquireMic, micErrorMessage, type MicLease } from "./audio/micManager";

export interface WakeTestResult {
  ok: boolean;
  detected: boolean;
  keyword?: string;
  error?: string;
  ms?: number;
  samplesSent?: number;
}

const CHUNK = 640; // 40 ms at 16 kHz

function encodePcm16(samples: Float32Array): string {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(v * 32767), true);
  }
  const bytes = new Uint8Array(buf);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(binary);
}

export function runWakeTest(options: { sensitivity?: number; timeoutMs?: number; onStatus?: (text: string) => void } = {}): Promise<WakeTestResult> {
  const sensitivity = options.sensitivity ?? 0.6;
  const timeoutMs = options.timeoutMs ?? 9000;
  return new Promise((resolve) => {
    let lease: MicLease | null = null;
    let offEvent: (() => void) | null = null;
    let timer = 0;
    let done = false;
    let startedAt = 0;
    let sent = 0;
    let pending: Float32Array[] = [];
    let pendingCount = 0;

    const finish = (result: WakeTestResult) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      pending = [];
      pendingCount = 0;
      try {
        offEvent?.();
      } catch {
        /* ignore */
      }
      offEvent = null;
      try {
        lease?.release();
      } catch {
        /* already released */
      }
      lease = null;
      void bridge()
        .wakeReset?.()
        .catch(() => undefined);
      resolve(result);
    };

    void (async () => {
      try {
        const status = await bridge().wakeStatus?.();
        if (!status?.ok) {
          finish({ ok: false, detected: false, error: status?.error || "The local wake-word engine is not ready." });
          return;
        }
        const begun = await bridge().wakeStart?.({ sensitivity });
        if (!begun?.ok) {
          finish({ ok: false, detected: false, error: begun?.error || "The wake-word engine did not start." });
          return;
        }
        offEvent = bridge().onEvent((event) => {
          if (event.type !== "voice:wake") return;
          finish({
            ok: true,
            detected: true,
            keyword: event.keyword || "Victor",
            ms: Math.round(performance.now() - startedAt),
            samplesSent: sent,
          });
        });
        lease = await acquireMic(
          (frame) => {
            if (done) return;
            const copy = new Float32Array(frame.samples.length);
            copy.set(frame.samples);
            pending.push(copy);
            pendingCount += copy.length;
            while (pendingCount >= CHUNK) {
              const chunk = new Float32Array(CHUNK);
              let at = 0;
              while (at < CHUNK && pending.length) {
                const head = pending[0];
                const take = Math.min(head.length, CHUNK - at);
                chunk.set(head.subarray(0, take), at);
                at += take;
                if (take === head.length) pending.shift();
                else pending[0] = head.subarray(take);
              }
              pendingCount -= CHUNK;
              bridge().wakeChunk?.(encodePcm16(chunk));
              sent += CHUNK;
            }
          },
          { frameMs: 40 },
        );
        if (done) {
          lease.release();
          lease = null;
          return;
        }
        startedAt = performance.now();
        options.onStatus?.("Say “Victor” now.");
        timer = window.setTimeout(() => {
          finish({
            ok: true,
            detected: false,
            error: "I did not hear the wake word in time. Try again, a little closer to the microphone.",
            samplesSent: sent,
          });
        }, Math.max(1500, timeoutMs));
      } catch (err) {
        finish({ ok: false, detected: false, error: micErrorMessage(err) });
      }
    })();
  });
}
