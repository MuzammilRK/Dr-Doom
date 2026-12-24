import { bridge } from "./bridge";
import { createAdaptiveVad } from "./audio/vadCore.mjs";
import { recordSpeakerCheck, recordTranscript } from "./audio/telemetry";
import { acquireMic, subscribeMicStatus, type MicLease } from "./audio/micManager";

import { micErrorMessage } from "./audio/capture";
export { createMicCapture, micCaptureActive, listMicrophones } from "./audio/capture";
export { micErrorMessage };
export type { MicSettings } from "./audio/capture";

export type VoiceState = "idle" | "activated" | "listening" | "thinking" | "speaking" | "paused" | "offline";

/** Shared signal that the 3D orb reads every frame. No React re-render needed. */
export const orbSignal: { amplitude: number; state: VoiceState } = { amplitude: 0, state: "idle" };

/* ————— Shared TTS status and voice notices ————— */

export type TtsProvider = "none" | "elevenlabs" | "windows" | "windows-selected" | "silent";

export interface TtsStatus {
  provider: TtsProvider;
  speaking: boolean;
  connected: boolean;
  reason: string;
  message: string;
  voiceId: string;
  fallbackEnabled: boolean;
}

export interface VoiceNotice {
  id: string;
  text: string;
  tone: "ok" | "warn" | "error" | "info";
  sticky?: boolean;
  resolve?: boolean;
}

let ttsStatus: TtsStatus = {
  provider: "none",
  speaking: false,
  connected: false,
  reason: "",
  message: "",
  voiceId: "",
  fallbackEnabled: false,
};

const ttsListeners = new Set<(status: TtsStatus) => void>();
const voiceNoticeListeners = new Set<(notice: VoiceNotice) => void>();

export function ttsStatusNow(): TtsStatus {
  return ttsStatus;
}

export function subscribeTts(cb: (status: TtsStatus) => void): () => void {
  ttsListeners.add(cb);
  cb(ttsStatus);
  return () => {
    ttsListeners.delete(cb);
  };
}

export function subscribeVoiceNotices(cb: (notice: VoiceNotice) => void): () => void {
  voiceNoticeListeners.add(cb);
  return () => {
    voiceNoticeListeners.delete(cb);
  };
}

function setTtsStatus(patch: Partial<TtsStatus>) {
  ttsStatus = { ...ttsStatus, ...patch };
  ttsListeners.forEach((cb) => {
    try {
      cb(ttsStatus);
    } catch {
      /* ignore */
    }
  });
}

/** Used by Settings and startup after a real ElevenLabs status check. */
export function setTtsConnection(info: { connected: boolean; reason?: string; message?: string; provider?: TtsProvider; voiceId?: string }) {
  const provider: TtsProvider = info.provider || (info.connected ? "elevenlabs" : "silent");
  setTtsStatus({
    connected: !!info.connected,
    provider,
    reason: info.reason || (info.connected ? "connected" : ""),
    message: info.message || "",
    ...(info.voiceId ? { voiceId: info.voiceId } : {}),
  });
  if (info.connected) emitVoiceNotice({ id: "voice-elevenlabs", text: "", tone: "ok", resolve: true, sticky: false });
}

function emitVoiceNotice(notice: VoiceNotice) {
  voiceNoticeListeners.forEach((cb) => {
    try {
      cb(notice);
    } catch {
      /* ignore */
    }
  });
}

export const ELEVEN_NOTICE_ID = "voice-elevenlabs";
export const FALLBACK_NOTICE_ID = "voice-fallback";

const REASON_TEXT: Record<string, string> = {
  "no-key": "no API key is set",
  "invalid-key": "the API key is invalid",
  "insufficient-credits": "credits are used up",
  forbidden: "the account or voice is not allowed",
  "invalid-voice": "the voice ID is invalid",
  "invalid-model": "the model is not available",
  "rate-limited": "the rate limit was reached",
  "service-error": "the service is unavailable",
  network: "there is no connection",
  "empty-audio": "no audio arrived",
  "windows-selected": "a Windows voice is selected",
};

