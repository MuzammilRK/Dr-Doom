import { useState } from "react";
import type { ReactElement } from "react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "framer-motion";
import { Maximize2, Minus, Moon, Square, Sun, X } from "lucide-react";
import { useApp } from "./state/AppContext";
import { Sidebar } from "./components/Sidebar";
import { RadhaDock } from "./components/RadhaDock";
import { CameraLayer } from "./components/CameraPanel";
import { HandsFreeLayer } from "./components/HandsFreePanel";
import { ApprovalModal, AutoApprovalModal, Toasts } from "./components/UI";
import { Login } from "./pages/Login";
import { Survey } from "./pages/Survey";
import { Home } from "./pages/Home";
import { NewTask } from "./pages/NewTask";
import { Monitor } from "./pages/Monitor";
import { Intelligence } from "./pages/Intelligence";
import { Reliability } from "./pages/Reliability";
import { Automation } from "./pages/Automation";
import { Commands } from "./pages/Commands";
import { Voice } from "./pages/Voice";
import { Analysis } from "./pages/Analysis";
import { VaultPage } from "./pages/VaultPage";
import { Agents } from "./pages/Agents";
import { Files } from "./pages/Files";
import { History } from "./pages/History";
import { Memory } from "./pages/Memory";
import { Devices } from "./pages/Devices";
import { Settings } from "./pages/Settings";
import type { Page } from "./lib/types";

const TITLES: Record<Page, { title: string; sub: string }> = {
  home: { title: "Command Center", sub: "Your assistant is awake" },
  "new-task": { title: "New Task", sub: "Tell Victor what you need" },
  monitor: { title: "Task Monitor", sub: "Live agent activity" },
  intelligence: { title: "Victor Intelligence Core", sub: "Understanding, checks and corrections" },
  reliability: { title: "Reliability", sub: "Measured task and gesture numbers" },
  automation: { title: "System Control", sub: "Voice controlled actions on this PC" },
  commands: { title: "Commands", sub: "One engine for voice and typed commands" },
  voice: { title: "Victor Voice Center", sub: "Voice focus, noise suppression and speech quality" },
  analysis: { title: "Analysis", sub: "Your track record in numbers" },
  vault: { title: "The VAULT", sub: "All agents, one living space" },
  agents: { title: "Agent Lounge", sub: "How the team talks and learns" },
  files: { title: "Files", sub: "Everything Victor made for you" },
  history: { title: "History", sub: "Every action, written down" },
  memory: { title: "My Memory", sub: "Approved facts, writing style and sources" },
  devices: { title: "Devices", sub: "Paired Android companion and remote tasks" },
  settings: { title: "Settings", sub: "Voice, theme, safety and data" },
};

function Splash() {
  return (
    <div
      style={{
        height: "100vh",
        display: "grid",
        placeItems: "center",
        background: "radial-gradient(circle at 50% 45%, #ffffff, #f7f8fa 65%, #fdeedd 100%)",
        color: "var(--ink)",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 18 }}>
        <div className="brand-mark" style={{ width: 76, height: 76, borderRadius: 24 }} />
        <div style={{ letterSpacing: "0.42em", fontSize: 13, opacity: 0.8, fontWeight: 700 }}>DR DOOM</div>
        <div className="typing-dots" style={{ color: "var(--orange)" }}>
          <span />
          <span />
          <span />
        </div>
      </div>
    </div>
  );
}

function TopBar() {
  const { page, data, savePrefs, stopEverything, toast } = useApp();
  const theme = data?.profile?.prefs?.theme || "light";
  const meta = TITLES[page];
  return (
    <header className="topbar">
      <div className="topbar-title">
        <strong>{meta.title}</strong>
        <span className="topbar-sub">
          <span className="core-live" aria-hidden="true" />
          {meta.sub}
        </span>
      </div>
      <div className="topbar-spacer" />
      <button
        className="stop-btn"
        title="Stop every running task and the camera"
        onClick={() => {
          stopEverything();
          toast("Victor stopped everything.", "warn");
        }}
      >
        <Square size={12} fill="currentColor" /> Stop
      </button>
      <button
        className="win-btn"
        title={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
        onClick={() => savePrefs({ theme: theme === "light" ? "dark" : "light" })}
      >
        {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
      </button>
      <div className="user-pill">
        <span className="badge-dot" style={{ background: "var(--teal)" }} />
        <span>{data?.user?.name || "Guest"}</span>
      </div>
      <div className="win-controls">
        <button className="win-btn" onClick={() => window.radha.minimize()} aria-label="Minimize">
          <Minus size={15} />
        </button>
        <button className="win-btn" onClick={() => window.radha.maximize()} aria-label="Maximize">
          <Maximize2 size={13} />
        </button>
        <button className="win-btn close" onClick={() => window.radha.close()} aria-label="Close">
          <X size={15} />
        </button>
      </div>
    </header>
  );
}

const PAGE_MAP: Record<Page, () => ReactElement | null> = {
  home: Home,
  "new-task": NewTask,
  monitor: Monitor,
  intelligence: Intelligence,
  reliability: Reliability,
  automation: Automation,
  commands: Commands,
  voice: Voice,
  analysis: Analysis,
  vault: VaultPage,
  agents: Agents,
  files: Files,
  history: History,
  memory: Memory,
  devices: Devices,
  settings: Settings,
};

export default function App() {
  const { ready, data, page } = useApp();
  const [dockOpen, setDockOpen] = useState(false);
  const prefersReduced = useReducedMotion();
  const reduced = prefersReduced || !!data?.profile?.prefs?.reduceMotion;

  if (!ready) return <Splash />;
  if (!data?.user) return <Login />;
  if (!data.profile?.survey?.completedAt) return <Survey />;

  const PageComponent = PAGE_MAP[page];

  return (
    <MotionConfig reducedMotion={reduced ? "always" : "user"}>
      <div className="app-shell">
        <a href="#main" className="skip-link">Skip to content</a>
        <Sidebar />
        <div className="main-col">
          <TopBar />
          <main className="page-scroll" id="main">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={page}
                className="page"
                initial={{ opacity: 0, y: reduced ? 0 : 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reduced ? 0 : -7 }}
                transition={{ duration: reduced ? 0 : 0.21, ease: [0.22, 1, 0.36, 1] }}
              >
                <PageComponent />
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
        <CameraLayer />
        <HandsFreeLayer />
        <RadhaDock open={dockOpen} setOpen={setDockOpen} />
        <Toasts />
        <ApprovalModal />
        <AutoApprovalModal />
      </div>
    </MotionConfig>
  );
}
