import { useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, CheckCircle2, Clock3, FileText, Mic, Sparkles, Zap } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Orb } from "../components/Orb";
import { Button, Card, Chip, agentName, timeAgo } from "../components/UI";
import { speak } from "../lib/voice";

export function Home() {
  const { data, tasks, navigate, activeTask, setActiveTaskId, setDraftInstruction, agentState, toast } = useApp();
  const [talking, setTalking] = useState(false);
  const prefs = data?.profile?.prefs;
  const survey = data?.profile?.survey;
  const name = prefs?.callMe || data?.user?.name || "friend";
  const completed = tasks.filter((t) => t.status === "completed").length;
  const running = tasks.filter((t) => ["running", "planning", "received"].includes(t.status)).length;
  const failures = tasks.reduce((sum, t) => sum + (t.recovery || 0), 0);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  const speakIntro = async () => {
    setTalking(true);
    const line = `${greeting}, ${name}. I am Victor. You have ${running} task${
      running === 1 ? "" : "s"
    } running and ${completed} finished. Tell me what to do, or press the microphone in my chat panel.`;
    await speak(line, {
      voiceId: prefs?.voiceId,
      speed: prefs?.voiceSpeed,
      onFallback: (info) => toast(info?.message || "Using an offline Windows voice.", "warn"),
    });
    setTalking(false);
  };

  const shortcuts = [
    { label: "Summarize a PDF", text: "Read the uploaded PDF and summarize its key points in a short report." },
    { label: "Report + slides", text: "Read the uploaded files, write a detailed report and build a presentation from it." },
    { label: "Question set", text: "Read the uploaded PDF and create 10 questions with detailed answers and sources." },
    { label: "Search the web", text: "Search the web for the latest information about this topic and summarize it with sources." },
  ];

  return (
    <>
      <div className="greeting">
        <div>
          <div className="eyebrow">Victor core · {new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</div>
          <h1 style={{ marginTop: 6 }}>
            {greeting}, <em>{name}</em>.
          </h1>
          <p className="page-lead" style={{ marginTop: 6 }}>
            {survey?.purpose ? `Set up for ${survey.purpose.toLowerCase()}. ` : ""}
            Your assistant is awake and the agents are on standby.
          </p>
        </div>
        <div className="spacer" />
        <Button variant="primary" size="lg" onClick={speakIntro} loading={talking}>
          <Mic size={17} /> {talking ? "Speaking…" : "Hear Victor"}
        </Button>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.35fr 1fr", gap: 18 }}>
        <motion.div initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.5 }}>
          <Orb onTap={() => navigate("new-task")} />
        </motion.div>

        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Card accent="violet">
            <div className="row">
              <div>
                <div className="card-title"><Sparkles size={15} color="var(--violet)" /> Personalization active</div>
                <div className="card-sub">
                  {prefs?.responseStyle} answers · {prefs?.defaultFormat} output · {prefs?.theme} theme
                </div>
              </div>
              <div className="spacer" />
              <Button variant="ghost" size="sm" onClick={() => navigate("settings")}>Edit</Button>
            </div>
            <div className="row wrap" style={{ marginTop: 12, gap: 6 }}>
              {[survey?.userType, survey?.language, survey?.tone, survey?.learnStyle].filter(Boolean).map((tag) => (
                <Chip key={String(tag)} tone="orange">{String(tag)}</Chip>
              ))}
            </div>
          </Card>

          <div className="grid cols-2" style={{ gap: 12 }}>
            <Card hover style={{ padding: 16 }}>
              <div className="row">
                <div className="stat-icon"><Zap size={18} /></div>
                <div className="stat">
                  <span className="stat-value">{running}</span>
                  <span className="stat-label">Running now</span>
                </div>
              </div>
            </Card>
            <Card hover style={{ padding: 16 }}>
              <div className="row">
                <div className="stat-icon teal"><CheckCircle2 size={18} /></div>
                <div className="stat">
                  <span className="stat-value">{completed}</span>
                  <span className="stat-label">Completed</span>
                </div>
              </div>
            </Card>
            <Card hover style={{ padding: 16 }}>
              <div className="row">
                <div className="stat-icon violet"><FileText size={18} /></div>
                <div className="stat">
                  <span className="stat-value">{data?.files.length || 0}</span>
                  <span className="stat-label">Files made</span>
                </div>
              </div>
            </Card>
            <Card hover style={{ padding: 16 }}>
              <div className="row">
                <div className="stat-icon sun"><Clock3 size={18} /></div>
                <div className="stat">
                  <span className="stat-value">{failures}</span>
                  <span className="stat-label">Recovered steps</span>
                </div>
              </div>
            </Card>
          </div>

          <Card accent="violet">
            <div className="card-title">Agent status</div>
            <div className="highlight-strip" style={{ marginTop: 10 }}>
              {(data?.agents || []).slice(0, 4).map((agent) => {
                const state = agentState[agent.id] || (tasks.length ? "standby" : "sleeping");
                return (
                  <div className="mini-agent" key={agent.id}>
                    <span className={`dot ${state}`} />
                    {agent.name}
                  </div>
                );
              })}
              <button className="mini-agent" style={{ cursor: "pointer", background: "transparent", borderStyle: "dashed" }} onClick={() => navigate("vault")}>
                Open VAULT <ArrowRight size={12} />
              </button>
            </div>
          </Card>
        </div>
      </div>

      <div className="grid cols-2" style={{ gap: 18 }}>
        <Card accent="orange">
          <div className="row">
            <div>
              <div className="card-title">Start in one click</div>
              <div className="card-sub">Each one fills New Task for you.</div>
            </div>
          </div>
          <div className="grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 12 }}>
            {shortcuts.map((s) => (
              <button
                key={s.label}
                className="option"
                onClick={() => {
                  setDraftInstruction(s.text);
                  navigate("new-task");
                }}
              >
                <Sparkles size={15} color="var(--orange)" />
                <span>{s.label}</span>
              </button>
            ))}
          </div>
        </Card>

        <Card accent="green">
          <div className="row">
            <div>
              <div className="card-title">Recent tasks</div>
              <div className="card-sub">Click one to see the plan and outputs.</div>
            </div>
            <div className="spacer" />
            <Button variant="ghost" size="sm" onClick={() => navigate("history")}>History</Button>
          </div>
          <div className="list" style={{ marginTop: 6 }}>
            {tasks.slice(0, 4).map((task) => (
              <div
                key={task.id}
                className="list-row"
                style={{ cursor: "pointer" }}
                onClick={() => {
                  setActiveTaskId(task.id);
                  navigate("monitor");
                }}
              >
                <div className={`file-icon ${task.status === "completed" ? "" : "md"}`}>
                  {task.status === "completed" ? "OK" : task.status === "failed" ? "!" : "…"}
                </div>
                <div className="grow">
                  <div className="title">{task.instruction}</div>
                  <div className="sub">
                    {timeAgo(task.createdAt)} · {task.sourceSummary?.files.length || task.files.length || 0} file(s)
                  </div>
                </div>
                <Chip tone={task.status === "completed" ? "teal" : task.status === "failed" ? "coral" : "orange"}>
                  {task.status}
                </Chip>
              </div>
            ))}
            {!tasks.length && <div className="empty">No tasks yet. Start your first one above.</div>}
          </div>
        </Card>
      </div>

      {activeTask && activeTask.status === "running" && (
        <Card
          className="hover"
          style={{ cursor: "pointer", borderColor: "color-mix(in srgb, var(--orange) 30%, transparent)" }}
          onClick={() => navigate("monitor")}
        >
          <div className="row">
            <span className="badge-dot" style={{ background: "var(--orange)", boxShadow: "0 0 8px var(--orange)" }} />
            <strong style={{ fontSize: 13.5 }}>{agentName(data?.agents || [], activeTask.plan?.steps.find((s) => s.status === "running")?.agentId || "coordinator")}</strong>
            <span className="card-sub">
              {activeTask.plan?.steps.find((s) => s.status === "running")?.title || "Working…"}
            </span>
            <div className="spacer" />
            <Button variant="ghost" size="sm">Watch live <ArrowRight size={13} /></Button>
          </div>
        </Card>
      )}
    </>
  );
}
