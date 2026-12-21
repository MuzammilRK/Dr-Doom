import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Camera, CameraOff, Eye, Hand, Loader2, MousePointer2, Scan, ShieldCheck, Square, X } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Chip } from "./UI";
import {
  GESTURE_LABELS,
  attachOverlay,
  captureFrame,
  setArmed,
  setGestureHandler,
  startCamera,
  stopCamera,
  vision,
  visionVideo,
  type GestureAction,
  type VisionSnapshot,
} from "../lib/vision";

const PAGES = ["home", "new-task", "monitor", "files", "history", "analysis", "agents", "vault", "settings"] as const;

/** Scrolls the main page area, not the window. */
function pageScroller(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".page-scroll");
}

/** Clicks the real control under the hand. Mouse and touch still work. */
function selectAt(x: number, y: number): string | null {
  const el = document.elementFromPoint(Math.round(x), Math.round(y)) as HTMLElement | null;
  if (!el) return null;
  const target = el.closest<HTMLElement>("button, a, [role='button'], .option, .list-row, input, select, .chip.clickable");
  if (!target) return null;
  target.click();
  const label = (target.getAttribute("aria-label") || target.innerText || "").trim().split("\n")[0];
  return label.slice(0, 40) || "Control";
}

export function CameraLayer() {
  const { page, navigate, toast, turnCamera, lookAtThis, tasks, data } = useApp();
  const [open, setOpen] = useState(false);
  const [snap, setSnap] = useState<VisionSnapshot>(vision.snapshot);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pageRef = useRef(page);
  const tasksRef = useRef(tasks);
  const busyRef = useRef(false);
  pageRef.current = page;
  tasksRef.current = tasks;

  useEffect(() => vision.subscribe(setSnap), []);

  // Put the shared camera frame into the panel while it is open.
  useEffect(() => {
    if (!open) {
      attachOverlay(null);
      return;
    }
    const stage = stageRef.current;
    const video = visionVideo();
    if (stage && video) {
      video.className = "cam-video";
      stage.prepend(video);
    }
    attachOverlay(canvasRef.current);
    return () => {
      attachOverlay(null);
      video?.remove();
    };
  }, [open]);

  useEffect(() => {
    const onAction = (action: GestureAction) => {
      if (busyRef.current && action.type === "select") return;
      switch (action.type) {
        case "next": {
          const i = PAGES.indexOf(pageRef.current as (typeof PAGES)[number]);
          navigate(PAGES[(i + 1) % PAGES.length]);
          break;
        }
        case "prev": {
          const i = PAGES.indexOf(pageRef.current as (typeof PAGES)[number]);
          navigate(PAGES[(i - 1 + PAGES.length) % PAGES.length]);
          break;
        }
        case "scroll": {
          pageScroller()?.scrollBy({ top: action.delta * 1.4, behavior: "smooth" });
          break;
        }
        case "select": {
          const label = selectAt(action.x * window.innerWidth, action.y * window.innerHeight);
          if (!label) toast("Nothing to select under your hand.", "warn");
          break;
        }
        case "rate": {
          const last = tasksRef.current.find((t) => t.status === "completed");
          if (!last) {
            toast("No finished task to rate yet.", "warn");
            break;
          }
          toast(action.up ? `Rated “${last.instruction.slice(0, 40)}” good.` : "Marked as not useful. Victor will adjust.", action.up ? "ok" : "warn");
          break;
        }
        case "away":
          toast("You left the frame. Victor paused the camera actions.", "warn");
          break;
        case "back":
          toast("Welcome back. Gesture mode is ready.", "ok");
          break;
        default:
          break;
      }
    };
    setGestureHandler(onAction);
    return () => setGestureHandler(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const status = snap.status;
  const on = status === "on";
  const armed = snap.armed;
  const pointerOn = snap.pointer;

  const toggleCamera = async () => {
    if (on) {
      stopCamera();
      toast("Camera off. No frame is kept.", "warn");
      return;
    }
    setOpen(true);
    const res = await turnCamera(true);
    if (!res.ok) toast(res.error || "The camera did not start.", "error");
  };

  const look = async () => {
    if (!on) {
      toast("Start the camera first.", "warn");
      return;
    }
    const frame = captureFrame();
    if (!frame) {
      toast("I could not take a picture. Try again.", "warn");
      return;
    }
    busyRef.current = true;
    try {
      await lookAtThis(frame);
    } finally {
      busyRef.current = false;
    }
  };

  const startedRef = useRef(false);
  const startCameraWithApp = data?.profile?.prefs?.visionStartWithApp;
  useEffect(() => {
    if (startedRef.current || !startCameraWithApp) return;
    startedRef.current = true;
    void turnCamera(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startCameraWithApp]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && (e.key === "C" || e.key === "c")) {
        e.preventDefault();
        void toggleCamera();
        return;
      }
      if (e.key === "Escape" && open) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, on]);

  const finished = tasks.filter((t) => t.status === "completed").length;

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.aside
            className="cam-panel"
            initial={{ opacity: 0, y: 26, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 240, damping: 26 }}
          >
            <div className="cam-head">
              <div className={`cam-live ${on ? "on" : ""}`}>
                <Scan size={15} />
              </div>
              <div style={{ lineHeight: 1.2 }}>
                <strong style={{ fontSize: 13.5, letterSpacing: "0.04em" }}>Victor VISION</strong>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>
                  {status === "starting" ? "Starting camera…" : on ? `${snap.fps} fps · ${snap.presence === "away" ? "you left the frame" : "you are in view"}` : "Camera is off"}
                </div>
              </div>
              <div className="spacer" />
              <Chip tone={on ? (armed ? (pointerOn ? "orange" : "teal") : "sun") : "coral"}>
                {on ? (armed ? (pointerOn ? "pointer" : "gestures on") : "paused") : "off"}
              </Chip>
              <button className="win-btn" onClick={() => setOpen(false)} aria-label="Close camera panel">
                <X size={16} />
              </button>
            </div>

            <div className="cam-stage" ref={stageRef}>
              {!on && (
                <div className="cam-empty">
                  {status === "starting" ? <Loader2 size={22} className="spin" /> : <CameraOff size={22} />}
                  <strong>{status === "starting" ? "Opening the camera" : "Camera is off"}</strong>
                  <span>Victor only reads gestures on this PC. No video is saved.</span>
                  <Button variant="primary" size="sm" onClick={() => void toggleCamera()} disabled={status === "starting"}>
                    <Camera size={14} /> Turn camera on
                  </Button>
                </div>
              )}
              {on && (
                <>
                  <div className="cam-scanline" />
                  <canvas ref={canvasRef} className="cam-overlay" />
                  <div className="cam-hud">
                    <span className={`cam-gesture ${armed ? "armed" : ""} ${pointerOn ? "pointer" : ""}`}>
                      {pointerOn ? <MousePointer2 size={13} /> : <Hand size={13} />} {snap.gesture === "No hand" ? (snap.presence === "away" ? "No one in view" : "Show your hand") : GESTURE_LABELS[snap.gesture] || snap.gesture}
                    </span>
                    <span className={`cam-chip ${armed ? "on" : ""}`}>{snap.action || "Ready"}</span>
                  </div>
                  {snap.hold > 0.05 && (
                    <div className="cam-hold">
                      <span style={{ width: `${Math.round(snap.hold * 100)}%` }} />
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="cam-actions">
              <Button variant={on ? "soft" : "primary"} size="sm" onClick={() => void toggleCamera()} disabled={status === "starting"}>
                {on ? <CameraOff size={14} /> : <Camera size={14} />} {on ? "Camera off" : "Camera on"}
              </Button>
              <Button variant={armed ? "ghost" : "soft"} size="sm" onClick={() => setArmed(!armed)} disabled={!on}>
                <Hand size={14} /> {armed ? "Pause gestures" : "Use gestures"}
              </Button>
              <Button variant="soft" size="sm" onClick={() => void look()} disabled={!on}>
                <Eye size={14} /> Look at this
              </Button>
            </div>

            <div className="cam-legend">
              <div className="cam-legend-row">
                <span><MousePointer2 size={12} /> Hands-free pointer</span>
                <span>{pointerOn ? "one finger moves the arrow" : "use the hands-free panel"}</span>
              </div>
              <div className="cam-legend-row"><span>Open palm, hold 1 s</span><span>{armed ? "pause" : "start gestures"}</span></div>
              <div className="cam-legend-row"><span>Closed fist, hold</span><span>pause</span></div>
              <div className="cam-legend-row"><span>Palm swipe left / right</span><span>next / previous screen</span></div>
              <div className="cam-legend-row"><span>Victory sign up / down</span><span>scroll</span></div>
              <div className="cam-legend-row"><span>Thumb and index pinch</span><span>select</span></div>
              <div className="cam-legend-row"><span>Thumb up / down</span><span>rate a result</span></div>
            </div>

            <div className="cam-foot">
              <ShieldCheck size={13} />
              <span>Video is processed on this PC and is never recorded. Only “look at this” sends one picture to your AI model.</span>
            </div>
            {snap.error && <div className="cam-error">{snap.error}</div>}
            <div className="cam-foot" style={{ borderTop: "none", paddingTop: 0 }}>
              <Square size={12} />
              <span>{finished} results ready to rate · Esc or the Stop button turns the camera off.</span>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      <button
        className={`cam-fab ${on ? "live" : ""} ${snap.pointer ? "pointer" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title={
          snap.pointer
            ? "Pointer control is on. Point one finger to move the Windows arrow."
            : on
              ? "Victor can see and follow your hands"
              : "Open Victor Vision"
        }
        aria-label="Victor vision camera"
      >
        <Camera size={20} />
        {on && <span className="cam-fab-dot" />}
      </button>
    </>
  );
}
