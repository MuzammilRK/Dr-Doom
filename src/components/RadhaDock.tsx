import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Mic, MicOff, Radio, Send, Sparkles, Square, Volume2, X } from "lucide-react";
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
  type DictationState,
} from "../lib/voice";
import { createWakeWordService } from "../lib/wakeWord";
import type { WakeState } from "../lib/wakeWordCore.mjs";
import { ASSISTANT_NAME, WAKE_WORD } from "../lib/branding";
import { Button } from "./UI";

const WAKE_TEXT: Record<WakeState, string> = {
  standby: `${WAKE_WORD} standby`,
  activated: `${WAKE_WORD} activated`,
  listening: `${WAKE_WORD} listening`,
  processing: `${WAKE_WORD} processing`,
  offline: `${WAKE_WORD} offline`,
};

export function RadhaDock({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
  const { chat, sendToRadha, thinking, data, addChat, toast } = useApp();
  const [text, setText] = useState("");
  const [micState, setMicState] = useState<DictationState>("idle");
  const [conversation, setConversation] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [localReady, setLocalReady] = useState(false);
  const [wakeOn, setWakeOn] = useState(false);
  const [wakeState, setWakeState] = useState<WakeState>("offline");
  const bodyRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);

  const prefs = data?.profile?.prefs;
  const voiceId = prefs?.voiceId;
  const speed = prefs?.voiceSpeed || 1;
  const listening = micState === "recording" || micState === "processing";

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: "smooth" });
  }, [chat, thinking]);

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

  const say = useCallback(
    async (reply: string) => {
      if (!reply) return;
      setSpeaking(true);
      await speak(reply, {
        voiceId,
        speed,
        onFallback: (info) => toast(info?.message || "Using an offline Windows voice.", "warn"),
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

  // Wake word monitoring. Local audio and local speech-to-text only.
  useEffect(() => {
    if (!wakeOn) {
      setWakeState("offline");
      if (orbSignal.state === "activated") orbSignal.state = "idle";
      return;
    }
    const service = createWakeWordService(
      {
        onState: (state) => setWakeState(state),
        onWake: () => {
          // A short activation pulse, then Victor answers.
          orbSignal.state = "activated";
          window.setTimeout(() => {
            void say("Yes, I'm listening.");
          }, 380);
        },
        onInstruction: (value) => {
          setOpen(true);
          void handleUserText(value);
        },
        onError: (message) => toast(`Microphone: ${message}`, "error"),
      },
      { language: languageCode(prefs?.language) },
    );
    service.start();
    return () => {
      service.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wakeOn]);

  // The microphone only fills the text box. It never sends the message and
  // never starts an AI reply. The user presses Send or Enter.
  const beginListening = useCallback(async () => {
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
          toast(`Microphone: ${msg}`, "error");
        },
      },
      languageCode(prefs?.language),
    );
    if (!started) setMicState("idle");
  }, [prefs?.language, toast]);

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

  const stopAll = useCallback(() => {
    cancelDictation();
    stopSpeaking();
    orbSignal.state = "paused";
    setMicState("idle");
    setSpeaking(false);
    setConversation(false);
    setWakeOn(false);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") stopAll();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stopAll]);

  useEffect(() => {
    if (!open) return;
    if (!chat.length) {
      const name = prefs?.callMe || data?.user?.name || "there";
      addChat({
        role: "radha",
        text: `Hi ${name}. I am ${ASSISTANT_NAME}, the AI assistant inside Dr Doom. Press the microphone and talk to me, or type below. I can read files, search the web, run tasks and open any screen.`,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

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
    if (wakeOn && wakeState !== "offline") {
      return (
        <>
          <Radio size={12} />
          {WAKE_TEXT[wakeState]} — say “{WAKE_WORD}” (local, no credits)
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
    return (
      <>
        <Sparkles size={12} />
        {localReady
          ? `${ASSISTANT_NAME} ready — local speech recognition, no AI credits used`
          : "Local speech recognition is not ready. Type below."}
      </>
    );
  };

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
                      : wakeOn && wakeState !== "offline"
                        ? WAKE_TEXT[wakeState]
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
                style={{ color: wakeOn ? "#fff" : "rgba(255,255,255,0.82)" }}
                onClick={() => {
                  setWakeOn((v) => !v);
                  setOpen(true);
                }}
                title={wakeOn ? `Turn off ${WAKE_WORD} wake word` : `Turn on ${WAKE_WORD} wake word`}
                aria-pressed={wakeOn}
              >
                <Radio size={15} />
              </button>
              <button className="win-btn" style={{ color: "#fff" }} onClick={toggleConversation} title="Voice input">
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
              {thinking && (
                <div className="bubble radha" style={{ width: 90 }}>
                  <span className="typing-dots">
                    <span />
                    <span />
                    <span />
                  </span>
                </div>
              )}
            </div>

            <div className="chat-status">{statusLine()}</div>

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
        {(listening || (wakeOn && wakeState !== "standby" && wakeState !== "offline")) && (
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
