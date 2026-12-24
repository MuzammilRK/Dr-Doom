import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Mic, MicOff, MousePointer2, Radio, Send, Sparkles, Square, Volume2, X } from "lucide-react";
import { useApp } from "../state/AppContext";
import {
  cancelDictation,
  languageCode,
  orbSignal,
  speechStatus,
  speak,
  startDictation,
  stopDictation,
  stopSpeaking,
  claimVoiceConversation,
  releaseVoiceConversation,
  subscribeTts,
  ttsStatusNow,
  type DictationState,
  type TtsStatus,
  type VoiceState,
} from "../lib/voice";
import { micNoticeForMessage } from "../lib/audio/micCore.mjs";
import {
  disableVoicePointer,
  handleVoicePointerUtterance,
  snapshot as pointerSnapshot,
  subscribeVoicePointer,
  toggleVoicePointer,
  type VoicePointerSnapshot,
} from "../lib/voicePointer";
import { createVoiceLoop, type VictorVoiceLoop } from "../lib/voiceLoop";
import type { LoopState } from "../lib/voiceLoopCore.mjs";
import { ASSISTANT_NAME, WAKE_WORD } from "../lib/branding";
import { bridge } from "../lib/bridge";
import { Button } from "./UI";

const LOOP_TEXT: Record<LoopState, string> = {
  off: `${WAKE_WORD} offline`,
  standby: `${WAKE_WORD} standby`,
  activated: `${WAKE_WORD} activated`,
  listening: `${WAKE_WORD} listening`,
  thinking: `${WAKE_WORD} processing`,
  speaking: `${WAKE_WORD} responding`,
};

/** Maps the loop state to the orb's visible voice states. */
function orbVoiceState(state: LoopState): VoiceState {
  if (state === "off") return "offline";
  if (state === "standby") return "idle";
  return state;
}

