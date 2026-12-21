import { bridge } from "./bridge";

export type VoiceState = "idle" | "activated" | "listening" | "thinking" | "speaking" | "paused" | "offline";

/** Shared signal that the 3D orb reads every frame. No React re-render needed. */
export const orbSignal: { amplitude: number; state: VoiceState } = { amplitude: 0, state: "idle" };

let audioCtx: AudioContext | null = null;
let currentAudio: HTMLAudioElement | null = null;
let analyser: AnalyserNode | null = null;
let ampRaf = 0;
let fakeAmpTimer: number | null = null;
let currentAbort: (() => void) | null = null;

function context(): AudioContext {
  if (!audioCtx) audioCtx = new AudioContext();
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}

function tickAnalyser(active: () => boolean) {
  cancelAnimationFrame(ampRaf);
  const data = new Uint8Array(128);
  const loop = () => {
    if (!active()) {
      orbSignal.amplitude = Math.max(0, orbSignal.amplitude - 0.06);
      return;
    }
    if (analyser) {
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < 64; i++) sum += data[i];
      const avg = sum / 64 / 255;
      orbSignal.amplitude = Math.min(1, avg * 2.1);
    }
    ampRaf = requestAnimationFrame(loop);
  };
  ampRaf = requestAnimationFrame(loop);
}

function simulateSpeechEnvelope(active: () => boolean) {
  if (fakeAmpTimer) window.clearInterval(fakeAmpTimer);
  fakeAmpTimer = window.setInterval(() => {
    if (!active()) {
      orbSignal.amplitude *= 0.85;
      return;
    }
    const t = performance.now() / 1000;
    const env =
      0.25 +
      0.22 * Math.abs(Math.sin(t * 9.3)) +
      0.18 * Math.abs(Math.sin(t * 4.1 + 1.2)) +
      (Math.random() > 0.86 ? 0.22 : 0);
    orbSignal.amplitude = Math.min(0.9, env);
  }, 55);
}

export function stopSpeaking() {
  if (currentAbort) currentAbort();
  currentAbort = null;
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.src = "";
    currentAudio = null;
  }
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  if (fakeAmpTimer) {
    window.clearInterval(fakeAmpTimer);
    fakeAmpTimer = null;
  }
  cancelAnimationFrame(ampRaf);
  orbSignal.amplitude = 0;
  if (orbSignal.state === "speaking") orbSignal.state = "idle";
}

function pickWindowsVoice(voiceId?: string): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  if (voiceId) {
    const match = voices.find((v) => v.voiceURI === voiceId || v.name === voiceId);
    if (match) return match;
  }
  const preferred = [
    /david/i, /mark/i, /ravi/i, /george/i, /guy/i, /ryan/i, /male/i, /en-gb/i, /en-us/i,
  ];
  for (const re of preferred) {
    const found = voices.find((v) => re.test(v.name) || re.test(v.voiceURI));
    if (found) return found;
  }
  return voices.find((v) => v.lang.startsWith("en")) || voices[0];
}

function speakWithWindows(text: string, speed = 1): Promise<void> {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) {
      resolve();
      return;
    }
    const utter = new SpeechSynthesisUtterance(text);
    utter.voice = pickWindowsVoice();
    utter.rate = Math.min(1.6, Math.max(0.6, speed));
    utter.pitch = 1.0;
    const active = { done: false };
    simulateSpeechEnvelope(() => !active.done);
    utter.onend = () => {
      active.done = true;
      resolve();
    };
    utter.onerror = () => {
      active.done = true;
      resolve();
    };
    currentAbort = () => {
      active.done = true;
      window.speechSynthesis.cancel();
      resolve();
    };
    window.speechSynthesis.speak(utter);
  });
}

export interface SpeakOptions {
  voiceId?: string;
  speed?: number;
  onFallback?: (info?: { reason?: string; message?: string; voice?: string }) => void;
}

