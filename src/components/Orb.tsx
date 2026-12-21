import { useEffect, useRef, useState } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import { createOrbScene, type OrbSceneApi } from "../lib/orbScene";
import { orbSignal, type VoiceState } from "../lib/voice";
import { useApp } from "../state/AppContext";
import { ASSISTANT_NAME } from "../lib/branding";

const LABELS: Record<VoiceState, string> = {
  idle: `${ASSISTANT_NAME} standby`,
  activated: `${ASSISTANT_NAME} activated`,
  listening: `${ASSISTANT_NAME} listening`,
  thinking: `${ASSISTANT_NAME} processing`,
  speaking: `${ASSISTANT_NAME} responding`,
  paused: `${ASSISTANT_NAME} paused`,
  offline: `${ASSISTANT_NAME} offline`,
};

export function Orb({
  height,
  onTap,
  label,
  showHud = true,
  className = "",
}: {
  height?: number | string;
  onTap?: () => void;
  label?: string;
  showHud?: boolean;
  className?: string;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<OrbSceneApi | null>(null);
  const [state, setState] = useState<VoiceState>(orbSignal.state);
  const { data } = useApp();

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const scene = createOrbScene(mount);
    sceneRef.current = scene;
    let raf = 0;
    const tick = () => {
      scene.setAmplitude(orbSignal.amplitude);
      if (orbSignal.state !== state) setState(orbSignal.state);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      scene.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.profile?.prefs?.lowGraphics]);

  const statusLabel = label || LABELS[state];

  return (
    <div
      className={`orb-stage ${state} ${className}`}
      data-state={state}
      style={{ height: height ?? "100%" }}
      onClick={onTap}
      role="img"
      aria-label={`${ASSISTANT_NAME} orb: ${statusLabel}`}
    >
      <div ref={mountRef} className="orb-canvas" />
      <div className="orb-frame" />
      <div className={`orb-reactive ${state}`} aria-hidden="true">
        <span className="orb-ring one" />
        <span className="orb-ring two" />
        <span className="orb-wave">
          <i />
          <i />
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
      </div>
      {showHud && (
        <>
          <div className="orb-hud">
            <div className="hud-top">
              <span>{ASSISTANT_NAME.toUpperCase()} // INTELLIGENCE CORE</span>
              <span>v{data?.version || "1.0"}</span>
            </div>
            <div className="hud-bottom">
              <div className={`orb-state ${state}`}>
                <span className="live-dot" />
                {statusLabel}
              </div>
              <span style={{ opacity: 0.55 }}>drag to rotate</span>
            </div>
          </div>
          <div className="orb-controls" onClick={(e) => e.stopPropagation()}>
            <button className="btn" onClick={() => sceneRef.current?.zoomIn()} aria-label="Zoom in">
              <Plus size={14} />
            </button>
            <button className="btn" onClick={() => sceneRef.current?.zoomOut()} aria-label="Zoom out">
              <Minus size={14} />
            </button>
            <button className="btn" onClick={() => sceneRef.current?.resetView()} aria-label="Reset view">
              <Maximize2 size={12} /> reset
            </button>
          </div>
        </>
      )}
    </div>
  );
}
