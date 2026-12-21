import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Cloud,
  Command,
  Loader2,
  Mic,
  MicOff,
  MonitorCheck,
  ShieldCheck,
  Sparkles,
  Timer,
  XCircle,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, Empty, PageHeader, timeAgo } from "../components/UI";
import { dictationSupported, languageCode, startDictation } from "../lib/voice";
import { bridge } from "../lib/bridge";
import type { CommandLibrary, CommandPreview, ReminderRow, SkillLevel } from "../lib/types";

type Mode = "dictation" | "command";

const RISK_LABEL: Record<string, { text: string; tone: "teal" | "sun" | "coral" }> = {
  safe: { text: "runs at once", tone: "teal" },
  sensitive: { text: "needs your yes", tone: "sun" },
  high: { text: "yes + APPROVE", tone: "coral" },
  blocked: { text: "refused", tone: "coral" },
};

const STATUS_COPY: Record<string, { text: string; tone: "teal" | "sun" | "coral" | "violet" }> = {
  installed: { text: "installed", tone: "teal" },
  "not-found": { text: "not found", tone: "sun" },
  connected: { text: "connected", tone: "teal" },
  handoff: { text: "handoff", tone: "violet" },
  "not-set-up": { text: "not set up", tone: "sun" },
  expired: { text: "expired", tone: "coral" },
};

function skillLevel(value?: string): SkillLevel | "blocked" {
  return value === "sensitive" || value === "high" || value === "blocked" ? value : "safe";
}