/** Play base64 audio from the main process and drive the orb level. */
async function playAudio(audioBase64: string, mime: string): Promise<void> {
  const bytes = atob(audioBase64);
  const buffer = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i);
  const blob = new Blob([buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  currentAudio = audio;
  const ctx = context();
  const src = ctx.createMediaElementSource(audio);
  analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  src.connect(analyser);
  analyser.connect(ctx.destination);
  await new Promise<void>((resolve) => {
    const done = () => {
      URL.revokeObjectURL(url);
      resolve();
    };
    audio.onended = done;
    audio.onerror = done;
    currentAbort = () => {
      audio.pause();
      done();
    };
    audio.play().catch(done);
    tickAnalyser(() => !audio.paused && !audio.ended);
  });
}

// Victor uses male voices only. Every ElevenLabs choice falls back to a
// male offline voice on this PC.
function localVoiceFor(voiceId?: string): string {
  if (voiceId && voiceId.startsWith("win:")) return voiceId.slice(4);
  return "Microsoft David";
}

async function speakLocalVoice(text: string, voiceName: string, speed?: number): Promise<boolean> {
  try {
    const res = await bridge().speak({ text, voiceId: `win:${voiceName}`, speed });
    if (res.ok && res.audio) {
      await playAudio(res.audio, res.mime || "audio/wav");
      return true;
    }
  } catch {
    /* use the browser voice below */
  }
  return false;
}

/**
 * Speak text. A Windows voice choice is spoken fully offline. An ElevenLabs
 * voice is used when the key and credits work; otherwise Victor falls back to
 * an offline Windows voice that matches the choice and says why.
 */
export async function speak(text: string, opts: SpeakOptions = {}): Promise<void> {
  stopSpeaking();
  const clean = text.trim();
  if (!clean) return;
  orbSignal.state = "speaking";
  const done = () => {
    orbSignal.amplitude = 0;
    if (orbSignal.state === "speaking") orbSignal.state = "idle";
  };
  const wanted = opts.voiceId || "";

  // 1. A chosen Windows voice: local only. No key and no network needed.
  if (wanted.startsWith("win:")) {
    if (await speakLocalVoice(clean, wanted.slice(4), opts.speed)) {
      done();
      return;
    }
    await speakWithWindows(clean, opts.speed);
    done();
    return;
  }

  // 2. ElevenLabs when it can speak.
  let fallback: { reason?: string; message?: string; voice?: string } | null = null;
  try {
    const res = await bridge().speak({ text: clean, voiceId: wanted, speed: opts.speed });
    if (res.ok && res.audio) {
      await playAudio(res.audio, res.mime || "audio/mpeg");
      done();
      return;
    }
    if (res.reason === "quota") {
      fallback = { reason: "quota", message: "ElevenLabs credits are used up. Victor used an offline Windows voice." };
    } else if (res.reason === "no-key") {
      fallback = { reason: "no-key", message: "No ElevenLabs key is set. Victor used an offline Windows voice." };
    } else if (res.reason === "auth") {
      fallback = { reason: "auth", message: "The ElevenLabs key was refused. Victor used an offline Windows voice." };
    } else if (res.reason && res.reason !== "empty") {
      fallback = { reason: res.reason, message: `ElevenLabs: ${res.error || "voice failed"}. Victor used an offline Windows voice.` };
    }
  } catch {
    fallback = { reason: "network", message: "ElevenLabs did not answer. Victor used an offline Windows voice." };
  }

  // 3. Offline Windows voice that matches the selected voice.
  // Tell the user why before the audio starts.
  const localName = localVoiceFor(wanted);
  if (fallback) opts.onFallback?.({ ...fallback, voice: localName });
  if (await speakLocalVoice(clean, localName, opts.speed)) {
    done();
    return;
  }

  // 4. Last resort: the browser speech voice (Zira or David).
  if (!fallback) opts.onFallback?.({ reason: "fallback", voice: "Windows" });
  await speakWithWindows(clean, opts.speed);
  done();
}

type RecognitionHandlers = {
  onFinal: (text: string, confidence?: number) => void;
  onInterim?: (text: string) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
};

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
  onend: (() => void) | null;
}

export function recognitionAvailable(): boolean {
  const w = window as any;
  return !!(w.SpeechRecognition || w.webkitSpeechRecognition);
}

let recognition: SpeechRecognitionLike | null = null;

