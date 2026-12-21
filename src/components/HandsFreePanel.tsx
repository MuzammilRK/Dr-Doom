import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  ChevronDown,
  Hand,
  Loader2,
  Mic,
  MicOff,
  MousePointer2,
  MousePointerClick,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Square,
  Target,
  X,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Chip } from "./UI";
import { vision } from "../lib/vision";
import {
  checkDevices,
  checkPointer,
  dismissConfirm,
  emergencyStop,
  freezePointer,
  handsfree,
  loadSettings,
  panelAction,
  resetSettings,
  resumePointer,
  setConfirmRunner,
  setLanguage,
  setSettings,
  setSim,
  SIM_POSES,
  startCalibration,
  toggleHandsFree,
  type HandsFreeSnapshot,
  type HandsFreeStatus,
  type PointerActions,
  type SimPose,
} from "../lib/handsfree";

const PHASE_TEXT: Record<string, string> = {
  IDLE: "No hand · arrow stays",
  POINTING: "Pointing · arrow moves",
  GESTURE_DETECTED: "Gesture at the arrow",
  PRESSING: "Pinch · click on release",
  HOLDING: "Pinch held",
  DRAGGING: "Dragging · button down",
  SCROLLING: "Scrolling",
  PAUSED: "Paused",
  ERROR: "Error",
};

/** Gesture names the user can map, in the same words the panel uses. */
const MAPPABLE = [
  ["none", "None"],
  ["thumb", "Thumb out"],
  ["victory", "Two fingers"],
  ["palm", "Open palm"],
  ["fist", "Fist"],
  ["pinch", "Pinch"],
  ["point", "One finger"],
] as const;

const STATUS_TEXT: Record<HandsFreeStatus, string> = {
  off: "off",
  starting: "starting",
  active: "active",
  paused: "paused",
  frozen: "frozen",
  halted: "stopped",
  error: "error",
};

const MODE_LABEL = { both: "Hand + voice", voice: "Voice only", gesture: "Hand only" } as const;

const HAND_GESTURE: Record<string, string> = {
  point: "Pointing",
  pinch: "Pinch",
  fist: "Fist",
  palm: "Open palm",
  victory: "Two fingers",
  thumb: "Thumb",
  open: "Hand shown",
  none: "No gesture",
};

const QUICK_COMMANDS = [
  ["“click” · “right click”", "press the button"],
  ["“double click”", "open the item"],
  ["“scroll up” · “scroll down”", "move the page"],
  ["“start drag” · “drop it”", "drag and let go"],
  ["“freeze” · “resume”", "hold still"],
  ["“stop”", "emergency stop"],
];

const SIM_LABEL: Record<SimPose, string> = {
  point: "Pointing",
  pinch: "Pinch",
  fist: "Fist",
  thumb: "Thumb",
  palm: "Palm",
  victory: "Two fingers",
  none: "No hand",
};

function Act({
  label,
  hint,
  onClick,
  disabled,
  active,
  danger,
  children,
}: {
  label: string;
  hint?: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  danger?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      className={`hf-act ${active ? "on" : ""} ${danger ? "danger" : ""}`}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={!!active}
      title={hint || label}
    >
      {children}
      <span>{label}</span>
    </button>
  );
}