function reasonLabel(reason: string) {
  return REASON_TEXT[reason] || reason || "voice failed";
}

/* ————— Audio playback ————— */

let audioCtx: AudioContext | null = null;
let currentAudio: HTMLAudioElement | null = null;
let analyser: AnalyserNode | null = null;
let ampRaf = 0;
let fakeAmpTimer: number | null = null;
let currentAbort: (() => void) | null = null;
let currentStreamId = "";

function context(): AudioContext {
  if (!audioCtx) audioCtx = new AudioContext();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => undefined);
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
  if (currentStreamId) {
    const id = currentStreamId;
    currentStreamId = "";
    const pending = pendingStreams.get(id);
    pendingStreams.delete(id);
    // Resolve the waiting stream promise at once so the voice loop never hangs
    // after an interruption or a stop command.
    if (pending?.onEnd) pending.onEnd({ ok: false, reason: "cancelled", error: "Speech was cancelled." });
    try {
      const cancelPromise = bridge().speakCancel?.(id);
      if (cancelPromise) void cancelPromise.catch(() => undefined);
    } catch {
      /* ignore */
    }
  }
  if (currentAudio) {
    try {
      currentAudio.pause();
      currentAudio.src = "";
    } catch {
      /* ignore */
    }
    currentAudio = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  if (fakeAmpTimer) {
    window.clearInterval(fakeAmpTimer);
    fakeAmpTimer = null;
  }
  cancelAnimationFrame(ampRaf);
  orbSignal.amplitude = 0;
  if (orbSignal.state === "speaking") orbSignal.state = "idle";
  if (ttsStatus.speaking) setTtsStatus({ speaking: false });
}

function pickWindowsVoice(voiceId?: string): SpeechSynthesisVoice | null {
  if (!("speechSynthesis" in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  if (voiceId) {
    const match = voices.find((v) => v.voiceURI === voiceId || v.name === voiceId);
    if (match) return match;
  }
  const preferred = [/david/i, /mark/i, /ravi/i, /george/i, /guy/i, /ryan/i, /male/i, /en-gb/i, /en-us/i];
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
    utter.voice = pickWindowsVoice("Microsoft David");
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

/** Play complete base64 audio from the main process and drive the orb level. */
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
      try {
        audio.pause();
      } catch {
        /* already stopped */
      }
      done();
    };
    audio.play().catch(done);
    tickAnalyser(() => !audio.paused && !audio.ended);
  });
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64 || "");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* ————— Streaming speech playback (ElevenLabs /stream) ————— */

interface PendingStream {
  onChunk?: (bytes: Uint8Array) => void;
  onEnd?: (end: { ok: boolean; reason?: string; error?: string }) => void;
}

const pendingStreams = new Map<string, PendingStream>();
let streamEventsBound = false;

function bindStreamEvents() {
  if (streamEventsBound) return;
  streamEventsBound = true;
  try {
    bridge().onEvent((event) => {
      if (event.type === "voice:stream-chunk") {
        const p = pendingStreams.get(event.streamId);
        if (p?.onChunk) p.onChunk(base64ToBytes(event.audio));
      } else if (event.type === "voice:stream-end") {
        const p = pendingStreams.get(event.streamId);
        pendingStreams.delete(event.streamId);
        if (p?.onEnd) p.onEnd({ ok: !!event.ok, reason: event.reason, error: event.error });
      }
    });
  } catch {
    streamEventsBound = false;
  }
}

interface StreamPlayer {
  push: (bytes: Uint8Array) => void;
  endInput: (ok: boolean) => void;
  cancel: () => void;
  done: Promise<void>;
}

/**
 * Audio player that starts as the first bytes arrive. It uses MediaSource so
 * the browser can play the mp3 stream while more bytes are still coming. If
 * MediaSource or an append fails, it keeps the bytes and plays one blob at
 * the end instead, so speech is never lost.
 */
