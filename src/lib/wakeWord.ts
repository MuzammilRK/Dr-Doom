import { createWakeMachine, type WakeOptions, type WakeState } from "./wakeWordCore.mjs";
import { cancelDictation, startDictation } from "./voice";
import { WAKE_WORD, WAKE_ALT_PHRASE } from "./branding";

/**
 * Victor wake-word service.
 *
 * All work stays on this PC: a local voice-activity gate records one short
 * sentence, the local Whisper model transcribes it, and the plain text is
 * checked for the name Victor. No LLM, no cloud and no paid credits are used.
 * A wake word never approves a sensitive action.
 */

export interface WakeHandlers {
  onState?: (state: WakeState) => void;
  onWake?: (rest: string) => void;
  onInstruction?: (text: string) => void;
  onError?: (message: string) => void;
}

export interface WakeServiceOptions extends WakeOptions {
  language?: string;
}

export function createWakeWordService(handlers: WakeHandlers, options: WakeServiceOptions = {}) {
  const machine = createWakeMachine({
    wakeWord: WAKE_WORD,
    altPhrase: WAKE_ALT_PHRASE,
    ...options,
    enabled: true,
  });
  const language = options.language || "eng";
  let active = false;
  let generation = 0;
  let timeoutTimer: number | null = null;

  const emit = () => handlers.onState?.(machine.state);

  function watchTimeout() {
    if (timeoutTimer) window.clearInterval(timeoutTimer);
    timeoutTimer = window.setInterval(() => {
      if (machine.tick(Date.now())) emit();
    }, 500);
  }

  function next(gen: number, delay = 150) {
    if (!active || gen !== generation) return;
    window.setTimeout(() => listen(gen), delay);
  }

  function listen(gen: number) {
    if (!active || gen !== generation) return;
    void startDictation(
      {
        onState: (state) => {
          if (!active || gen !== generation) return;
          if (state === "processing") handlers.onState?.("processing");
        },
        onFinal: (text) => {
          if (!active || gen !== generation) return;
          const res = machine.transcript(text, Date.now());
          if (res.action === "activated") {
            handlers.onState?.("activated");
            handlers.onWake?.("");
          } else if (res.action === "instruction") {
            handlers.onState?.("listening");
            handlers.onInstruction?.(res.text);
            machine.done();
            window.setTimeout(emit, 0);
          } else {
            emit();
          }
          next(gen);
        },
        onError: (message) => {
          if (!active || gen !== generation) return;
          // Silence is normal while monitoring. Do not show it as an error.
          if (!/did not hear anything/i.test(message || "")) handlers.onError?.(message);
          next(gen, 900);
        },
      },
      language,
    );
  }

  return {
    get state(): WakeState {
      return machine.state;
    },
    start() {
      if (active) return;
      active = true;
      const gen = ++generation;
      machine.setEnabled(true);
      emit();
      watchTimeout();
      listen(gen);
    },
    stop() {
      active = false;
      generation += 1;
      cancelDictation();
      if (timeoutTimer) window.clearInterval(timeoutTimer);
      timeoutTimer = null;
      machine.done();
      machine.setEnabled(false);
      emit();
    },
    mute() {
      machine.mute();
      cancelDictation();
      emit();
    },
    unmute() {
      machine.unmute();
      emit();
      if (active) listen(++generation);
    },
    setSensitivity(value: number) {
      machine.setSensitivity(value);
    },
    get snapshot() {
      return machine.snapshot;
    },
  };
}