function MicBars({ live }: { live: boolean }) {
  return (
    <span className={`hf-bars ${live ? "live" : ""}`} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

export function HandsFreeLayer() {
  const { toast, runAutomation, data } = useApp();
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [devPose, setDevPose] = useState<SimPose>("point");
  const [snap, setSnap] = useState<HandsFreeSnapshot>(handsfree.snapshot);
  const [busy, setBusy] = useState(false);
  const [camStatus, setCamStatus] = useState(vision.snapshot.status);
  const confirmedRef = useRef(false);

  useEffect(() => handsfree.subscribe(setSnap), []);
  useEffect(() => vision.subscribe((v) => setCamStatus(v.status)), []);

  useEffect(() => {
    setLanguage(data?.profile?.prefs?.language || "English");
  }, [data?.profile?.prefs?.language]);

  useEffect(() => {
    const saved = data?.profile?.prefs?.handsfree;
    if (!saved || confirmedRef.current) return;
    confirmedRef.current = true;
    // The core cleans the saved values, so a bad number cannot break a slider.
    loadSettings(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.profile?.prefs?.handsfree]);

  useEffect(() => {
    setConfirmRunner((phrase) => {
      void runAutomation(phrase);
    });
    return () => setConfirmRunner(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void checkDevices();
    void checkPointer();
  }, []);

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await toggleHandsFree();
      if (!res.ok) toast(res.error || "Hands-free did not start.", "error");
      else if (snap.enabled && !snap.paused) toast("Hands-free paused. Nothing moves.", "warn");
      else toast("Hands-free is on.", "ok");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && (e.key === "H" || e.key === "h")) {
        e.preventDefault();
        void toggle();
      }
      if (e.key === "Escape" && open) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, busy, snap.enabled, snap.paused]);

  const active = snap.enabled && !snap.paused && !snap.frozen;
  /** Pointer buttons need the router on, so a stray press cannot reach the desktop. */
  const actOff = !snap.enabled || snap.paused || snap.halted;
  const statusTone =
    snap.status === "active" ? "orange" : snap.status === "paused" || snap.status === "frozen" ? "sun" : snap.status === "halted" || snap.status === "error" ? "coral" : "";
  const masterLabel = snap.halted
    ? "Start hands-free"
    : snap.paused
      ? "Resume hands-free"
      : snap.enabled
        ? "Pause hands-free"
        : "Enable Hands-free";
  const cameraOn = camStatus === "on";

  const micReady = useMemo(
    () => snap.devices.mic > 0 && snap.mic.status !== "denied" && snap.mic.status !== "unsupported" && snap.mic.status !== "error",
    [snap.devices.mic, snap.mic.status],
  );

  return (
    <>
      <button
        className={`hf-fab ${active ? "live" : ""} ${snap.listening ? "listening" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title={snap.enabled ? `Hands-free: ${STATUS_TEXT[snap.status]}` : "Open Victor hands-free pointer"}
        aria-label="Victor hands-free pointer"
      >
        <Hand size={20} />
        {snap.enabled && <span className="hf-fab-dot" />}
      </button>

      <AnimatePresence>
        {open && (
          <motion.aside
            className="hf-panel"
            initial={{ opacity: 0, y: 22, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 250, damping: 27 }}
            aria-label="Hands-free pointer control"
          >
            <div className="hf-head">
              <div className={`hf-mark ${active ? "on" : ""}`}>
                <MousePointer2 size={16} />
              </div>
              <div>
                <strong>HANDS-FREE POINTER</strong>
                <div className="hf-sub">One switch. Camera and microphone together.</div>
              </div>
              <div className="spacer" />
              <Chip tone={statusTone as "orange" | "sun" | "coral" | ""}>{STATUS_TEXT[snap.status]}</Chip>
              <button className="win-btn" onClick={() => setOpen(false)} aria-label="Close hands-free panel">
                <X size={16} />
              </button>
            </div>

            <div className="hf-body">
              <button
                className={`hf-master ${active ? "on" : ""} ${snap.halted ? "stopped" : ""}`}
                onClick={() => void toggle()}
                disabled={busy || snap.status === "starting"}
                aria-pressed={active}
              >
                <span className="hf-master-ico">
                  {busy || snap.status === "starting" ? (
                    <Loader2 size={20} className="spin" />
                  ) : active ? (
                    <Pause size={20} />
                  ) : (
                    <Play size={20} />
                  )}
                </span>
                <span className="hf-master-text">
                  <strong>{masterLabel}</strong>
                  <small>
                    {active
                      ? "Show one finger and the arrow follows it."
                      : snap.halted
                        ? "Emergency stop was used. Start again when you are ready."
                        : snap.enabled
                          ? "Paused. No pointer action can run."
                          : "Starts the camera and the microphone on this PC."}
                  </small>
                </span>
                <kbd>Ctrl ⇧ H</kbd>
              </button>

              <div className="hf-howto">
                <div className="hf-step">
                  <span className="hf-step-n">1</span>
                  <div>
                    <strong>Show one finger</strong>
                    <small>The arrow moves with your fingertip.</small>
                  </div>
                </div>
                <div className="hf-step">
                  <span className="hf-step-n">2</span>
                  <div>
                    <strong>Fold your finger</strong>
                    <small>The arrow stops there and stays there.</small>
                  </div>
                </div>
                <div className="hf-step">
                  <span className="hf-step-n">3</span>
                  <div>
                    <strong>Show another gesture</strong>
                    <small>It acts at that spot. Point again to move.</small>
                  </div>
                </div>
              </div>

              <div className="hf-engines">
                <div className={`hf-engine ${cameraOn ? "on" : ""} ${snap.mode === "voice" ? "muted" : ""}`}>
                  <span className="hf-engine-ico"><Camera size={14} /></span>
                  <div>
                    <strong>Hand tracking</strong>
                    <small>
                      {snap.mode === "voice"
                        ? "Off in voice-only mode"
                        : snap.sim.on
                          ? "Off · developer test feed"
                          : camStatus === "starting"
                            ? "Opening camera…"
                            : cameraOn
                              ? "Camera ready · on this PC"
                              : snap.camera.error || "Camera is off"}
                    </small>
                  </div>
                  <span className={`hf-dot ${cameraOn ? "on" : ""}`} />
                </div>

                <div className={`hf-engine ${snap.hand.present ? "on" : ""} ${snap.mode === "voice" ? "muted" : ""}`}>
                  <span className="hf-engine-ico"><Target size={14} /></span>
                  <div>
                    <strong>
                      {snap.mode === "voice"
                        ? "Hand: off"
                        : !cameraOn && !snap.sim.on
                          ? "Hand: waiting for camera"
                          : snap.hand.state === "pointing"
                            ? "Hand: pointing"
                            : snap.hand.present
                              ? "Hand: gesture"
                              : "Hand: not in view"}
                    </strong>
                    <small>
                      {snap.hand.present
                        ? `${HAND_GESTURE[snap.hand.gesture] || snap.hand.gesture} · ${snap.perf.tracking || 0} tracking fps`
                        : snap.sim.on
                          ? "Pick a pose above."
                          : "Show your hand to the camera."}
                    </small>
                  </div>
                  <span className={`hf-dot ${snap.hand.present ? "on" : ""}`} />
                </div>

                <div className={`hf-engine ${snap.listening ? "on" : ""} ${snap.mode === "gesture" ? "muted" : ""}`}>
                  <span className="hf-engine-ico">{micReady ? <Mic size={14} /> : <MicOff size={14} />}</span>
                  <div>
                    <strong>Voice commands</strong>
                    <small>
                      {snap.mode === "gesture"
                        ? "Off in hand-only mode"
                        : snap.mic.status === "denied"
                          ? "Microphone blocked"
                          : snap.listening
                            ? "Listening now"
                            : snap.devices.mic === 0
                              ? "No microphone found"
                              : snap.mic.detail || `${snap.devices.mic} input ready`}
                    </small>
                  </div>
                  <MicBars live={snap.listening} />
                </div>
              </div>

              {snap.listening && (
                <div className="hf-listen" role="status" aria-live="polite">
                  <span className="hf-listen-dot" />
                  <span>{snap.heard ? `Heard “${snap.heard}”` : "Listening for a short command…"}</span>
                </div>
              )}

              <div className="hf-live">
                <div>
                  <span className="hf-label">Pointer state</span>
                  <strong>
                    {snap.frozen
                      ? "Frozen"
                      : !snap.enabled || snap.paused
                        ? "Off"
                        : snap.hand.state === "pointing"
                          ? "Moving"
                          : snap.hand.state === "gesture"
                            ? "Gesture here"
                            : "Holding still"}
                  </strong>
                </div>
                <div>
                  <span className="hf-label">Last action</span>
                  <strong>{snap.lastIntent || "Nothing yet"}</strong>
                </div>
                <div>
                  <span className="hf-label">From</span>
                  <strong>
                    {snap.lastSource === "gesture" ? "Hand" : snap.lastSource === "voice" ? "Voice" : snap.lastSource === "ui" ? "Panel" : "—"}
                  </strong>
                </div>
                <div>
                  <span className="hf-label">Mode</span>
                  <strong>{PHASE_TEXT[snap.hand.phase] || snap.hand.phase}</strong>
                </div>
                <div>
                  <span className="hf-label">Buttons</span>
                  <strong className={snap.buttons.left || snap.buttons.right ? "hf-held" : ""}>
                    {snap.buttons.left ? "Left pressed" : snap.buttons.right ? "Right pressed" : "Released"}
                  </strong>
                </div>
              </div>

              <div className="hf-perf" aria-live="off">
                <span><b>{snap.perf.camera || 0}</b> camera fps</span>
                <span><b>{snap.perf.tracking || 0}</b> tracking fps</span>
                <span><b>{snap.perf.pointer || 0}</b> arrow fps</span>
                <span><b>{Math.round(snap.perf.latency || 0)}</b> ms delay</span>
                <span><b>{Math.round((snap.hand.confidence || 0) * 100)}%</b> hand confidence</span>
              </div>

              <div className="hf-actions-block">
                <div className="hf-block-head">
                  <span className="hf-label">Pointer actions</span>
                  <span className={`hf-pill ${snap.buttons.left || snap.buttons.right ? "on" : ""}`} role="status">
                    {snap.buttons.left ? "Pressed" : snap.buttons.right ? "Right pressed" : "Released"}
                  </span>
                </div>
                <div className="hf-acts" role="group" aria-label="Pointer actions">
                  <Act label="Left click" onClick={() => panelAction("left-click")} disabled={actOff}>
                    <MousePointerClick size={13} />
                  </Act>
                  <Act label="Right click" onClick={() => panelAction("right-click")} disabled={actOff}>
                    <MousePointer2 size={13} />
                  </Act>
                  <Act label="Double click" onClick={() => panelAction("double-click")} disabled={actOff}>
                    <MousePointerClick size={13} />
                    <MousePointerClick size={11} />
                  </Act>
                  <Act label="Press and hold" onClick={() => panelAction("press")} disabled={actOff} active={snap.buttons.left}>
                    <Pause size={13} />
                  </Act>
                  <Act
                    label="Release"
                    onClick={() => panelAction(snap.buttons.right ? "right-release" : "release")}
                    disabled={actOff || (!snap.buttons.left && !snap.buttons.right)}
                  >
                    <Play size={13} />
                  </Act>
                  <Act label="Right hold" onClick={() => panelAction("right-press")} disabled={actOff} active={snap.buttons.right}>
                    <Pause size={13} />
                  </Act>
                  <Act label="Start drag" onClick={() => panelAction("drag-start")} disabled={actOff} active={snap.buttons.left}>
                    <Hand size={13} />
                  </Act>
                  <Act label="Drop" onClick={() => panelAction("drag-stop")} disabled={actOff || !snap.buttons.left}>
                    <Square size={11} />
                  </Act>
                  <Act label="Scroll up" onClick={() => panelAction("scroll-up")} disabled={actOff}>
                    <ArrowUp size={13} />
                  </Act>
                  <Act label="Scroll down" onClick={() => panelAction("scroll-down")} disabled={actOff}>
                    <ArrowDown size={13} />
                  </Act>
                </div>
                <div className="hf-hint">
                  These buttons press the real Windows mouse at the arrow position. They need hands-free on. Ctrl + Alt + X
                  releases every button from any window.
                </div>
              </div>

              {snap.confirm && (
                <div className="hf-confirm" role="alert">
                  <AlertTriangle size={15} />
                  <div>
                    <strong>{snap.confirm.label}</strong>
                    <p>{snap.confirm.question}</p>
                    <div className="hf-confirm-actions">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          const phrase = snap.confirm?.phrase || "";
                          dismissConfirm();
                          void runAutomation(phrase);
                        }}
                      >
                        Yes, send to Victor
                      </Button>
                      <Button variant="ghost" size="sm" onClick={dismissConfirm}>
                        No
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {snap.notice && <div className="hf-note">{snap.notice}</div>}
              {snap.error && <div className="hf-error">{snap.error}</div>}

              <div className="hf-actions">
                <Button
                  variant={snap.frozen ? "primary" : "soft"}
                  size="sm"
                  disabled={!snap.enabled || snap.paused}
                  onClick={() => (snap.frozen ? resumePointer() : freezePointer())}
                >
                  {snap.frozen ? <Play size={13} /> : <Pause size={13} />}
                  {snap.frozen ? "Resume" : "Freeze"}
                </Button>
                <Button variant="soft" size="sm" onClick={() => void checkDevices()} title="Check camera and microphone again">
                  <RotateCcw size={13} /> Check devices
                </Button>
                <Button variant="danger" size="sm" onClick={() => { void emergencyStop("user"); toast("Hands-free stopped. Nothing can move the pointer.", "warn"); }}>
                  <Square size={12} fill="currentColor" /> Stop
                </Button>
              </div>
              <div className="hf-hint">
                Pinch to click · two quick pinches to double click · pinch and hold to drag · thumb for a right click · fist
                for 1 second freezes · open palm for 1 second resumes · two fingers scroll. Press Stop for an emergency stop,
                or press Ctrl + Alt + X from any window.
              </div>

              <button className="hf-advanced-toggle" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}>
                <Sliders size={14} /> Advanced settings
                <ChevronDown size={14} className={advanced ? "up" : ""} />
              </button>

              {advanced && (
                <div className="hf-advanced">
                  <div className="hf-field">
                    <span className="hf-label">Engine mode</span>
                    <div className="hf-seg">
                      {(["both", "voice", "gesture"] as const).map((mode) => (
                        <button
                          key={mode}
                          className={snap.mode === mode ? "on" : ""}
                          onClick={() => setSettings({ mode })}
                          aria-pressed={snap.mode === mode}
                        >
                          {MODE_LABEL[mode]}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="hf-field">
                    <span className="hf-label">
                      Sensitivity <b>{snap.settings.sensitivity.toFixed(1)}×</b>
                    </span>
                    <input
                      type="range"
                      min={0.4}
                      max={2.2}
                      step={0.1}
                      value={snap.settings.sensitivity}
                      onChange={(e) => setSettings({ sensitivity: Number(e.target.value) })}
                    />
                  </label>

                  <label className="hf-field">
                    <span className="hf-label">
                      Cursor smoothing <b>{Math.round(snap.settings.smoothing * 100)}%</b>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={0.9}
                      step={0.05}
                      value={snap.settings.smoothing}
                      onChange={(e) => setSettings({ smoothing: Number(e.target.value) })}
                    />
                  </label>

                  <label className="hf-field">
                    <span className="hf-label">
                      Speech confidence <b>{Math.round(snap.settings.speechConfidence * 100)}%</b>
                    </span>
                    <input
                      type="range"
                      min={0.3}
                      max={0.95}
                      step={0.05}
                      value={snap.settings.speechConfidence}
                      onChange={(e) => setSettings({ speechConfidence: Number(e.target.value) })}
                    />
                  </label>

                  <label className="hf-field">
                    <span className="hf-label">
                      Click threshold <b>{snap.settings.clickCooldownMs} ms</b>
                    </span>
                    <input
                      type="range"
                      min={150}
                      max={1200}
                      step={50}
                      value={snap.settings.clickCooldownMs}
                      onChange={(e) => setSettings({ clickCooldownMs: Number(e.target.value) })}
                    />
                  </label>

                  <label className="hf-field">
                    <span className="hf-label">
                      Hold duration <b>{snap.settings.dragHoldMs} ms</b>
                    </span>
                    <input
                      type="range"
                      min={150}
                      max={900}
                      step={20}
                      value={snap.settings.dragHoldMs}
                      onChange={(e) => setSettings({ dragHoldMs: Number(e.target.value) })}
                    />
                  </label>

                  <label className="hf-field">
                    <span className="hf-label">
                      Pinch threshold <b>{Math.round(snap.settings.pinchOn * 100)}%</b>
                    </span>
                    <input
                      type="range"
                      min={0.2}
                      max={0.55}
                      step={0.01}
                      value={snap.settings.pinchOn}
                      onChange={(e) => {
                        const on = Number(e.target.value);
                        setSettings({ pinchOn: on, pinchOff: Math.min(0.9, on + 0.2) });
                      }}
                    />
                  </label>

                  <label className="hf-field">
                    <span className="hf-label">Right click gesture</span>
                    <select
                      className="hf-select"
                      value={snap.settings.gestureRightClick}
                      onChange={(e) => setSettings({ gestureRightClick: e.target.value })}
                    >
                      {MAPPABLE.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="hf-field">
                    <span className="hf-label">Scroll gesture</span>
                    <select
                      className="hf-select"
                      value={snap.settings.gestureScroll}
                      onChange={(e) => setSettings({ gestureScroll: e.target.value })}
                    >
                      {MAPPABLE.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="hf-calib">
                    <div>
                      <span className="hf-label">Hand reach</span>
                      <small>
                        {snap.calibrating
                          ? `Sweep your index finger around the frame… ${snap.calibrationLeft}s`
                          : "Calibrate so a small hand move reaches every screen edge."}
                      </small>
                    </div>
                    <Button
                      variant="soft"
                      size="sm"
                      disabled={!snap.enabled || snap.calibrating}
                      onClick={() => startCalibration(6)}
                    >
                      <Target size={13} /> {snap.calibrating ? "Measuring…" : "Calibrate"}
                    </Button>
                  </div>

                  <div className="hf-hint">
                    {snap.screen
                      ? `Screen ${snap.screen.width} × ${snap.screen.height} at ${snap.screen.scale}× scale.`
                      : "The Windows app reports the screen size here."}
                  </div>

                  <div className="hf-calib">
                    <div>
                      <span className="hf-label">Restore defaults</span>
                      <small>Put every setting back to the value a new install uses.</small>
                    </div>
                    <Button variant="soft" size="sm" onClick={resetSettings}>
                      <RotateCcw size={13} /> Defaults
                    </Button>
                  </div>

                  <div className="hf-dev">
                    <label className="hf-dev-toggle">
                      <input
                        type="checkbox"
                        checked={snap.sim.on}
                        onChange={(e) => void setSim(e.target.checked, devPose)}
                      />
                      <span>
                        <strong>Developer: test feed</strong>
                        <small>
                          {snap.sim.on
                            ? "Fake hand frames move the arrow. No camera is used."
                            : "Feed fake hand frames to the engine, without a camera."}
                        </small>
                      </span>
                    </label>
                    {snap.sim.on && (
                      <div className="hf-seg hf-dev-poses">
                        {SIM_POSES.map((pose) => (
                          <button
                            key={pose}
                            className={snap.sim.pose === pose ? "on" : ""}
                            onClick={() => {
                              setDevPose(pose);
                              void setSim(true, pose);
                            }}
                            aria-pressed={snap.sim.pose === pose}
                          >
                            {SIM_LABEL[pose]}
                          </button>
                        ))}
                      </div>
                    )}
                    {snap.sim.on && <div className="hf-hint">Pick Pinch, wait, then Point, to fire one click.</div>}
                  </div>
                </div>
              )}

              <div className="hf-commands">
                <span className="hf-label">Say it short</span>
                {QUICK_COMMANDS.map(([command, meaning]) => (
                  <div key={command} className="hf-command-row">
                    <span>{command}</span>
                    <span>{meaning}</span>
                  </div>
                ))}
                <div className="hf-command-row">
                  <span>“move left 200” · “go to top right corner”</span>
                  <span>nudge or jump</span>
                </div>
              </div>
            </div>

            <div className="hf-foot">
              <ShieldCheck size={13} />
              <span>
                Frames and speech stay on this PC. The arrow moves through the typed pointer bridge, never through a shell command.
              </span>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  );
}
