import { bridge } from "./bridge";
import { createVoiceLoopCore, type LoopState } from "./voiceLoopCore.mjs";
import {
  cancelDictation,
  dictationSupported,
  languageCode,
  speak,
  speechStatus,
  startDictation,
  stopSpeaking,
} from "./voice";
import { createWakeWordService } from "./wakeWord";
import {
  acquireMic,
  micErrorMessage,
  subscribeMicStatus,
  type MicLease,
  type MicManagerSnapshot,
} from "./audio/micManager";
import { createAdaptiveVad, type VadMetrics } from "./audio/vadCore.mjs";
import { recordSpeakerCheck } from "./audio/telemetry";

/**
 * Continuous voice loop for Victor.
 *
 * - Standby: the main-process wake service listens in a hidden worker and
 *   sends one "voice:wake" event on a hit. The renderer does not hold the
 *   microphone in standby. If that service is not present, the window falls
 *   back to streaming PCM to the main-process keyword spotter.
 * - Wake: one short acknowledgement ("Hi boss, I'm listening."), then listen
 *   for the instruction on the same microphone stream.
 * - Turn: local transcription, answer from the brain, speak through the
 *   central TTS engine, then listen again automatically. A silent window
 *   returns to standby without an error.
 * - Barge-in: a clear, sustained voice stops Victor's audio at once.
 *
 * All speech recognition runs on this PC. The microphone state and all
 * microphone errors belong to the central microphone manager.
 */
export interface VoiceLoopHandlers {
  onState: (state: LoopState, detail?: string) => void;
  onWake?: () => void;
  onAsk: (text: string) => Promise<{ reply: string; end?: boolean; silent?: boolean }>;
  onError?: (message: string) => void;
  /** A voice was rejected by the enrolled voice profile. */
  onRejected?: (message: string) => void;
  onFallback?: (message: string) => void;
  getVoice?: () => {
    voiceId?: string;
    speed?: number;
    model?: string;
    stability?: number;
    similarity?: number;
    style?: number;
    fallbackEnabled?: boolean;
  };
}

export interface VoiceLoopOptions {
  language?: string;
  ackPhrases?: string[];
  /** Speech must last this long before it interrupts Victor. */
  bargeHoldMs?: number;
  /** Chosen microphone device id. Empty means the Windows default. */
  deviceId?: string;
  /** Clean capture with echo cancellation and noise suppression. */
  noiseSuppression?: boolean;
  /** Check the enrolled voice before a wake word or command is accepted. */
  verifySpeaker?: boolean;
  speakerSensitivity?: number;
  /** Wake-word sensitivity: 0.2 strict … 0.95 loose. */
  wakeSensitivity?: number;
}

const TARGET_RATE = 16000;
/** 40 ms at 16 kHz: the keyword spotter accepts short frames, so wake is fast. */
const CHUNK_SAMPLES = 640;
const ROLLING_SAMPLES = TARGET_RATE * 4; // last 4 s for a voice check
/** One short, clear acknowledgement. The same line as the response policy. */
const ACK_PHRASES = ["Hi boss, I'm listening."];
const ASK_TIMEOUT_MS = 30000;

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
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export interface VictorVoiceLoop {
  start(): Promise<void>;
  stop(): void;
  mute(): void;
  unmute(): Promise<void>;
  toggleMute(): { muted: boolean };
  readonly state: LoopState;
  readonly muted: boolean;
}

