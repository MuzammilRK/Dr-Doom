import { motion } from "framer-motion";
import {
  Archive,
  BarChart3,
  BookOpen,
  Boxes,
  BrainCircuit,
  Gauge,
  FileStack,
  Home,
  MessageSquareText,
  Mic,
  Music4,
  PlusCircle,
  Settings,
  Smartphone,
  Sparkles,
  TerminalSquare,
  Timer,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import type { Page } from "../lib/types";
import { APP_NAME, APP_TAGLINE, ASSISTANT_NAME } from "../lib/branding";

const MAIN: { page: Page; label: string; icon: typeof Home }[] = [
  { page: "home", label: "Home", icon: Home },
  { page: "new-task", label: "New Task", icon: PlusCircle },
  { page: "monitor", label: "Task Monitor", icon: Timer },
  { page: "intelligence", label: "Victor Intelligence Core", icon: BrainCircuit },
  { page: "reliability", label: "Reliability", icon: Gauge },
  { page: "automation", label: "System Control", icon: TerminalSquare },
  { page: "commands", label: "Commands", icon: Sparkles },
  { page: "voice", label: "Victor Voice Center", icon: Mic },
  { page: "analysis", label: "Analysis", icon: BarChart3 },
];

const WORKSPACE: { page: Page; label: string; icon: typeof Home }[] = [
  { page: "devices", label: "Devices", icon: Smartphone },
  { page: "memory", label: "My Memory", icon: BookOpen },
  { page: "vault", label: "VAULT", icon: Boxes },
  { page: "agents", label: "Dr Doom Agent Center", icon: MessageSquareText },
  { page: "files", label: "Files", icon: FileStack },
  { page: "history", label: "History", icon: Archive },
];

export function Sidebar() {
  const { page, navigate, data, tasks } = useApp();
  const running = tasks.filter((t) => ["running", "planning", "received"].includes(t.status)).length;

  const item = (entry: { page: Page; label: string; icon: typeof Home }) => {
    const Icon = entry.icon;
    return (
      <button
        key={entry.page}
        className={`nav-item ${page === entry.page ? "active" : ""}`}
        onClick={() => navigate(entry.page)}
        title={entry.label}
        aria-current={page === entry.page ? "page" : undefined}
      >
        {page === entry.page && (
          <>
            <motion.span
              layoutId="nav-active-bg"
              className="nav-active-bg"
              aria-hidden="true"
              transition={{ type: "spring", stiffness: 420, damping: 38 }}
            />
            <motion.span
              layoutId="nav-active-bar"
              className="nav-active-bar"
              aria-hidden="true"
              transition={{ type: "spring", stiffness: 420, damping: 38 }}
            />
          </>
        )}
        <span className="nav-ico">
          <Icon size={16} strokeWidth={2.2} />
        </span>
        <span className="label">{entry.label}</span>
        {entry.page === "monitor" && running > 0 && <span className="dot" />}
      </button>
    );
  };

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark" />
        <div className="brand-text">
          <div className="brand-name">{APP_NAME.toUpperCase()}</div>
          <div className="brand-sub">{APP_TAGLINE}</div>
        </div>
      </div>

      <div className="nav-group-label">Command</div>
      <button
        className="nav-item"
        onClick={() => window.dispatchEvent(new CustomEvent("victor:open-dock"))}
        title="Victor Conversation"
      >
        <span className="nav-ico">
          <MessageSquareText size={16} strokeWidth={2.2} />
        </span>
        <span className="label">Victor Conversation</span>
      </button>
      {MAIN.map(item)}
      <div className="nav-group-label">Workspace</div>
      {WORKSPACE.map(item)}
      <div className="nav-group-label">System</div>
      {item({ page: "settings", label: "Dr Doom Settings", icon: Settings })}

      <div className="sidebar-foot">
        <div className="row" style={{ gap: 8, fontSize: 12, fontWeight: 700, color: "var(--ink)" }}>
          <span className="foot-avatar">
            <Sparkles size={13} color="var(--orange)" />
          </span>
          <span className="grow">{data?.user?.name || "Guest"}</span>
          <span className="foot-state" title={`${ASSISTANT_NAME} is ready`} />
        </div>
        <span>{tasks.length} tasks · {data?.files.length || 0} files</span>
        <div className="row" style={{ gap: 6 }}>
          <Music4 size={12} />
          <span>{data?.profile?.prefs?.elevenLabsKey ? "ElevenLabs voice" : "Windows voice"}</span>
        </div>
      </div>
    </aside>
  );
}
