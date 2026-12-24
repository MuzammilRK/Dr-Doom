/**
 * Microphone capture for Victor.
 *
 * - One capture session at a time. A new session stops the old one.
 * - The selected microphone is requested explicitly; if it is gone, the
 *   default microphone is used and the real settings are reported.
 * - AudioWorklet removes DC offset and rumble below 80 Hz and sends 100 ms
 *   frames. ScriptProcessor is only a fallback when AudioWorklet fails.
 * - Real track settings come from track.getSettings(), not from the request.
 */
import type { VadMetrics } from "./vadCore.mjs";
import { createAdaptiveVad } from "./vadCore.mjs";

export interface MicDevice {
  deviceId: string;
  label: string;
  groupId?: string;
}

export interface MicFrame {
  /** Mono 16 kHz signed float samples. */
  samples: Float32Array;
  sampleRate: number;
  rms: number;
  rmsDb: number;
  peak: number;
  clipping: boolean;
}

export interface MicSettings {
  deviceId: string;
  label: string;
  sampleRate: number;
  channelCount: number;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  requestedNoiseSuppression: boolean;
  path: "worklet" | "script";
  fallbackReason: string;
  deviceFallback: boolean;
}

export interface MicCaptureOptions {
  deviceId?: string;
  noiseSuppression?: boolean;
  frameMs?: number;
  onFrame: (frame: MicFrame) => void;
  onDisconnect?: (message: string) => void;
}

export interface MicCaptureHandle {
  settings: MicSettings;
  stop: () => void;
  isActive: () => boolean;
}

const TARGET_RATE = 16000;
export const AUDIO_WORKLET_NAME = "victor-audio-processor";

let activeCapture: MicCaptureHandle | null = null;

export function micCaptureActive(): boolean {
  return !!activeCapture;
}

export function stopActiveCapture(): void {
  const current = activeCapture;
  activeCapture = null;
  if (current) {
    try {
      current.stop();
    } catch {
      /* already gone */
    }
  }
}

export function micErrorMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone permission was refused. Allow the microphone in Windows, then try again.";
  }
  if (name === "NotFoundError") return "No microphone was found. Plug one in, then try again.";
  if (name === "NotReadableError" || name === "AbortError") return "The microphone is busy or was disconnected.";
  if (name === "OverconstrainedError") return "The chosen microphone is not connected. Pick another one in Voice Center.";
  return err instanceof Error && err.message ? err.message : "The microphone did not start.";
}

export async function listMicrophones(): Promise<MicDevice[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const seen = new Set<string>();
    const out: MicDevice[] = [];
    devices
      .filter((device) => device.kind === "audioinput")
      .forEach((device, index) => {
        const id = device.deviceId || `mic-${index}`;
        if (seen.has(id)) return;
        seen.add(id);
        out.push({
          deviceId: device.deviceId,
          label: device.label || `Microphone ${out.length + 1}`,
          groupId: device.groupId || undefined,
        });
      });
    return out;
  } catch {
    return [];
  }
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (Math.abs(fromRate - toRate) < 1) return input;
  const outLen = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

function measure(samples: Float32Array): { rms: number; rmsDb: number; peak: number; clipping: boolean } {
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sum += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const level = Math.sqrt(sum / Math.max(1, samples.length));
  return {
    rms: level,
    rmsDb: Math.round(20 * Math.log10(Math.max(level, 1e-8)) * 10) / 10,
    peak,
    clipping: peak >= 0.98,
  };
}