export function createVoiceLoop(handlers: VoiceLoopHandlers, options: VoiceLoopOptions = {}): VictorVoiceLoop {
  const core = createVoiceLoopCore();
  const acks = options.ackPhrases?.length ? options.ackPhrases : ACK_PHRASES;
  const bargeHoldMs = options.bargeHoldMs ?? 320;
  const language = options.language || "eng";
  const verifySpeaker = options.verifySpeaker !== false;
  const speakerSensitivity = options.speakerSensitivity ?? 0.5;
  const wakeSensitivity = options.wakeSensitivity ?? 0.6;

  let active = false;
  let muted = false;
  let ackIndex = 0;
  let turnId = 0;
  let startToken = 0;
  let feedEnabled = true;
  let wakeMode: "kws" | "main" | "whisper" | "" = "";
  let fallbackService: ReturnType<typeof createWakeWordService> | null = null;
  let wakeOff: (() => void) | null = null;
  let micUnsub: (() => void) | null = null;
  let wakePending = false;
  let lastMicStatus = "";
  let lastMetrics: VadMetrics | null = null;

  // One shared microphone lease for wake audio and barge-in.
  let micLease: MicLease | null = null;
  let micVad = createAdaptiveVad();
  let sendBlocks: Float32Array[] = [];
  let sendCount = 0;
  let rolling: Float32Array[] = [];
  let rollingCount = 0;
  let bargeSince = 0;

  function notify(detail?: string) {
    handlers.onState(core.state, detail);
  }

  async function say(text: string) {
    const voice = handlers.getVoice?.() || {};
    await speak(text, {
      voiceId: voice.voiceId,
      speed: voice.speed,
      model: voice.model,
      stability: voice.stability,
      similarity: voice.similarity,
      style: voice.style,
      fallbackEnabled: voice.fallbackEnabled === true,
    });
  }

  function resetAudioState() {
    micVad = createAdaptiveVad();
    lastMetrics = null;
    sendBlocks = [];
    sendCount = 0;
    rolling = [];
    rollingCount = 0;
    bargeSince = 0;
  }

  function flushWakeChunks() {
    while (sendCount >= CHUNK_SAMPLES) {
      const chunk = new Float32Array(CHUNK_SAMPLES);
      let at = 0;
      while (at < CHUNK_SAMPLES && sendBlocks.length) {
        const head = sendBlocks[0];
        const take = Math.min(head.length, CHUNK_SAMPLES - at);
        chunk.set(head.subarray(0, take), at);
        at += take;
        if (take === head.length) sendBlocks.shift();
        else sendBlocks[0] = head.subarray(take);
      }
      sendCount -= CHUNK_SAMPLES;
      if (wakeMode === "kws" && feedEnabled && core.state === "standby") {
        bridge().wakeChunk?.(encodePcm16(chunk));
      }
    }
  }

  function pushRolling(samples: Float32Array) {
    const copy = new Float32Array(samples.length);
    copy.set(samples);
    rolling.push(copy);
    rollingCount += copy.length;
    while (rollingCount > ROLLING_SAMPLES && rolling.length) {
      const head = rolling[0];
      const over = rollingCount - ROLLING_SAMPLES;
      if (head.length <= over) {
        rolling.shift();
        rollingCount -= head.length;
      } else {
        rolling[0] = head.subarray(over);
        rollingCount -= over;
      }
    }
  }

  function rollingAudio(): string {
    if (!rollingCount) return "";
    const flat = new Float32Array(rollingCount);
    let at = 0;
    for (const block of rolling) {
      flat.set(block, at);
      at += block.length;
    }
    return encodePcm16(flat);
  }

  function onAudioBlock(input: Float32Array) {
    if (!active) return;
    lastMetrics = micVad.analyze(input, TARGET_RATE);
    pushRolling(input);

    // Barge-in: a clear, sustained voice stops Victor's audio at once.
    const canInterrupt = core.state === "speaking" || core.state === "activated";
    if (canInterrupt && lastMetrics.speechLike && lastMetrics.probability >= 0.6) {
      const now = performance.now();
      if (!bargeSince) bargeSince = now;
      if (now - bargeSince >= bargeHoldMs) {
        bargeSince = 0;
        triggerBargeIn();
      }
    } else {
      bargeSince = 0;
    }

    const copy = new Float32Array(input.length);
    copy.set(input);
    sendBlocks.push(copy);
    sendCount += copy.length;
    flushWakeChunks();
  }

  async function ensureMic(): Promise<boolean> {
    if (micLease && micLease.active) return true;
    micLease = null;
    try {
      micLease = await acquireMic((frame) => onAudioBlock(frame.samples), { frameMs: 40 });
      resetAudioState();
      return true;
    } catch (err) {
      micLease = null;
      // The central manager already raised one deduplicated notice. Report the
      // text to the caller so its state can show the problem without spamming.
      if (active) handlers.onError?.(micErrorMessage(err));
      return false;
    }
  }

  function stopMic() {
    const lease = micLease;
    micLease = null;
    if (lease) {
      try {
        lease.release();
      } catch {
        /* already released */
      }
    }
    resetAudioState();
  }

  function startWakeEvents() {
    if (wakeOff) return;
    try {
      wakeOff = bridge().onEvent((event) => {
        if (event.type === "voice:wake-service-error") {
          if (active && event.error) handlers.onError?.(event.error);
          return;
        }
        if (event.type !== "voice:wake") return;
        if (!active || (wakeMode !== "kws" && wakeMode !== "main") || core.state !== "standby") return;
        if (wakePending) return;
        wakePending = true;
        void handleKwsWake();
      });
    } catch {
      wakeOff = null;
    }
  }

  function stopWakeEvents() {
    const off = wakeOff;
    wakeOff = null;
    if (off) {
      try {
        off();
      } catch {
        /* ignore */
      }
    }
    wakePending = false;
  }

  async function handleKwsWake(): Promise<void> {
    try {
      if (!active || core.state !== "standby") return;
      // Only a clear non-match rejects the wake word. "Uncertain" still wakes,
      // because the first clear "Victor" must work. The transcript check
      // later still protects personal actions.
      // In main-owned mode the renderer has no rolling audio buffer. The
      // speaker check still runs on every transcribed command in the main
      // process (voice:transcribe).
      if (wakeMode === "kws" && verifySpeaker && bridge().speakerVerify) {
        const audio = rollingAudio();
        if (audio) {
          try {
            const check = await bridge().speakerVerify!({
              audio,
              sampleRate: TARGET_RATE,
              speakerSensitivity,
            });
            recordSpeakerCheck(check);
            if (check && check.enrolled && check.decision === "none") {
              handlers.onRejected?.(
                "Wake word ignored: that voice did not match your saved voice profile. Say “Victor” again.",
              );
              return;
            }
          } catch {
            /* a failed check must not block the wake word */
          }
        }
      }
      if (!active || core.state !== "standby") return;
      triggerWake("");
    } finally {
      wakePending = false;
    }
  }

  function stopWhisperWake() {
    const service = fallbackService;
    fallbackService = null;
    if (service) {
      try {
        service.stop();
      } catch {
        /* ignore */
      }
    }
  }

  function startWhisperWake() {
    if (fallbackService || wakeMode !== "whisper") return;
    fallbackService = createWakeWordService(
      {
        onState: () => undefined,
        onWake: () => {
          stopWhisperWake();
          triggerWake("");
        },
        onInstruction: (value) => {
          stopWhisperWake();
          if (core.state === "standby") triggerWake(value);
        },
        onError: (message) => {
          if (!/did not hear anything/i.test(message || "")) handlers.onError?.(`Microphone: ${message}`);
        },
      },
      { language: languageCode(language) },
    );
    fallbackService.start();
  }

  function resetWakeListeners() {
    feedEnabled = true;
    resetAudioState();
    if (wakeMode === "main") {
      // Release the window microphone, then hand standby back to the main
      // wake service. It opens the microphone again for the next wake word.
      stopMic();
      void bridge().wakeServiceResume?.({});
      return;
    }
    if (wakeMode === "kws") void bridge().wakeReset?.();
    // Keep the lease: the manager reopens it on reconnect or configure. If it
    // was never opened (no microphone at start), try once now.
    if (wakeMode === "kws" && !micLease) void ensureMic();
  }

  function endSession() {
    if (!active) return;
    turnId += 1;
    stopSpeaking();
    cancelDictation();
    if (core.state === "listening") core.silence();
    else core.toStandby();
    resetWakeListeners();
    notify();
  }

  /** Nobody spoke in the follow-up window: back to standby, no error message. */
  function endSilent(turn: number) {
    if (!active || turn !== turnId) return;
    turnId += 1;
    cancelDictation();
    stopSpeaking();
    if (core.state === "listening" || core.state === "activated" || core.state === "thinking" || core.state === "speaking") {
      core.toStandby();
    }
    resetWakeListeners();
    notify();
  }

  function triggerBargeIn() {
    const state = core.state;
    if (state !== "speaking" && state !== "activated") return;
    if (!active) return;
    const turn = ++turnId;
    stopSpeaking();
    cancelDictation();
    if (!core.bargeIn()) return;
    notify();
    runDictation(turn);
  }

  async function answerTurn(text: string, turn: number) {
    notify("thinking");
    let res: { reply: string; end?: boolean; silent?: boolean } | null = null;
    try {
      res = await Promise.race([
        handlers.onAsk(text),
        new Promise<null>((resolve) => {
          window.setTimeout(() => resolve(null), ASK_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      handlers.onError?.(`I could not answer that. Reason: ${err instanceof Error ? err.message : String(err)}`);
      res = null;
    }
    if (!active || turn !== turnId) return;
    if (res && res.silent) {
      // Handled without speech (pointer move, click, scroll, drag).
      if (!core.replyStart()) return;
      core.replySkipped();
      notify();
      runDictation(turn);
      return;
    }
    if (!res || !res.reply) {
      // Silent follow-up or a silent action with no text: return to standby
      // quietly instead of showing an error.
      if (res && res.silent === undefined && !res.reply) {
        endSilent(turn);
        return;
      }
      handlers.onError?.("I got no answer in time. The model may still be loading. Say “Victor” and try again.");
      endSession();
      return;
    }
    if (!core.replyStart()) return;
    notify();
    await say(res.reply);
    if (!active || turn !== turnId) return;
    if (res.end) {
      endSession();
      return;
    }
    if (!core.replyEnd(true)) return;
    notify();
    runDictation(turn);
  }

  function runDictation(turn: number) {
    if (!active || turn !== turnId || core.state !== "listening") return;
    // The shared manager gives dictation the same open stream; the loop keeps
    // its lease so barge-in and wake standby need no new microphone setup.
    void startDictation(
      {
        onState: () => undefined,
        onFinal: (value) => {
          if (!active || turn !== turnId) return;
          const text = core.heard(value);
          if (!text) return;
          void answerTurn(text, turn);
        },
        onError: (message) => {
          if (!active || turn !== turnId) return;
          if (/did not hear anything/i.test(message || "")) {
            endSilent(turn);
            return;
          }
          handlers.onError?.(message || "The microphone stopped.");
          endSession();
        },
      },
      languageCode(language),
    ).then((started) => {
      if (!started && active && turn === turnId) endSession();
    });
  }

  function triggerWake(rest = "") {
    if (!active || core.state !== "standby") return;
    if (!core.wake()) return;
    const turn = ++turnId;
    feedEnabled = false;
    handlers.onWake?.();
    notify();
    void (async () => {
      // The main wake service already released its worker microphone. Take
      // one lease for the acknowledgement, the turn and barge-in.
      if (wakeMode === "main" && !micLease) {
        const micOk = await ensureMic();
        if (!active || turn !== turnId) return;
        if (!micOk) {
          endSession();
          return;
        }
      }
      const ack = acks[ackIndex++ % acks.length];
      await say(ack);
      if (!active || turn !== turnId) return;
      if (!core.ackDone()) return;
      notify();
      if (rest.trim()) {
        const text = core.heard(rest.trim());
        if (text) {
          void answerTurn(text, turn);
          return;
        }
      }
      runDictation(turn);
    })();
  }

  function watchMicrophone() {
    if (micUnsub) return;
    micUnsub = subscribeMicStatus((snap: MicManagerSnapshot) => {
      const prev = lastMicStatus;
      lastMicStatus = snap.status;
      if (!active || wakeMode !== "kws") return;
      const failed = ["unavailable", "denied", "busy", "disconnected", "unsupported"].includes(snap.status);
      if (failed) {
        // One state change, not one per retry. The manager shows the notice.
        if (prev !== snap.status) notify(snap.detail || snap.error);
        return;
      }
      if (snap.status === "ready" && prev !== "ready" && micLease) {
        // New or reconnected device: start clean without another UI action.
        resetAudioState();
        void bridge().wakeReset?.();
        notify("Microphone connected");
        return;
      }
      if (core.state === "standby" && !micLease && snap.devices.length > 0 && !snap.active) {
        // A device came back after a failed start: open the lease once.
        void ensureMic();
      }
    });
  }

  function stopInternal() {
    active = false;
    turnId += 1;
    startToken += 1;
    stopSpeaking();
    cancelDictation();
    stopWhisperWake();
    stopWakeEvents();
    if (micUnsub) {
      try {
        micUnsub();
      } catch {
        /* ignore */
      }
      micUnsub = null;
    }
    stopMic();
    try {
      void bridge().wakeStop?.();
    } catch {
      /* ignore */
    }
    try {
      void bridge().wakeServiceStop?.();
    } catch {
      /* ignore */
    }
    wakeMode = "";
    feedEnabled = true;
    core.stop();
    notify();
  }

  async function startInternal(): Promise<void> {
    if (active) return;
    if (!dictationSupported()) {
      handlers.onError?.("Microphone recording is not available.");
      return;
    }
    const token = ++startToken;
    const status = await speechStatus();
    if (token !== startToken) return;
    if (!status.ok) {
      handlers.onError?.(status.error || "Local speech recognition is not ready.");
      return;
    }

    active = true;
    muted = false;
    core.start();
    feedEnabled = true;

    // Prefer the persistent wake service owned by the main process. The
    // window only runs the conversation; it holds no microphone in standby.
    try {
      const serviceStatus = await bridge().wakeServiceStatus?.();
      if (token !== startToken) return;
      if (serviceStatus && serviceStatus.owned) {
        const usable = ["standby", "starting", "wake", "paused"].includes(serviceStatus.state);
        const ready = usable
          ? serviceStatus
          : await bridge().wakeServiceStart?.({
              sensitivity: wakeSensitivity,
              deviceId: options.deviceId || "",
              noiseSuppression: options.noiseSuppression !== false,
            });
        if (token !== startToken) return;
        if (ready && ["standby", "starting", "wake", "paused"].includes(ready.state)) {
          wakeMode = "main";
          feedEnabled = true;
          startWakeEvents();
          notify();
          return;
        }
        if (ready && ready.state === "error" && ready.error) handlers.onError?.(ready.error);
      }
    } catch {
      /* fall back to the window-owned keyword stream */
    }

    let kwsReady = false;
    try {
      const wakeStatus = await bridge().wakeStatus?.();
      kwsReady = !!wakeStatus?.ok;
    } catch {
      kwsReady = false;
    }
    if (token !== startToken) return;

    if (kwsReady) {
      wakeMode = "kws";
      let begun: { ok?: boolean } | null | undefined = null;
      try {
        begun = await bridge().wakeStart?.({ sensitivity: wakeSensitivity });
      } catch {
        begun = null;
      }
      if (token !== startToken) return;
      if (begun && begun.ok) {
        startWakeEvents();
        watchMicrophone();
        const micOk = await ensureMic();
        if (token !== startToken) return;
        if (micOk) {
          lastMicStatus = "ready";
        }
        // With no microphone the loop stays in standby; the manager shows one
        // notice and the status subscriber restores listening on reconnect.
        notify();
        return;
      }
      wakeMode = "";
    }

    // Fallback: local Whisper transcript check every short utterance.
    wakeMode = "whisper";
    startWhisperWake();
    notify();
  }

  return {
    start() {
      if (active) return Promise.resolve();
      return startInternal();
    },
    stop() {
      muted = false;
      stopInternal();
    },
    mute() {
      if (!active) return;
      muted = true;
      stopInternal();
    },
    async unmute() {
      if (!muted) return;
      muted = false;
      await startInternal();
    },
    toggleMute() {
      if (muted) {
        void this.unmute();
        return { muted: false };
      }
      if (active) {
        this.mute();
        return { muted: true };
      }
      return { muted: true };
    },
    get state() {
      return core.state;
    },
    get muted() {
      return muted;
    },
  };
}