export function Commands() {
  const { data, skills, automation, runAutomation, toast, autoRequests, approveAuto, denyAuto, refreshSystem } = useApp();
  const [mode, setMode] = useState<Mode>("command");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<CommandPreview | null>(null);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [library, setLibrary] = useState<CommandLibrary | null>(null);
  const [reminders, setReminders] = useState<ReminderRow[]>([]);
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);

  const loadReminders = async () => {
    try {
      const res = await bridge().reminders();
      if (res.ok) setReminders(res.rows);
    } catch {
      /* the preview bridge may not answer */
    }
  };

  useEffect(() => {
    void refreshSystem();
    void loadReminders();
    void (async () => {
      try {
        const res = await bridge().commandLibrary();
        if (res.ok) setLibrary(res);
      } catch {
        /* the preview bridge may not answer */
      }
    })();
  }, [refreshSystem]);

  // The preview shows what Victor understood, before anything runs.
  useEffect(() => {
    if (mode !== "command" || !text.trim()) {
      setPreview(null);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      void bridge()
        .commandPreview(text)
        .then((res) => {
          if (alive) setPreview(res);
        })
        .catch(() => {
          if (alive) setPreview(null);
        });
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [text, mode]);

  const listen = async () => {
    if (listening) return;
    if (!dictationSupported()) {
      toast("Microphone recording is not available here.", "warn");
      return;
    }
    setListening(true);
    await startDictation(
      {
        // Dictation fills the box only. Victor never submits it for you.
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

  const run = async () => {
    const clean = text.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      const res = await runAutomation(clean);
      setLast({ ok: res.status === "done", text: res.reply || res.status });
      if (res.status === "done") {
        setText("");
        setPreview(null);
        void loadReminders();
      }
    } finally {
      setBusy(false);
    }
  };

  const grouped = useMemo(() => {
    const rows = library?.skills?.length ? library.skills : skills;
    const groups: { id: string; label: string; ids: string[] }[] = [
      { id: "desktop", label: "Desktop and apps", ids: ["open_app", "focus_app", "window_control", "open_folder", "screenshot", "volume", "media_control", "lock_pc", "open_settings"] },
      { id: "people", label: "Messages and mail", ids: ["send_message", "send_email"] },
      { id: "time", label: "Reminders", ids: ["create_reminder", "list_reminders"] },
      { id: "files", label: "Files", ids: ["find_file", "latest_file", "open_file", "create_note", "create_folder"] },
      { id: "web", label: "Web", ids: ["search_web", "open_website"] },
    ];
    return groups
      .map((group) => ({ ...group, skills: rows.filter((skill) => group.ids.includes(skill.id)) }))
      .filter((group) => group.skills.length > 0);
  }, [library, skills]);

  const risk = preview?.understood ? skillLevel(preview.risk) : null;
  const registeredApps = library?.apps?.apps || [];
  const connectors = library?.apps?.connectors || [];

  return (
    <>
      <PageHeader
        eyebrow="Voice and commands"
        title="Say it. Victor checks it first."
        lead="Dictation only writes in the box. Command mode shows what Victor understood, then runs it. Safe work runs at once. Sending, closing and deleting wait for your yes."
        actions={
          <div className="row wrap" style={{ gap: 8 }}>
            <Chip tone="teal">local command engine</Chip>
            <Chip tone="violet">no AI credits used</Chip>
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

      <div className="grid" style={{ gridTemplateColumns: "1.4fr 1fr", gap: 18 }}>
        <Card className="console-card" accent="violet">
          <div className="row">
            <div>
              <div className="card-title">
                <Command size={15} color="var(--violet)" /> Voice input
              </div>
              <div className="card-sub">Speak or type. Both use the same command engine.</div>
            </div>
            <div className="spacer" />
            <div className="segmented">
              <button className={mode === "dictation" ? "active" : ""} onClick={() => setMode("dictation")}>
                Dictation
              </button>
              <button className={mode === "command" ? "active" : ""} onClick={() => setMode("command")}>
                Command
              </button>
            </div>
          </div>

          <div className="console-input" style={{ marginTop: 14 }}>
            <button className={`mic-btn ${listening ? "live" : ""}`} onClick={() => void listen()} aria-label="Speak">
              {listening ? <MicOff size={18} /> : <Mic size={18} />}
            </button>
            <input
              className="input"
              placeholder={
                mode === "dictation"
                  ? "Speak and Victor writes it here. Nothing is sent."
                  : "Open Chrome · switch to VS Code · remind me to call Mom at 7 PM"
              }
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && mode === "command") void run();
              }}
              disabled={busy}
            />
            <Button variant="primary" onClick={() => void run()} disabled={busy || !text.trim()}>
              {busy ? <Loader2 size={15} className="spin" /> : <ArrowRight size={15} />} Run
            </Button>
          </div>

          <div className="hint" style={{ marginTop: 8 }}>
            {mode === "dictation"
              ? "Local speech only. The text stays in the box until you press Run or copy it."
              : "Command mode reads your sentence with local rules. No AI credit is used."}
          </div>

          {mode === "command" && preview && (
            <div className={`console-result ${preview.understood ? "" : "fail"}`} style={{ marginTop: 12 }}>
              {preview.understood ? <Sparkles size={15} /> : <XCircle size={15} />}
              <span>
                {preview.understood ? (
                  <>
                    <strong>{preview.title}</strong> · {preview.detail}
                    {risk && (
                      <>
                        {" "}
                        · <Chip tone={RISK_LABEL[risk].tone}>{RISK_LABEL[risk].text}</Chip>
                      </>
                    )}
                  </>
                ) : (
                  preview.hint || preview.error || "I did not understand that sentence."
                )}
              </span>
            </div>
          )}

          {last && (
            <div className={`console-result ${last.ok ? "ok" : "fail"}`} style={{ marginTop: 10 }}>
              {last.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
              <span>{last.text}</span>
            </div>
          )}

          <div className="row" style={{ marginTop: 18 }}>
            <div className="card-title" style={{ margin: 0 }}>Recent commands</div>
            <div className="spacer" />
            <Chip>{automation.length} logged</Chip>
          </div>
          <div className="log">
            {automation.length === 0 && <Empty>Nothing yet. Say a command above.</Empty>}
            {automation.slice(0, 10).map((row) => (
              <div key={row.id} className="log-row">
                <span className={`log-dot ${row.status}`} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="log-title">{row.title}</div>
                  <div className="log-detail">{row.detail || "—"}</div>
                </div>
                <span className={`level-tag ${row.level}`}>{row.level}</span>
                <span className="log-time">{timeAgo(row.ts)}</span>
              </div>
            ))}
          </div>
        </Card>

        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <Card>
            <div className="card-title">
              <Timer size={15} color="var(--teal)" /> Reminders
            </div>
            <div className="card-sub">Saved on this PC. Victor announces them while the app is open.</div>
            <div className="check-list" style={{ marginTop: 10 }}>
              {reminders.filter((row) => !row.done).length === 0 && <Empty>No reminders.</Empty>}
              {reminders
                .filter((row) => !row.done)
                .slice(0, 6)
                .map((row) => (
                  <div key={row.id} className="check-row">
                    <span>{row.text}</span>
                    <strong>{new Date(row.dueAt).toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "short" })}</strong>
                  </div>
                ))}
            </div>
          </Card>

          <Card>
            <div className="card-title">
              <MonitorCheck size={15} color="var(--violet)" /> Apps on this PC
            </div>
            <div className="card-sub">From the Windows Start menu. Victor uses this list to open the right app.</div>
            <div className="check-list" style={{ marginTop: 10 }}>
              {registeredApps.length === 0 && <Empty>Connecting to the Start menu…</Empty>}
              {registeredApps.slice(0, 8).map((app) => {
                const copy = STATUS_COPY[app.status] || STATUS_COPY["not-found"];
                return (
                  <div key={app.id} className="check-row">
                    <span>{app.title}</span>
                    <Chip tone={copy.tone}>{copy.text}</Chip>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card>
            <div className="card-title">
              <Cloud size={15} color="var(--orange)" /> Outside services
            </div>
            <div className="card-sub">A service shows as connected only after a real sign-in.</div>
            <div className="check-list" style={{ marginTop: 10 }}>
              {connectors.map((connector) => {
                const copy = STATUS_COPY[connector.status] || STATUS_COPY["not-set-up"];
                return (
                  <div key={connector.id} className="check-row" title={connector.note}>
                    <span>{connector.title}</span>
                    <Chip tone={copy.tone}>{copy.text}</Chip>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      </div>

      <Card>
        <div className="row">
          <div>
            <div className="card-title">
              <ShieldCheck size={15} color="var(--teal)" /> Command library
            </div>
            <div className="card-sub">Every command runs through the same permission rules. Nothing loose runs on your PC.</div>
          </div>
          <div className="spacer" />
          <Chip tone="violet">{skills.length} commands</Chip>
        </div>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 18, marginTop: 16 }}>
          {grouped.map((group) => (
            <div key={group.id}>
              <div className="group-label">{group.label}</div>
              <div style={{ marginTop: 6 }}>
                {group.skills.map((skill) => (
                  <div key={skill.id} className="skill-row">
                    <span className={`skill-icon ${skill.level}`}>
                      <Sparkles size={14} />
                    </span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="skill-name">{skill.title}</div>
                      <div className="skill-example">“{skill.examples[0]}”</div>
                    </div>
                    <span className={`level-tag ${skill.level}`}>{RISK_LABEL[skill.level]?.text || skill.level}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Card>
    </>
  );
}
