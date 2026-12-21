import { useEffect, useMemo, useState } from "react";
import {
  AppWindow,
  ArrowRight,
  CheckCircle2,
  CircleSlash,
  Cpu,
  FolderPlus,
  Keyboard,
  Loader2,
  Mail,
  Mic,
  MicOff,
  MonitorSmartphone,
  PlayCircle,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Terminal,
  Video,
  XCircle,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, Empty, PageHeader, timeAgo } from "../components/UI";
import { dictationSupported, languageCode, startDictation } from "../lib/voice";
import type { SkillInfo } from "../lib/types";

const LEVEL_COPY: Record<string, { label: string; tone: "teal" | "sun" | "coral" }> = {
  safe: { label: "runs at once", tone: "teal" },
  sensitive: { label: "needs a yes", tone: "sun" },
  high: { label: "yes + APPROVE", tone: "coral" },
};

const SKILL_ICONS: Record<string, typeof AppWindow> = {
  open_app: AppWindow,
  open_website: MonitorSmartphone,
  search_web: Sparkles,
  play_media: PlayCircle,
  open_file: FolderPlus,
  create_folder: FolderPlus,
  create_note: Keyboard,
  screenshot: ScanLine,
  trim_video: Video,
  send_email: Mail,
  send_message: Mail,
  type_text: Keyboard,
  press_keys: Keyboard,
  delete_file: CircleSlash,
  upload_file: ArrowRight,
};

const GROUPS: { id: string; label: string; skills: string[] }[] = [
  { id: "open", label: "Open and play", skills: ["open_website", "open_app", "play_media", "open_file", "find_file", "browser_open"] },
  { id: "files", label: "Files and work", skills: ["create_folder", "create_note", "upload_file", "trim_video", "delete_file"] },
  { id: "control", label: "System and input", skills: ["volume", "media_control", "set_theme", "open_settings", "type_text", "press_keys", "lock_pc", "screenshot"] },
  { id: "people", label: "People", skills: ["send_email", "send_message"] },
];

function SkillRow({ skill }: { skill: SkillInfo }) {
  const Icon = SKILL_ICONS[skill.id] || Sparkles;
  const level = LEVEL_COPY[skill.level] || LEVEL_COPY.safe;
  return (
    <div className="skill-row">
      <span className={`skill-icon ${skill.level}`}>
        <Icon size={14} />
      </span>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="skill-name">{skill.title}</div>
        <div className="skill-example">“{skill.examples[0]}”</div>
      </div>
      <span className={`level-tag ${skill.level}`}>{level.label}</span>
    </div>
  );
}