export function RadhaDock({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
  const { chat, sendToRadha, thinking, streamText, data, addChat, toast, notify, savePrefs, navigate } = useApp();
  const [text, setText] = useState("");
  const [micState, setMicState] = useState<DictationState>("idle");
  const [conversation, setConversation] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [localReady, setLocalReady] = useState(false);
  const [loopOn, setLoopOn] = useState(false);
  const [loopState, setLoopState] = useState<LoopState>("off");
  const [muted, setMuted] = useState(false);
  const [modelState, setModelState] = useState<{ ok: boolean; state: string; provider: string; model: string } | null>(null);
  const [tts, setTts] = useState<TtsStatus>(ttsStatusNow());
  const [pointer, setPointer] = useState<VoicePointerSnapshot>(pointerSnapshot());
  const bodyRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const loopRef = useRef<VictorVoiceLoop | null>(null);
  const autoStarted = useRef(false);

  const prefs = data?.profile?.prefs;
  const voiceId = prefs?.voiceId;
  const speed = prefs?.voiceSpeed || 1;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const sendRef = useRef(sendToRadha);
  sendRef.current = sendToRadha;
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const listening = micState === "recording" || micState === "processing";
  const wakeLive = loopOn && loopState !== "off" && !muted;

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: "smooth" });
  }, [chat, thinking, streamText]);

  useEffect(() => subscribeTts(setTts), []);
  useEffect(() => subscribeVoicePointer(setPointer), []);

  // Model health: shown in the dock so the real state is clear.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = () => {
      void bridge()
        .llmHealth?.()
        .then((health) => {
          if (alive && health) setModelState({ ok: !!health.ok, state: health.state || (health.ok ? "ready" : "offline"), provider: health.provider || "", model: health.model || "" });
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 25000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [open, thinking]);

  useEffect(() => {
    let alive = true;
    void speechStatus().then((status) => {
      if (alive) setLocalReady(!!status.ok);
    });
    return () => {
      alive = false;
    };
  }, [open]);

  useEffect(() => {
    return () => {
      cancelDictation();
    };
  }, []);

  // The sidebar "Victor Conversation" button opens this dock.
  useEffect(() => {
    const onOpenDock = () => setOpen(true);
    window.addEventListener("victor:open-dock", onOpenDock);
    return () => window.removeEventListener("victor:open-dock", onOpenDock);
  }, [setOpen]);

  // Always-listening mode can start with the app when the user enabled it.
  useEffect(() => {
    if (autoStarted.current) return;
    if (data?.user && prefs?.alwaysListening) {
      autoStarted.current = true;
      setLoopOn(true);
    }
  }, [data?.user, prefs?.alwaysListening]);

  // Continuous voice loop: wake word -> answer -> listen again, without a button.
  useEffect(() => {
    if (!loopOn) {
      setLoopState("off");
      setMuted(false);
      if (orbSignal.state === "activated") orbSignal.state = "idle";
      return;
    }
    const loop = createVoiceLoop({
      onState: (state) => {
        setLoopState(state);
        setSpeaking(state === "speaking");
        orbSignal.state = orbVoiceState(state);
      },
      onWake: () => {
        orbSignal.state = "activated";
      },
      onAsk: async (value) => {
        // Voice pointer commands run first, through their own controller.
        const pointerRes = await handleVoicePointerUtterance(value);
        if (pointerRes.handled) {
          return {
            reply: pointerRes.reply || "",
            silent: pointerRes.silent !== undefined ? !!pointerRes.silent : !pointerRes.reply,
          };
        }
        const reply = await sendRef.current(value);
        const end = /^(?:stop|stop now|halt|cancel|stop everything|goodbye|bye|good night|that's all|shut up)\b/i.test(value.trim());
        return { reply: reply || "I heard you, but I got no answer. Check the Victor window for the reason, then ask again.", end };
      },
      onError: (message) => {
        const clean = String(message || "").trim();
        if (!clean) return;
        const mic = micNoticeForMessage(clean);
        if (mic) notifyRef.current(mic.id, mic.text, "error", { sticky: true });
        else if (/^Microphone:/i.test(clean)) notifyRef.current("microphone-general", clean, "error", { sticky: true });
        else notifyRef.current(`voice-error:${clean.slice(0, 80)}`, clean, "error");
      },
      onRejected: (message) => toastRef.current(message, "warn"),
      getVoice: () => ({
        voiceId: prefsRef.current?.voiceId,
        speed: prefsRef.current?.voiceSpeed,
        model: prefsRef.current?.ttsModel,
        stability: prefsRef.current?.voiceStability,
        similarity: prefsRef.current?.voiceSimilarity,
        style: prefsRef.current?.voiceStyle,
        fallbackEnabled: prefsRef.current?.voiceFallbackEnabled === true,
      }),
    }, {
      language: prefsRef.current?.language || "english",
      deviceId: prefsRef.current?.audioInputId || undefined,
      noiseSuppression: prefsRef.current?.noiseSuppression !== false,
      verifySpeaker: prefsRef.current?.speakerRecognition !== false,
      speakerSensitivity: prefsRef.current?.speakerSensitivity ?? 0.5,
      wakeSensitivity: prefsRef.current?.wakeSensitivity ?? 0.6,
    });
    loopRef.current = loop;
    // One conversation controller: hands-free voice commands yield to Victor.
    claimVoiceConversation("voice-loop");
    void loop.start();
    return () => {
      loopRef.current = null;
      releaseVoiceConversation("voice-loop");
      loop.stop();
    };
  }, [loopOn]);

  // Global mute shortcut (Ctrl+Alt+M) and the tray menu send this event.
  useEffect(() => {
    const off = bridge().onEvent((event) => {
      if (event.type === "voice:open-center") {
        setOpen(false);
        navigate("voice");
      }
      if (event.type === "voice:mute-toggle") {
        const loop = loopRef.current;
        if (loopOn && loop) {
          const res = loop.toggleMute();
          setMuted(res.muted);
          if (res.muted) {
            setLoopState("off");
            toastRef.current("Microphone muted. Press Ctrl+Alt+M again to resume.", "warn");
          } else {
            toastRef.current("Microphone listening again.", "ok");
          }
        } else {
          toastRef.current("Turn on Victor listening first, then use Ctrl+Alt+M.", "info");
        }
      }
    });
    return off;
  }, [loopOn, navigate, setOpen]);

  const say = useCallback(
    async (reply: string) => {
      if (!reply) return;
      setSpeaking(true);
      await speak(reply, {
        voiceId,
        speed,
      });
      setSpeaking(false);
    },
    [speed, toast, voiceId],
  );

  const handleUserText = useCallback(
    async (value: string) => {
      if (busyRef.current) return;
      busyRef.current = true;
      stopSpeaking();
      setSpeaking(false);
      const reply = await sendToRadha(value);
      busyRef.current = false;
      if (reply) await say(reply);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [say, sendToRadha],
  );

  // The microphone only fills the text box. It never sends the message and
  // never starts an AI reply. The user presses Send or Enter.
  const beginListening = useCallback(async () => {
    if (loopOn) {
      setLoopOn(false);
      void savePrefs({ alwaysListening: false });
      // Wait for the main wake worker to release the microphone first.
      try {
        await bridge().wakeServiceStop?.();
      } catch {
        /* the main wake service may not be present */
      }
    }
    stopSpeaking();
    setSpeaking(false);
    const started = await startDictation(
      {
        onState: (state) => {
          setMicState(state);
          if (state !== "recording" && state !== "processing") setConversation(false);
        },
        onFinal: (value) => {
          const clean = value.trim();
          if (!clean) return;
          setText((prev) => {
            const base = prev.trimEnd();
            return base ? `${base} ${clean}` : clean;
          });
        },
        onError: (msg) => {
          const clean = String(msg || "").trim();
          if (!clean) return;
          const mic = micNoticeForMessage(clean);
          if (mic) notify(mic.id, mic.text, "error", { sticky: true });
          else toast(clean, "error");
        },
      },
      languageCode(prefs?.language),
    );
    if (!started) setMicState("idle");
  }, [loopOn, notify, prefs?.language, savePrefs, toast]);

  const toggleMic = useCallback(() => {
    if (micState === "recording") {
      stopDictation();
      return;
    }
    if (micState === "processing") {
      cancelDictation();
      setMicState("idle");
      setConversation(false);
      return;
    }
    void beginListening();
  }, [beginListening, micState]);

  const toggleWake = useCallback(() => {
    const next = !loopOn;
    setOpen(true);
    setLoopOn(next);
    setMuted(false);
    void savePrefs({ alwaysListening: next });
  }, [loopOn, savePrefs, setOpen]);

  const stopAll = useCallback(() => {
    cancelDictation();
    stopSpeaking();
    void disableVoicePointer(false);
    void bridge().llmCancel?.();
    orbSignal.state = "paused";
    setMicState("idle");
    setSpeaking(false);
    setConversation(false);
    setLoopOn(false);
    setMuted(false);
    void savePrefs({ alwaysListening: false });
  }, [savePrefs]);

  // Voice Center can turn always-listening on or off from another page.
  useEffect(() => {
    const onStart = () => {
      setOpen(true);
      setLoopOn(true);
      setMuted(false);
    };
    const onStop = () => stopAll();
    window.addEventListener("victor:start-listening", onStart);
    window.addEventListener("victor:stop-listening", onStop);
    return () => {
      window.removeEventListener("victor:start-listening", onStart);
      window.removeEventListener("victor:stop-listening", onStop);
    };
  }, [setOpen, stopAll]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") stopAll();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stopAll]);

  // One short hello, one time only. It never comes back after a restart, a
  // new chat or an ordinary order, and it never repeats the persona text.
  useEffect(() => {
    if (!open || !data?.user) return;
    const key = "victor:onboarded";
    try {
      if (window.localStorage.getItem(key)) return;
      window.localStorage.setItem(key, "1");
    } catch {
      return;
    }
    const name = prefs?.callMe || data?.user?.name || "boss";
    addChat({
      role: "radha",
      text: `Hi ${name}. Say “${WAKE_WORD}” or type below.`,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, data?.user]);

  const submit = async () => {
    const value = text.trim();
    if (!value) return;
    setText("");
    await handleUserText(value);
  };

  const toggleConversation = () => {
    if (listening) {
      if (micState === "recording") stopDictation();
      else cancelDictation();
      setConversation(false);
      return;
    }
    setConversation(true);
    setOpen(true);
    void beginListening();
  };

  const statusLine = () => {
    if (muted) {
      return (
        <>
          <MicOff size={12} />
          Microphone muted — press Ctrl+Alt+M to listen again
        </>
      );
    }
    if (loopOn && loopState !== "off") {
      return (
        <>
          <Radio size={12} />
          {LOOP_TEXT[loopState]} — local, no credits
        </>
      );
    }
    if (micState === "recording") {
      return (
        <>
          <span className="badge-dot" style={{ background: "var(--coral)" }} />
          {ASSISTANT_NAME} listening… speak, then pause or press Stop.
        </>
      );
    }
    if (micState === "processing") {
      return (
        <>
          <Sparkles size={12} />
          {ASSISTANT_NAME} processing — transcribing on this PC…
        </>
      );
    }
    const modelLine = !modelState
      ? ""
      : modelState.ok
        ? `· model ready (${modelState.provider}${modelState.model ? `: ${modelState.model}` : ""})`
        : modelState.state === "model-missing"
          ? `· model “${modelState.model}” not installed — commands, files and web still work`
          : modelState.state === "no-models"
            ? "· Ollama has no models installed — commands, files and web still work"
            : "· Ollama offline — commands, files, Notepad and web still work";
    return (
      <>
        <Sparkles size={12} />
        {localReady
          ? `${ASSISTANT_NAME} ready — local speech${modelLine}`
          : `Local speech recognition is not ready${modelLine}. Type below.`}
      </>
    );
  };

  const ttsLabel = (() => {
    if (tts.speaking) return tts.provider === "elevenlabs" ? "ElevenLabs speaking" : tts.provider === "windows" ? "Windows fallback speaking" : tts.provider === "windows-selected" ? "Windows voice speaking" : "";
    if (tts.provider === "elevenlabs" && tts.connected) return "ElevenLabs connected";
    if (tts.provider === "windows") return "Windows fallback active";
    if (tts.provider === "windows-selected") return "Windows offline voice";
    if (tts.provider === "silent" && tts.reason) return "Voice silent (no fallback)";
    return "";
  })();

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            className="chat-panel"
            initial={{ opacity: 0, y: 24, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 300, damping: 28, mass: 0.9 }}
          >
            <div className="chat-head">
              <div className="avatar" />
              <div style={{ lineHeight: 1.2 }}>
                <strong style={{ fontSize: 14, letterSpacing: "0.04em" }}>{ASSISTANT_NAME}</strong>
                <div style={{ fontSize: 11, opacity: 0.9 }}>
                  {speaking
                    ? "responding"
                    : thinking
                      ? "processing"
                      : muted
                        ? "muted"
                        : wakeLive
                          ? LOOP_TEXT[loopState]
                          : micState === "recording"
                            ? "listening"
                            : micState === "processing"
                              ? "processing"
                              : "online"}
                </div>
              </div>
              <div className="spacer" />
              <button
                className="win-btn"
                style={{ color: pointer.enabled ? "#fff" : "rgba(255,255,255,0.82)", background: pointer.enabled ? "rgba(255,255,255,0.22)" : undefined }}
                onClick={() => void toggleVoicePointer(true)}
                title={pointer.enabled ? "Disable voice pointer" : "Activate voice pointer"}
                aria-pressed={pointer.enabled}
                aria-label={pointer.enabled ? "Disable voice pointer" : "Activate voice pointer"}
              >
                <MousePointer2 size={15} />
              </button>
              <button
                className="win-btn"
                style={{ color: wakeLive ? "#fff" : "rgba(255,255,255,0.82)" }}
                onClick={toggleWake}
                title={loopOn ? `Turn off ${WAKE_WORD} listening` : `Turn on ${WAKE_WORD} hands-free listening`}
                aria-pressed={loopOn}
              >
                <Radio size={15} />
              </button>
              <button className="win-btn" style={{ color: "#fff" }} onClick={toggleConversation} title="Type with the microphone">
                {listening ? <Square size={15} /> : <Volume2 size={16} />}
              </button>
              <button className="win-btn" style={{ color: "#fff" }} onClick={() => setOpen(false)} title="Close">
                <X size={16} />
              </button>
            </div>

            <div className="chat-body" ref={bodyRef}>
              {chat.map((msg) => (
                <div key={msg.id} className={`bubble ${msg.role}`}>
                  {msg.text}
                  {msg.sources && msg.sources.length > 0 && (
                    <span className="src">
                      {msg.sources.map((s) => (
                        <a
                          key={s.url}
                          href={s.url}
                          onClick={(e) => {
                            e.preventDefault();
                            window.radha.openExternal(s.url);
                          }}
                          style={{ display: "block", marginTop: 4 }}
                        >
                          {s.title}
                        </a>
                      ))}
                    </span>
                  )}
                </div>
              ))}
              {thinking && !streamText && (
                <div className="bubble radha" style={{ width: 90 }}>
                  <span className="typing-dots">
                    <span />
                    <span />
                    <span />
                  </span>
                </div>
              )}
              {thinking && streamText && (
                <div className="bubble radha">
                  {streamText}
                  <span className="typing-dots" style={{ marginLeft: 6, display: "inline-flex" }}>
                    <span />
                  </span>
                </div>
              )}
            </div>

            <div className="chat-status">
              {statusLine()}
              {ttsLabel && (
                <span className="tts-chip" title={tts.message || ttsLabel}>
                  {" "}· {ttsLabel}
                </span>
              )}
              {(pointer.enabled || pointer.activeController !== "none") && (
                <span className={`pointer-chip ${pointer.enabled ? "on" : ""}`} title={pointer.error || (pointer.enabled ? "Voice pointer is on. Say move pointer up, click, scroll down, or disable voice pointer." : "Hand gesture pointer is active.")}>
                  {" "}· <MousePointer2 size={11} /> {pointer.enabled ? (pointer.moving ? "Voice pointer moving" : "Voice pointer on") : "Gesture pointer active"}
                </span>
              )}
            </div>

            <div className="chat-compose">
              <button
                className={`mic-btn ${listening ? "live" : ""}`}
                onClick={toggleMic}
                title={micState === "recording" ? "Stop recording" : micState === "processing" ? "Cancel transcription" : "Tap to speak"}
                aria-label={micState === "recording" ? "Stop recording" : "Tap to speak"}
              >
                {listening ? <MicOff size={19} /> : <Mic size={19} />}
              </button>
              <input
                className="input"
                placeholder={`Ask ${ASSISTANT_NAME} anything…`}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submit();
                }}
              />
              <Button
                variant="primary"
                size="icon"
                onClick={() => void submit()}
                aria-label="Send"
                loading={thinking}
                disabled={!text.trim() || thinking}
              >
                {!thinking && <Send size={16} />}
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <button
        className="chat-fab"
        onClick={() => setOpen(!open)}
        title={`Talk to ${ASSISTANT_NAME} (Esc stops)`}
        aria-label={`Open ${ASSISTANT_NAME} assistant`}
      >
        <Sparkles size={24} />
        {(listening || wakeLive) && (
          <span
            style={{
              position: "absolute",
              inset: -3,
              borderRadius: "50%",
              border: "2px solid var(--coral)",
              animation: "pulseRing 1.2s infinite",
            }}
          />
        )}
      </button>
    </>
  );
}