export async function createMicCapture(options: MicCaptureOptions): Promise<MicCaptureHandle> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
    throw new Error("Microphone recording is not available.");
  }
  stopActiveCapture();

  const wantNoiseSuppression = options.noiseSuppression !== false;
  const baseAudio: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: wantNoiseSuppression,
    autoGainControl: true,
  };
  let stream: MediaStream;
  let deviceFallback = false;
  try {
    const constraints: MediaTrackConstraints = options.deviceId
      ? { ...baseAudio, deviceId: { exact: options.deviceId } }
      : baseAudio;
    stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
  } catch (err) {
    if (!options.deviceId) throw err;
    // The chosen microphone may be unplugged. Try the default microphone.
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
      deviceFallback = true;
    } catch {
      throw err;
    }
  }

  const track = stream.getAudioTracks()[0];
  if (!track) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error("No audio input track was found.");
  }

  let stopped = false;
  let ctx: AudioContext | null = null;
  let cleanupNodes: () => void = () => undefined;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    try {
      cleanupNodes();
    } catch {
      /* already gone */
    }
    try {
      track.removeEventListener("ended", onTrackEnded);
    } catch {
      /* ignore */
    }
    try {
      stream.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore */
    }
    if (ctx) {
      try {
        void ctx.close().catch(() => undefined);
      } catch {
        /* already closed */
      }
      ctx = null;
    }
    if (activeCapture && activeCapture.stop === stop) activeCapture = null;
  };

  function onTrackEnded() {
    if (stopped) return;
    stop();
    options.onDisconnect?.("The microphone was disconnected. Plug it in again or pick another one in Voice Center.");
  }

  try {
    let context: AudioContext;
    try {
      context = new AudioContext({ sampleRate: TARGET_RATE, latencyHint: "interactive" });
    } catch {
      context = new AudioContext();
    }
    ctx = context;
    if (context.state === "suspended") await context.resume();
    const source = context.createMediaStreamSource(stream);
    const sink = context.createGain();
    sink.gain.value = 0; // keeps the graph running without playing the mic back
    sink.connect(context.destination);

    const emit = (raw: Float32Array) => {
      if (stopped) return;
      const samples = Math.abs(context.sampleRate - TARGET_RATE) < 1 ? raw : resampleLinear(raw, context.sampleRate, TARGET_RATE);
      const level = measure(samples);
      options.onFrame({ samples, sampleRate: TARGET_RATE, ...level });
    };

    let path: "worklet" | "script" = "worklet";
    let fallbackReason = "";
    let scriptNode: ScriptProcessorNode | null = null;
    let workletNode: AudioWorkletNode | null = null;

    try {
      if (!context.audioWorklet) throw new Error("AudioWorklet is not supported in this runtime.");
      const workletUrl = new URL("audio/victor-audio-worklet.js", document.baseURI).href;
      await context.audioWorklet.addModule(workletUrl);
      if (stopped) throw new Error("Capture was stopped while starting.");
      const frameSamples = Math.max(320, Math.round(context.sampleRate * ((options.frameMs || 100) / 1000)));
      workletNode = new AudioWorkletNode(context, AUDIO_WORKLET_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: "explicit",
        processorOptions: { frameSamples },
      });
      workletNode.port.onmessage = (event: MessageEvent) => {
        const data = event.data as { samples?: ArrayBuffer } | null;
        if (data?.samples) emit(new Float32Array(data.samples));
      };
      source.connect(workletNode);
      workletNode.connect(sink);
      cleanupNodes = () => {
        if (workletNode) {
          workletNode.port.onmessage = null;
          workletNode.disconnect();
        }
        source.disconnect();
        sink.disconnect();
      };
    } catch (err) {
      path = "script";
      fallbackReason = err instanceof Error ? err.message : String(err);
      scriptNode = context.createScriptProcessor(4096, 1, 1);
      scriptNode.onaudioprocess = (event) => {
        const input = event.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        emit(copy);
      };
      source.connect(scriptNode);
      scriptNode.connect(sink);
      cleanupNodes = () => {
        if (scriptNode) {
          scriptNode.onaudioprocess = null;
          scriptNode.disconnect();
        }
        source.disconnect();
        sink.disconnect();
      };
    }

    const actual = track.getSettings ? track.getSettings() : {};
    const settings: MicSettings = {
      deviceId: String(actual.deviceId || options.deviceId || "default"),
      label: track.label || "Default microphone",
      sampleRate: Number(actual.sampleRate || context.sampleRate) || context.sampleRate,
      channelCount: Number(actual.channelCount || 1),
      echoCancellation: actual.echoCancellation === true,
      noiseSuppression: actual.noiseSuppression === true,
      autoGainControl: actual.autoGainControl === true,
      requestedNoiseSuppression: wantNoiseSuppression,
      path,
      fallbackReason,
      deviceFallback,
    };

    track.addEventListener("ended", onTrackEnded);
    const handle: MicCaptureHandle = { settings, stop, isActive: () => !stopped };
    activeCapture = handle;
    return handle;
  } catch (err) {
    stop();
    throw err;
  }
}

export interface MicTestResult {
  ok: boolean;
  settings?: MicSettings;
  error?: string;
  metrics?: VadMetrics;
  summary?: { speechMs: number; totalMs: number; speechRatio: number; noiseFloorDb: number | null; speechSnrDb: number };
}

/**
 * Record for a fixed time and report live metrics from the real microphone.
 * No audio is saved or sent anywhere.
 */
export function runMicTest(
  durationMs: number,
  onMetrics: (metrics: VadMetrics, settings: MicSettings) => void,
  options: { deviceId?: string; noiseSuppression?: boolean } = {},
): Promise<MicTestResult> {
  return new Promise((resolve) => {
    let handle: MicCaptureHandle | null = null;
    let timer = 0;
    let last: VadMetrics | undefined;
    const vad = createAdaptiveVad();
    let done = false;
    const finish = (res: MicTestResult) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      if (handle) handle.stop();
      resolve(res);
    };
    void createMicCapture({
      deviceId: options.deviceId,
      noiseSuppression: options.noiseSuppression,
      onFrame: (frame) => {
        if (!handle) return;
        last = vad.analyze(frame.samples, frame.sampleRate);
        onMetrics(last, handle.settings);
      },
      onDisconnect: (message) => finish({ ok: false, error: message }),
    })
      .then((created) => {
        if (done) {
          created.stop();
          return;
        }
        handle = created;
        timer = window.setTimeout(() => {
          const s = vad.summary();
          finish({
            ok: true,
            settings: created.settings,
            metrics: last,
            summary: {
              speechMs: s.speechMs,
              totalMs: s.totalMs,
              speechRatio: s.speechRatio,
              noiseFloorDb: s.noiseFloorDb,
              speechSnrDb: s.speechSnrDb,
            },
          });
        }, Math.max(1000, durationMs));
      })
      .catch((err) => finish({ ok: false, error: micErrorMessage(err) }));
  });
}