export function Automation() {
  const { runAutomation, automation, skills, systemCheck, refreshSystem, data, toast, autoRequests, approveAuto, denyAuto } = useApp();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const [filter, setFilter] = useState<string>("all");

  useEffect(() => {
    void refreshSystem();
  }, [refreshSystem]);

  const suggestions = useMemo(
    () =>
      (skills.length ? skills : []).slice(0, 4).map((skill) => skill.examples[0]).filter(Boolean),
    [skills],
  );

  const send = async (value?: string) => {
    const clean = (value ?? text).trim();
    if (!clean || busy) return;
    setBusy(true);
    setText("");
    try {
      const res = await runAutomation(clean);
      setLast({ ok: res.status === "done", text: res.reply });
    } finally {
      setBusy(false);
    }
  };

  const listen = async () => {
    if (listening) return;
    if (!dictationSupported()) {
      toast("Microphone recording is not available here.", "warn");
      return;
    }
    setListening(true);
    await startDictation(
      {
        // Local speech-to-text only: fill the box. The user presses the button.
        onFinal: (value) => {
          setListening(false);
          setText((prev) => {
            const base = prev.trimEnd();
            return base ? `${base} ${value}` : value;
          });
        },
        onError: (message) => {
          setListening(false);
          toast(message, "error");
        },
      },
      languageCode(data?.profile?.prefs?.language),
    );
    setListening(false);
  };

  const rows = (automation || []).filter((row) => (filter === "all" ? true : row.level === filter));

  return (
    <>
      <PageHeader
        eyebrow="System control"
        title="Say it. Victor does it."
        lead="Opening apps and sites, finding files, editing a video, writing a message — by voice or by text. Safe work runs at once. Anything that sends, changes or deletes waits for your yes."
        actions={
          <div className="row wrap" style={{ gap: 8 }}>
            <Chip tone="teal">{skills.filter((s) => s.level === "safe").length} run at once</Chip>
            <Chip tone="sun">{skills.filter((s) => s.level !== "safe").length} need a yes</Chip>
            <Chip tone="coral">blocked by design</Chip>
          </div>
        }
      />

      {autoRequests.length > 0 && (
        <Card className="pending-card">
          <div className="row">
            <span className="stat-icon sun">!</span>
            <div>
              <div className="card-title">Waiting for your yes</div>
              <div className="card-sub">Nothing runs until you approve it. Every request is logged.</div>
            </div>
          </div>
          <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
            {autoRequests.map((request) => (
              <div key={request.id} className="pending-row">
                <div className="grow">
                  <div style={{ fontSize: 13, fontWeight: 700 }}>{request.title}</div>
                  <div className="hint">{request.detail}</div>
                </div>
                {request.needsWord && <Chip tone="coral">needs APPROVE</Chip>}
                <Button variant="ghost" size="sm" onClick={() => void denyAuto(request.id)}>
                  Deny
                </Button>
                <Button variant="primary" size="sm" onClick={() => void approveAuto(request.id, "APPROVE")}>
                  Approve
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="grid" style={{ gridTemplateColumns: "1.45fr 1fr", gap: 18 }}>
        <Card className="console-card" accent="orange">
          <div className="row">
            <div>
              <div className="card-title">
                <Terminal size={15} color="var(--orange)" /> Command console
              </div>
              <div className="card-sub">Speak naturally, or type. One sentence is enough.</div>
            </div>
            <div className="spacer" />
            <Chip tone={busy ? "sun" : "teal"}>{busy ? "working" : "ready"}</Chip>
          </div>

          <div className="console-input">
            <button className={`mic-btn ${listening ? "live" : ""}`} onClick={() => void listen()} aria-label="Speak a command">
              {listening ? <MicOff size={18} /> : <Mic size={18} />}
            </button>
            <input
              className="input"
              placeholder="Open Spotify · play my holiday video · trim 10 seconds off the clip"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void send();
              }}
              disabled={busy}
            />
            <Button variant="primary" onClick={() => void send()} disabled={busy || !text.trim()}>
              {busy ? <Loader2 size={15} className="spin" /> : <ArrowRight size={15} />} Run
            </Button>
          </div>

          <div className="console-suggest">
            {suggestions.map((example) => (
              <button key={example} className="suggest" onClick={() => void send(example)} disabled={busy}>
                {example}
              </button>
            ))}
          </div>

          {last && (
            <div className={`console-result ${last.ok ? "ok" : "fail"}`}>
              {last.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
              <span>{last.text}</span>
            </div>
          )}

          <div className="row" style={{ marginTop: 18 }}>
            <div className="card-title" style={{ margin: 0 }}>Recent actions</div>
            <div className="spacer" />
            <div className="segmented">
              {[
                { id: "all", label: "All" },
                { id: "safe", label: "Safe" },
                { id: "sensitive", label: "Asked" },
              ].map((tab) => (
                <button key={tab.id} className={filter === tab.id ? "active" : ""} onClick={() => setFilter(tab.id)}>
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="log">
            {rows.length === 0 && <Empty>Nothing yet. Say a command above and it will appear here.</Empty>}
            {rows.slice(0, 12).map((row) => (
              <div key={row.id} className="log-row">
                <span className={`log-dot ${row.status}`} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="log-title">{row.title}</div>
                  <div className="log-detail">{row.detail || "—"}</div>
                </div>
                <span className={`level-tag ${row.level}`}>{row.level}</span>
                <span className="log-time">{row.ms} ms · {timeAgo(row.ts)}</span>
              </div>
            ))}
          </div>
        </Card>

        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <Card>
            <div className="card-title">
              <Cpu size={15} color="var(--violet)" /> This PC
            </div>
            <div className="card-sub">Victor checks these before it promises an action.</div>
            <div className="check-list">
              <div className="check-row">
                <span>PowerShell</span>
                <strong>{systemCheck?.powershell || "checking…"}</strong>
              </div>
              <div className="check-row">
                <span>Apps in the Start menu</span>
                <strong>{systemCheck ? systemCheck.startApps : "…"}</strong>
              </div>
              <div className="check-row">
                <span>Video editor</span>
                <strong>{systemCheck?.ffmpeg ? "ready (FFmpeg)" : "…"}</strong>
              </div>
              <div className="check-row">
                <span>Victor browser</span>
                <strong>{systemCheck?.browser.open ? "open" : "closed"}</strong>
              </div>
              <div className="check-row">
                <span>Your folders</span>
                <strong>{systemCheck ? `${systemCheck.folders} found` : "…"}</strong>
              </div>
            </div>
            <Button variant="ghost" size="sm" style={{ marginTop: 12 }} onClick={() => void refreshSystem()}>
              Check again
            </Button>
          </Card>

          <Card>
            <div className="card-title">
              <ShieldCheck size={15} color="var(--teal)" /> How Victor decides
            </div>
            <div className="level-list">
              <div className="level-row">
                <span className="level-tag safe">safe</span>
                <div>Open apps, sites and files, make folders, screenshots. No question asked.</div>
              </div>
              <div className="level-row">
                <span className="level-tag sensitive">asked</span>
                <div>Sending, uploading, typing, settings and video edits wait for your yes.</div>
              </div>
              <div className="level-row">
                <span className="level-tag high">high</span>
                <div>Deleting needs your yes and the typed word APPROVE. Files go to the Recycle Bin.</div>
              </div>
              <div className="level-row">
                <span className="level-tag blocked">blocked</span>
                <div>Passwords, payments, antivirus and admin prompts are closed. Victor says no.</div>
              </div>
            </div>
          </Card>
        </div>
      </div>

      <Card>
        <div className="row">
          <div>
            <div className="card-title">Skill library</div>
            <div className="card-sub">Each row is one fixed, tested action. New powers come as new skills, never as loose scripts.</div>
          </div>
          <div className="spacer" />
          <Chip tone="violet">{skills.length} skills</Chip>
        </div>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 18, marginTop: 16 }}>
          {GROUPS.map((group) => {
            const items = skills.filter((skill) => group.skills.includes(skill.id));
            if (!items.length) return null;
            return (
              <div key={group.id}>
                <div className="group-label">{group.label}</div>
                <div style={{ marginTop: 6 }}>
                  {items.map((skill) => (
                    <SkillRow key={skill.id} skill={skill} />
                  ))}
                </div>
              </div>
            );
          })}
          {!skills.length && <Empty>Connect the desktop app to load the skill list.</Empty>}
        </div>
      </Card>
    </>
  );
}