export function startListening(handlers: RecognitionHandlers, lang = "en-US") {
  const w = window as any;
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) {
    handlers.onError?.("Speech recognition is not available. Use the text box.");
    return false;
  }
  stopListening();
  const rec: SpeechRecognitionLike = new Ctor();
  recognition = rec;
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = lang;
  let finalText = "";
  let lastConfidence = 1;
  rec.onresult = (event: any) => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      if (result.isFinal) {
        const text = String(result[0].transcript || "").trim();
        if (text) {
          finalText = `${finalText} ${text}`.trim();
          const score = Number(result[0].confidence);
          // Chrome sends 0 for some results; keep the old trust level then.
          if (Number.isFinite(score) && score > 0) lastConfidence = Math.min(lastConfidence, score);
        }
      } else {
        interim += result[0].transcript;
      }
    }
    handlers.onInterim?.(interim);
    if (finalText) {
      const out = finalText;
      finalText = "";
      const score = lastConfidence;
      lastConfidence = 1;
      handlers.onFinal(out, score);
    }
  };
  rec.onerror = (event: any) => {
    if (event.error === "no-speech" || event.error === "aborted") return;
    handlers.onError?.(String(event.error || "Microphone error"));
  };
  rec.onend = () => {
    if (recognition === rec) recognition = null;
    handlers.onEnd?.();
  };
  try {
    rec.start();
    orbSignal.state = "listening";
    return true;
  } catch {
    handlers.onError?.("Could not start the microphone.");
    return false;
  }
}

export function stopListening() {
  if (recognition) {
    const rec = recognition;
    recognition = null;
    try {
      rec.stop();
    } catch {
      /* ignore */
    }
  }
  if (orbSignal.state === "listening") orbSignal.state = "idle";
}

export function listeningNow() {
  return !!recognition;
}

/* ————— Local microphone dictation (no cloud service, no credits) ————— */

/**
 * Microphone state machine. "ready" only means the text is in the input box.
 * Nothing is sent to Victor from here. The user presses Send or Enter.
 */
export type DictationState = "idle" | "recording" | "processing" | "ready" | "error";

export interface DictationHandlers {
  onFinal: (text: string) => void;
  onError?: (message: string) => void;
  onLevel?: (level: number) => void;
  onState?: (state: DictationState, detail?: string) => void;
}

interface Capture {
  id: number;
  stream: MediaStream;
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  proc: ScriptProcessorNode;
  sink: GainNode;
  chunks: Float32Array[];
  sampleRate: number;
  total: number;
  speechAt: number;
  lastVoiceAt: number;
  startedAt: number;
  handlers: DictationHandlers;
  language: string;
  stopping: boolean;
}

interface TranscribeJob {
  audio: string;
  sampleRate: number;
  language: string;
  handlers: DictationHandlers;
}

const TARGET_RATE = 16000;
const SPEECH_RMS = 0.022; // about -33 dB: quiet speech is still caught
const SILENCE_MS = 1200; // a pause this long ends the sentence
const MIN_VOICE_MS = 180; // shorter sounds are clicks, not speech
const NO_SPEECH_MS = 15000; // stop waiting when nobody speaks
const MAX_MS = 60000; // hard limit for one recording

let capture: Capture | null = null;
let captureId = 0;
let startSeq = 0;
let lastJob: TranscribeJob | null = null;
let lastJobTimer: number | null = null;
let jobSeq = 0;
let unloadHooked = false;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function dictationSupported(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof AudioContext !== "undefined";
}

export async function speechStatus(): Promise<{ ok: boolean; error?: string; engine?: string; model?: string; local?: boolean }> {
  try {
    return await bridge().speechStatus();
  } catch {
    return { ok: false, error: "Local speech recognition is not available in this window." };
  }
}

function micErrorMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone permission was refused. Allow the microphone in Windows, then try again.";
  }
  if (name === "NotFoundError") return "No microphone was found. Plug one in, then try again.";
  if (name === "NotReadableError" || name === "AbortError") return "The microphone is busy or was disconnected.";
  return err instanceof Error && err.message ? err.message : "The microphone did not start.";
}

function resample16k(chunks: Float32Array[], total: number, srcRate: number): Float32Array {
  const flat = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, total - at);
    if (take <= 0) break;
    flat.set(c.subarray(0, take), at);
    at += take;
  }
  if (Math.abs(srcRate - TARGET_RATE) < 1) return flat;
  const outLen = Math.max(1, Math.floor((total * TARGET_RATE) / srcRate));
  const out = new Float32Array(outLen);
  const ratio = srcRate / TARGET_RATE;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(total - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = flat[i0] * (1 - frac) + flat[i1] * frac;
  }
  return out;
}