function createStreamPlayer(mime: string): StreamPlayer {
  const ctx = context();
  const audio = new Audio();
  const src = ctx.createMediaElementSource(audio);
  analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  src.connect(analyser);
  analyser.connect(ctx.destination);
  currentAudio = audio;

  const canUseMse = typeof MediaSource !== "undefined" && MediaSource.isTypeSupported(mime);
  const blobParts: BlobPart[] = [];
  const queue: Uint8Array[] = [];
  let media: MediaSource | null = null;
  let source: SourceBuffer | null = null;
  let objectUrl = "";
  let mseBroken = !canUseMse;
  let inputDone = false;
  let inputOk = true;
  let started = false;
  let finished = false;
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const revoke = () => {
    if (!objectUrl) return;
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      /* already gone */
    }
    objectUrl = "";
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    revoke();
    try {
      audio.pause();
      audio.src = "";
    } catch {
      /* ignore */
    }
    if (currentAudio === audio) currentAudio = null;
    resolveDone();
  };

  const playBlob = () => {
    if (finished) return;
    try {
      revoke();
      objectUrl = URL.createObjectURL(new Blob(blobParts, { type: mime }));
      audio.src = objectUrl;
      audio.onended = finish;
      audio.onerror = finish;
      tickAnalyser(() => !audio.paused && !audio.ended);
      audio.play().catch(finish);
      currentAbort = finish;
    } catch {
      finish();
    }
  };

  const pump = () => {
    if (mseBroken || !source || source.updating) return;
    if (!queue.length) {
      if (inputDone && media && media.readyState === "open") {
        try {
          media.endOfStream();
        } catch {
          /* stream already closed */
        }
      }
      return;
    }
    const chunk = queue.shift()!;
    try {
      source.appendBuffer(chunk as unknown as BufferSource);
    } catch {
      mseBroken = true;
      queue.length = 0;
      if (inputDone) playBlob();
    }
  };

  if (canUseMse) {
    try {
      media = new MediaSource();
      objectUrl = URL.createObjectURL(media);
      audio.src = objectUrl;
      audio.onended = finish;
      audio.onerror = () => {
        if (!finished && inputDone) {
          mseBroken = true;
          playBlob();
        }
      };
      media.addEventListener(
        "sourceopen",
        () => {
          if (finished || !media) return;
          try {
            source = media.addSourceBuffer(mime);
            source.addEventListener("updateend", pump);
            source.addEventListener("error", () => {
              mseBroken = true;
              if (inputDone) playBlob();
            });
            if (!started) {
              started = true;
              tickAnalyser(() => !audio.paused && !audio.ended);
              audio.play().catch(() => undefined);
            }
            pump();
            if (inputDone && !queue.length && !blobParts.length) finish();
          } catch {
            mseBroken = true;
            if (inputDone) playBlob();
          }
        },
        { once: true },
      );
      currentAbort = () => {
        if (media && media.readyState === "open") {
          try {
            media.endOfStream();
          } catch {
            /* ignore */
          }
        }
        finish();
      };
    } catch {
      mseBroken = true;
    }
  }

  currentAbort = currentAbort || finish;

  return {
    push(bytes: Uint8Array) {
      if (finished) return;
      blobParts.push(new Uint8Array(bytes) as unknown as BlobPart);
      if (!mseBroken) {
        queue.push(bytes);
        if (source && !started) {
          started = true;
          tickAnalyser(() => !audio.paused && !audio.ended);
          audio.play().catch(() => undefined);
        }
        pump();
      }
    },
    endInput(ok: boolean) {
      inputDone = true;
      inputOk = ok;
      if (!ok) {
        finish();
        return;
      }
      if (mseBroken) {
        playBlob();
        return;
      }
      if (!started) {
        started = true;
        tickAnalyser(() => !audio.paused && !audio.ended);
        audio.play().catch(() => undefined);
      }
      pump();
      if (media && media.readyState === "open" && source && !source.updating && !queue.length) {
        try {
          media.endOfStream();
        } catch {
          /* ignore */
        }
      }
      // A stream that never delivers enough data must not hang the loop.
      window.setTimeout(() => {
        if (!finished && audio.paused && !audio.ended) finish();
      }, 45000);
    },
    cancel() {
      finish();
    },
    done,
  };
}