function encodePcm16(samples: Float32Array): string {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(v * 32767), true);
  }
  return toBase64(new Uint8Array(buf));
}

function releaseCapture(cap: Capture) {
  try {
    cap.proc.onaudioprocess = null;
    cap.source.disconnect();
    cap.proc.disconnect();
    cap.sink.disconnect();
  } catch {
    /* already gone */
  }
  cap.stream.getTracks().forEach((t) => t.stop());
  try {
    void cap.ctx.close().catch(() => undefined);
  } catch {
    /* already closed */
  }
  cap.chunks = [];
  orbSignal.amplitude = 0;
  if (orbSignal.state === "listening") orbSignal.state = "idle";
}

function clearLastJob() {
  lastJob = null;
  if (lastJobTimer) window.clearTimeout(lastJobTimer);
  lastJobTimer = null;
}

async function runTranscription(job: TranscribeJob) {
  const token = ++jobSeq;
  const { handlers } = job;
  orbSignal.state = "thinking";
  handlers.onState?.("processing");
  try {
    const res = await bridge().transcribe({
      audio: job.audio,
      mime: "pcm16",
      sampleRate: job.sampleRate,
      language: job.language,
    });
    // A cancelled or replaced session must not write stale text.
    if (token !== jobSeq) return;
    const text = String(res.text || "").replace(/\s+/g, " ").trim();
    if (res.ok && text) {
      orbSignal.state = "idle";
      handlers.onState?.("ready");
      handlers.onFinal(text);
      return;
    }
    if (res.ok && !text) {
      orbSignal.state = "idle";
      handlers.onState?.("error", "empty");
      handlers.onError?.("I did not hear anything. Try again or type your message.");
      return;
    }
    orbSignal.state = "idle";
    handlers.onState?.("error");
    handlers.onError?.(res.error || "I could not transcribe that.");
  } catch (err) {
    if (token !== jobSeq) return;
    orbSignal.state = "idle";
    handlers.onState?.("error");
    handlers.onError?.("Local speech recognition failed: " + (err instanceof Error ? err.message : "unknown error"));
  }
}

function finishCapture(cap: Capture, mode: "stop" | "auto" | "empty" | "cancel") {
  if (cap.stopping) return;
  cap.stopping = true;
  if (capture && capture.id === cap.id) capture = null;
  // Keep the audio before the device cleanup, then release the microphone.
  const chunks = cap.chunks;
  const total = cap.total;
  const sampleRate = cap.sampleRate;
  const { handlers } = cap;
  const voiceMs = cap.speechAt ? cap.lastVoiceAt - cap.speechAt : 0;
  releaseCapture(cap);
  if (mode === "cancel") {
    chunks.length = 0;
    handlers.onState?.("idle");
    return;
  }
  if (mode === "empty" || voiceMs < MIN_VOICE_MS || total < 1600) {
    chunks.length = 0;
    handlers.onState?.("error", "empty");
    handlers.onError?.("I did not hear anything. Try again or type your message.");
    return;
  }
  const samples = resample16k(chunks, total, sampleRate);
  chunks.length = 0;
  const audio = encodePcm16(samples);
  clearLastJob();
  lastJob = { audio, sampleRate: TARGET_RATE, language: cap.language, handlers };
  lastJobTimer = window.setTimeout(clearLastJob, 120000);
  void runTranscription(lastJob);
}

function cancelCapture() {
  const cap = capture;
  if (!cap) return;
  finishCapture(cap, "cancel");
}

/**
 * Record one spoken sentence on this PC, stop on a pause or on Stop, and
 * return the text through onFinal. It never calls the chat or an agent.
 */