async function playElevenStream(text: string, opts: SpeakOptions): Promise<{ ok: boolean; reason?: string; error?: string }> {
  bindStreamEvents();
  const streamId = `sp-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  currentStreamId = streamId;
  const player = createStreamPlayer("audio/mpeg");
  let resolveEnd!: (end: { ok: boolean; reason?: string; error?: string }) => void;
  const endPromise = new Promise<{ ok: boolean; reason?: string; error?: string }>((resolve) => {
    resolveEnd = resolve;
  });
  pendingStreams.set(streamId, {
    onChunk: (bytes) => player.push(bytes),
    onEnd: (end) => {
      if (end.ok) player.endInput(true);
      else player.cancel();
      resolveEnd(end);
    },
  });

  let start:
    | { ok: boolean; streamId?: string; reason?: string; error?: string; message?: string; provider?: string; voice?: string; model?: string }
    | null = null;
  try {
    const streamSpeech = bridge().speakStream;
    if (!streamSpeech) throw new Error("Streaming speech is not available in this window.");
    start = await streamSpeech({
      streamId,
      text,
      voiceId: opts.voiceId,
      speed: opts.speed,
      model: opts.model,
      stability: opts.stability,
      similarity: opts.similarity,
      style: opts.style,
    });
  } catch (err) {
    pendingStreams.delete(streamId);
    player.cancel();
    if (currentStreamId === streamId) currentStreamId = "";
    return { ok: false, reason: "network", error: err instanceof Error ? err.message : "ElevenLabs did not answer." };
  }
  if (!start || !start.ok) {
    pendingStreams.delete(streamId);
    player.cancel();
    if (currentStreamId === streamId) currentStreamId = "";
    return {
      ok: false,
      reason: start?.reason || "api",
      error: start?.error || start?.message || "ElevenLabs could not make the audio.",
    };
  }
  const end = await endPromise;
  if (currentStreamId === streamId) currentStreamId = "";
  if (!end.ok) {
    player.cancel();
    return { ok: false, reason: end.reason || "api", error: end.error || "The ElevenLabs audio stream failed." };
  }
  await player.done;
  return { ok: true };
}

/* ————— Central speak ————— */

export interface SpeakOptions {
  voiceId?: string;
  speed?: number;
  model?: string;
  stability?: number;
  similarity?: number;
  style?: number;
  fallbackEnabled?: boolean;
  onFallback?: (info?: { reason?: string; message?: string; voice?: string }) => void;
}

export interface SpeakResult {
  ok: boolean;
  provider?: TtsProvider | "windows-browser";
  reason?: string;
  error?: string;
}

let speakDefaults: SpeakOptions = {};

/** AppContext writes the current saved voice preferences here. */
export function setSpeakDefaults(patch: SpeakOptions) {
  speakDefaults = { ...speakDefaults, ...patch };
}

async function speakLocalVoice(text: string, voiceName: string, speed?: number): Promise<boolean> {
  try {
    const res = await bridge().speak({ text, voiceId: `win:${voiceName}`, speed });
    if (res.ok && res.audio) {
      await playAudio(res.audio, res.mime || "audio/wav");
      return true;
    }
  } catch {
    /* fall back to the browser voice below */
  }
  return false;
}

/**
 * Speak text through the central TTS service.
 * - A selected Windows voice (`win:…`) is spoken offline.
 * - An ElevenLabs voice streams from the official /stream endpoint.
 * - On failure Victor shows one clear error and stays silent, unless the user
 *   explicitly turned on the Windows fallback.
 */
export async function speak(text: string, opts: SpeakOptions = {}): Promise<SpeakResult> {
  stopSpeaking();
  const clean = text.trim();
  if (!clean) return { ok: false, reason: "empty" };
  const merged: SpeakOptions = { ...speakDefaults, ...opts };
  const wanted = merged.voiceId || speakDefaults.voiceId || "";
  const fallbackEnabled = merged.fallbackEnabled === true;
  orbSignal.state = "speaking";
  setTtsStatus({ speaking: true, fallbackEnabled, voiceId: wanted, provider: ttsStatus.provider });

  const done = () => {
    orbSignal.amplitude = 0;
    if (orbSignal.state === "speaking") orbSignal.state = "idle";
    setTtsStatus({ speaking: false });
  };

  // 1. A chosen Windows voice: local only.
  if (wanted.startsWith("win:")) {
    setTtsStatus({ provider: "windows-selected", connected: false, reason: "windows-selected", message: "Windows offline voice is selected." });
    if (await speakLocalVoice(clean, wanted.slice(4), merged.speed)) {
      done();
      return { ok: true, provider: "windows-selected" };
    }
    await speakWithWindows(clean, merged.speed);
    done();
    return { ok: true, provider: "windows-browser" };
  }

  // 2. ElevenLabs streaming.
  const res = await playElevenStream(clean, merged);
  if (res.ok) {
    setTtsStatus({
      provider: "elevenlabs",
      connected: true,
      reason: "connected",
      message: "",
      voiceId: wanted,
      fallbackEnabled,
    });
    emitVoiceNotice({ id: ELEVEN_NOTICE_ID, text: "", tone: "ok", resolve: true, sticky: false });
    emitVoiceNotice({ id: FALLBACK_NOTICE_ID, text: "", tone: "ok", resolve: true, sticky: false });
    done();
    return { ok: true, provider: "elevenlabs" };
  }
  if (res.reason === "cancelled") {
    done();
    return { ok: false, reason: "cancelled" };
  }

  const reason = res.reason || "api";
  const message = res.error || `ElevenLabs could not speak: ${reasonLabel(reason)}.`;

  if (fallbackEnabled) {
    const localName = "Microsoft David";
    setTtsStatus({
      provider: "windows",
      connected: false,
      reason,
      message: `ElevenLabs unavailable (${reasonLabel(reason)}). Windows fallback is speaking.`,
      fallbackEnabled: true,
    });
    emitVoiceNotice({ id: ELEVEN_NOTICE_ID, text: "", tone: "ok", resolve: true, sticky: false });
    emitVoiceNotice({
      id: FALLBACK_NOTICE_ID,
      text: `ElevenLabs unavailable: ${reasonLabel(reason)}. Windows fallback is speaking.`,
      tone: "warn",
      sticky: false,
    });
    merged.onFallback?.({ reason, message: `ElevenLabs unavailable: ${reasonLabel(reason)}. Windows fallback is speaking.`, voice: localName });
    if (await speakLocalVoice(clean, localName, merged.speed)) {
      done();
      return { ok: true, provider: "windows", reason };
    }
    await speakWithWindows(clean, merged.speed);
    done();
    return { ok: true, provider: "windows-browser", reason };
  }

  // No fallback: show one clear sticky error and stay silent.
  setTtsStatus({
    provider: "silent",
    connected: false,
    reason,
    message,
    voiceId: wanted,
    fallbackEnabled: false,
  });
  emitVoiceNotice({ id: ELEVEN_NOTICE_ID, text: message, tone: "error", sticky: true });
  orbSignal.amplitude = 0;
  if (orbSignal.state === "speaking") orbSignal.state = "idle";
  setTtsStatus({ speaking: false });
  return { ok: false, provider: "silent", reason, error: message };
}

/* ————— Conversation ownership (one active controller) ————— */

let conversationOwner = "";

export function claimVoiceConversation(owner: string) {
  conversationOwner = owner;
}

export function releaseVoiceConversation(owner: string) {
  if (conversationOwner === owner) conversationOwner = "";
}

export function voiceConversationOwner(): string {
  return conversationOwner;
}

/* ————— Browser speech recognition (keyboard-free fallback) ————— */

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

/* ————— Local microphone dictation (shared clip, no cloud service) ————— */

export type DictationState = "idle" | "recording" | "processing" | "ready" | "error";

export interface DictationHandlers {
  onFinal: (text: string) => void;
  onError?: (message: string) => void;
  onLevel?: (level: number) => void;
  onState?: (state: DictationState, detail?: string) => void;
}

export interface VoiceInputConfig {
  deviceId?: string;
  noiseSuppression?: boolean;
  verifySpeaker?: boolean;
  speakerSensitivity?: number;
}

let voiceInputConfig: VoiceInputConfig = {
  noiseSuppression: true,
  verifySpeaker: true,
  speakerSensitivity: 0.5,
};

/** Saved preferences set this once. Every microphone button uses it. */
export function setVoiceInputConfig(patch: VoiceInputConfig): void {
  voiceInputConfig = { ...voiceInputConfig, ...patch };
}

export function voiceInputConfigNow(): VoiceInputConfig {
  return voiceInputConfig;
}

interface Capture {
  id: number;
  lease: MicLease;
  unsubscribe?: () => void;
  vad: ReturnType<typeof createAdaptiveVad>;
  chunks: Float32Array[];
  total: number;
  voiceMs: number;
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
  denoise: boolean;
  verifySpeaker: boolean;
  speakerSensitivity: number;
}

const TARGET_RATE = 16000;
/** A pause this long ends one sentence; long enough to keep the final word. */
const SILENCE_MS = 1100;
const MIN_VOICE_MS = 150; // shorter sounds are not a sentence
const NO_SPEECH_MS = 10000; // stop waiting when nobody speaks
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

function encodePcm16(samples: Float32Array): string {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(v * 32767), true);
  }
  return toBase64(new Uint8Array(buf));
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
      denoise: job.denoise,
      verifySpeaker: job.verifySpeaker,
      speakerSensitivity: job.speakerSensitivity,
    });
    if (token !== jobSeq) return;
    const text = String(res.text || "").replace(/\s+/g, " ").trim();
    const speaker = res.speaker;
    recordSpeakerCheck(speaker);
    if (res.ok && speaker && speaker.enrolled && speaker.decision !== "match" && speaker.decision !== "skipped") {
      orbSignal.state = "idle";
      handlers.onState?.("error", "speaker");
      if (speaker.decision === "none") {
        handlers.onError?.(
          "That voice did not match your saved voice profile. I did not use that speech. Say it again yourself, or turn off voice focus in Voice Center.",
        );
      } else {
        handlers.onError?.(speaker.message || "I am not sure that is your voice. Please say it again, closer to the microphone.");
      }
      return;
    }
    if (res.ok && text) {
      orbSignal.state = "idle";
      handlers.onState?.("ready");
      recordTranscript(text);
      handlers.onFinal(text);
      return;
    }
    if (res.ok && !text) {
      orbSignal.state = "idle";
      handlers.onState?.("error", "empty");
      handlers.onError?.(
        res.reason === "no-speech"
          ? "I did not hear real speech in that recording. Try again, closer to the microphone."
          : "I did not hear anything. Try again or type your message.",
      );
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
  const chunks = cap.chunks;
  const total = cap.total;
  const { handlers } = cap;
  try {
    cap.unsubscribe?.();
  } catch {
    /* ignore */
  }
  try {
    cap.lease.release();
  } catch {
    /* already released */
  }
  orbSignal.amplitude = 0;
  if (orbSignal.state === "listening") orbSignal.state = "idle";
  if (mode === "cancel") {
    chunks.length = 0;
    handlers.onState?.("idle");
    return;
  }
  if (mode === "empty" || cap.voiceMs < MIN_VOICE_MS || total < 1600) {
    chunks.length = 0;
    handlers.onState?.("error", "empty");
    handlers.onError?.("I did not hear anything. Try again or type your message.");
    return;
  }
  const samples = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, total - at);
    if (take <= 0) break;
    samples.set(c.subarray(0, take), at);
    at += take;
  }
  chunks.length = 0;
  const audio = encodePcm16(samples);
  const cfg = voiceInputConfig;
  clearLastJob();
  lastJob = {
    audio,
    sampleRate: TARGET_RATE,
    language: cap.language,
    handlers,
    denoise: cfg.noiseSuppression !== false,
    verifySpeaker: cfg.verifySpeaker !== false,
    speakerSensitivity: cfg.speakerSensitivity ?? 0.5,
  };
  lastJobTimer = window.setTimeout(clearLastJob, 120000);
  void runTranscription(lastJob);
}

function cancelCapture() {
  const cap = capture;
  if (!cap) return;
  finishCapture(cap, "cancel");
}

/**
 * Record one spoken sentence from the shared microphone stream, stop on a
 * pause or on Stop, and return the text through onFinal. It never calls the
 * chat or an agent.
 */
export async function startDictation(handlers: DictationHandlers, language = "eng"): Promise<boolean> {
  stopListening();
  stopSpeaking();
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
  let lease: MicLease;
  try {
    lease = await acquireMic(
      (frame) => {
        const cap = capture;
        if (!cap || cap.stopping) return;
        const metrics = cap.vad.analyze(frame.samples, frame.sampleRate);
        cap.chunks.push(frame.samples);
        cap.total += frame.samples.length;
        handlers.onLevel?.(frame.rms);
        orbSignal.amplitude = Math.min(0.85, frame.rms * 4.5);
        const now = performance.now();
        if (metrics.speechNow) {
          cap.voiceMs += metrics.frameMs;
          cap.lastVoiceAt = now;
        }
        const elapsed = now - cap.startedAt;
        if (cap.voiceMs >= MIN_VOICE_MS && cap.lastVoiceAt && now - cap.lastVoiceAt > SILENCE_MS) {
          finishCapture(cap, "auto");
        } else if (!cap.voiceMs && elapsed > NO_SPEECH_MS) {
          finishCapture(cap, "empty");
        } else if (elapsed > MAX_MS) {
          finishCapture(cap, "auto");
        }
      },
      { frameMs: 40 },
    );
  } catch (err) {
    if (seq !== startSeq) return false;
    handlers.onState?.("error");
    handlers.onError?.(micErrorMessage(err));
    return false;
  }
  // The user may have cancelled while the microphone was opening.
  if (seq !== startSeq) {
    lease.release();
    return false;
  }
  const cap: Capture = {
    id: ++captureId,
    lease,
    vad: createAdaptiveVad(),
    chunks: [],
    total: 0,
    voiceMs: 0,
    lastVoiceAt: 0,
    startedAt: performance.now(),
    handlers,
    language,
    stopping: false,
  };
  capture = cap;
  // A device loss stops the recording once; the manager shows one notice.
  cap.unsubscribe = subscribeMicStatus((snap) => {
    if (!capture || capture.id !== cap.id || cap.stopping) return;
    if (["disconnected", "unavailable", "denied", "busy", "unsupported"].includes(snap.status)) {
      finishCapture(cap, "cancel");
      handlers.onState?.("error");
      handlers.onError?.(snap.error || "The microphone stopped.");
    }
  });
  orbSignal.state = "listening";
  handlers.onState?.("recording");
  return true;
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
  const map: Record<string, string> = {
    english: "eng",
    hindi: "hin",
    telugu: "tel",
    tamil: "tam",
    marathi: "mar",
    bengali: "ben",
    gujarati: "guj",
    kannada: "kan",
    malayalam: "mal",
    punjabi: "pan",
    urdu: "urd",
    spanish: "spa",
    french: "fra",
    german: "deu",
  };
  const key = (language || "english").trim().toLowerCase();
  if (map[key]) return map[key];
  if (/^[a-z]{2,3}$/.test(key)) return key;
  return "eng";
}