export async function startDictation(handlers: DictationHandlers, language = "eng"): Promise<boolean> {
  stopListening();
  stopSpeaking();
  // Only one recording at a time. A second press never stacks sessions.
  if (capture) cancelCapture();
  clearLastJob();
  const seq = ++startSeq;
  if (!unloadHooked && typeof window !== "undefined") {
    unloadHooked = true;
    window.addEventListener("beforeunload", () => {
      cancelCapture();
      clearLastJob();
    });
  }
  if (!dictationSupported()) {
    handlers.onState?.("error");
    handlers.onError?.("Microphone recording is not available.");
    return false;
  }
  const status = await speechStatus();
  if (seq !== startSeq) return false;
  if (!status.ok) {
    handlers.onState?.("error");
    handlers.onError?.(status.error || "Local speech recognition is not ready.");
    return false;
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    handlers.onState?.("error");
    handlers.onError?.(micErrorMessage(err));
    return false;
  }
  if (seq !== startSeq) {
    stream.getTracks().forEach((t) => t.stop());
    return false;
  }
  // The user may have cancelled while the permission prompt was open.
  try {
    const ctx = new AudioContext();
    if (ctx.state === "suspended") await ctx.resume();
    const source = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const sink = ctx.createGain();
    sink.gain.value = 0; // keeps the graph running without playing the mic back
    source.connect(proc);
    proc.connect(sink);
    sink.connect(ctx.destination);
    const cap: Capture = {
      id: ++captureId,
      stream,
      ctx,
      source,
      proc,
      sink,
      chunks: [],
      sampleRate: ctx.sampleRate,
      total: 0,
      speechAt: 0,
      lastVoiceAt: 0,
      startedAt: performance.now(),
      handlers,
      language,
      stopping: false,
    };
    capture = cap;
    orbSignal.state = "listening";
    handlers.onState?.("recording");

    proc.onaudioprocess = (event) => {
      if (cap.stopping) return;
      const input = event.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      cap.chunks.push(copy);
      cap.total += copy.length;
      let sum = 0;
      for (let i = 0; i < copy.length; i++) sum += copy[i] * copy[i];
      const rms = Math.sqrt(sum / copy.length);
      handlers.onLevel?.(rms);
      orbSignal.amplitude = Math.min(0.85, rms * 4.5);
      const now = performance.now();
      if (rms > SPEECH_RMS) {
        if (!cap.speechAt) cap.speechAt = now;
        cap.lastVoiceAt = now;
      }
      const elapsed = now - cap.startedAt;
      const voiceMs = cap.speechAt ? cap.lastVoiceAt - cap.speechAt : 0;
      if (cap.speechAt && voiceMs >= MIN_VOICE_MS && now - cap.lastVoiceAt > SILENCE_MS) {
        finishCapture(cap, "auto");
      } else if (!cap.speechAt && elapsed > NO_SPEECH_MS) {
        finishCapture(cap, "empty");
      } else if (elapsed > MAX_MS) {
        finishCapture(cap, "auto");
      }
    };
    return true;
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    if (capture) cancelCapture();
    orbSignal.state = "idle";
    handlers.onState?.("error");
    handlers.onError?.(micErrorMessage(err));
    return false;
  }
}

/** Stop recording and transcribe what was captured. */
export function stopDictation() {
  if (!capture) return;
  finishCapture(capture, "stop");
}

/** Stop recording and throw the audio away. Nothing is transcribed. */
export function cancelDictation() {
  startSeq++;
  jobSeq++;
  cancelCapture();
  clearLastJob();
  if (orbSignal.state === "listening" || orbSignal.state === "thinking") orbSignal.state = "idle";
}

/** Try the last recording again after a temporary engine error. */
export function retryDictation(handlers?: Partial<DictationHandlers>): boolean {
  if (!lastJob) {
    handlers?.onError?.("There is no recording to retry. Press the microphone and speak again.");
    return false;
  }
  const job: TranscribeJob = {
    ...lastJob,
    handlers: {
      onFinal: handlers?.onFinal || lastJob.handlers.onFinal,
      onError: handlers?.onError || lastJob.handlers.onError,
      onLevel: handlers?.onLevel || lastJob.handlers.onLevel,
      onState: handlers?.onState || lastJob.handlers.onState,
    },
  };
  lastJob = job;
  void runTranscription(job);
  return true;
}

export function dictatingNow() {
  return !!capture;
}

export function dictationStateNow(): DictationState {
  if (capture) return "recording";
  return "idle";
}

export function languageCode(language?: string) {
  const map: Record<string, string> = { english: "eng", hindi: "hin", telugu: "tel", spanish: "spa" };
  return map[(language || "english").toLowerCase()] || "eng";
}
