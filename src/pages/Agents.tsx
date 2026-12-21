import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { BookOpen, MessageSquareText, Sparkles, Users } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Card, Chip, PageHeader, agentName, timeAgo } from "../components/UI";

export function Agents() {
  const { data, tasks, agentState, navigate, setActiveTaskId } = useApp();
  const agents = data?.agents || [];
  const [filter, setFilter] = useState<string>("all");
  const [taskOnly, setTaskOnly] = useState<string | null>(null);

  const messages = useMemo(() => {
    let list = data?.lounge || [];
    if (filter !== "all") list = list.filter((m) => m.agentId === filter);
    if (taskOnly) list = list.filter((m) => m.taskId === taskOnly);
    return list.slice(0, 80);
  }, [data?.lounge, filter, taskOnly]);

  const activeTasks = tasks.filter((t) => ["running", "planning", "received"].includes(t.status));

  return (
    <>
      <PageHeader
        eyebrow="Agent Lounge"
        title="A team that talks, checks and learns"
        lead="Agents post here while they work. Victor hands over tasks, the Verification agent reports problems, and the Writer answers them."
        actions={<Chip tone="violet"><Users size={12} /> {agents.length} agents</Chip>}
      />

      <div className="grid cols-4">
        {agents.map((agent) => {
          const state = agentState[agent.id] || (tasks.length ? "standby" : "sleeping");
          const count = (data?.lounge || []).filter((m) => m.agentId === agent.id).length;
          return (
            <Card key={agent.id} hover style={{ cursor: "pointer", borderColor: filter === agent.id ? "var(--orange)" : undefined }} onClick={() => setFilter(filter === agent.id ? "all" : agent.id)}>
              <div className="row">
                <div className="stat-icon" style={{ width: 34, height: 34, borderRadius: 11, background: "var(--bg-soft)", color: "var(--orange-deep)" }}>
                  <Sparkles size={15} />
                </div>
                <div>
                  <strong style={{ fontSize: 13 }}>{agent.name}</strong>
                  <div className="hint">{count} messages</div>
                </div>
                <div className="spacer" />
                <span className={`dot ${state}`} style={{ width: 8, height: 8, borderRadius: "50%", background: state === "working" ? "var(--orange)" : state === "standby" ? "var(--teal)" : "var(--violet)" }} />
              </div>
              <div className="card-sub" style={{ marginTop: 8 }}>{agent.role}</div>
            </Card>
          );
        })}
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.5fr 1fr", gap: 18 }}>
        <Card accent="violet">
          <div className="row wrap" style={{ marginBottom: 10 }}>
            <div className="card-title" style={{ margin: 0 }}><MessageSquareText size={15} color="var(--violet)" /> Live conversation</div>
            <div className="spacer" />
            <Chip tone={filter === "all" ? "orange" : ""} onClick={() => setFilter("all")}>All agents</Chip>
            {activeTasks.slice(0, 2).map((t) => (
              <Chip key={t.id} tone={taskOnly === t.id ? "violet" : ""} onClick={() => setTaskOnly(taskOnly === t.id ? null : t.id)}>
                {t.instruction.slice(0, 22)}…
              </Chip>
            ))}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: 520, overflowY: "auto", paddingRight: 4 }}>
            {messages.map((msg) => (
              <motion.div
                key={msg.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                className={`bubble radha ${msg.agentId === "verification" ? "" : ""}`}
                style={{
                  maxWidth: "94%",
                  borderColor: msg.kind === "error" ? "var(--coral)" : msg.kind === "verify" ? "var(--teal)" : undefined,
                }}
              >
                <div className="row" style={{ gap: 6, marginBottom: 3 }}>
                  <strong style={{ fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--orange-deep)" }}>
                    {agentName(agents, msg.agentId)}
                  </strong>
                  <span className="hint">{new Date(msg.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                </div>
                {msg.text}
              </motion.div>
            ))}
            {!messages.length && (
              <div className="empty">
                The lounge is quiet. Start a task and the agents will begin talking.
              </div>
            )}
          </div>
        </Card>

        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Card accent="green">
            <div className="card-title"><BookOpen size={15} color="var(--green)" /> What the team learned</div>
            <div className="card-sub">Saved only after a verified task. You can delete these later.</div>
            <div className="list" style={{ marginTop: 8 }}>
              {(data?.lessons || []).slice(0, 5).map((lesson) => (
                <div key={lesson.id} className="list-row">
                  <div className="grow">
                    <div style={{ fontSize: 12.5 }}>{lesson.text}</div>
                    <div className="sub">{timeAgo(lesson.createdAt)} · {lesson.taskId}</div>
                  </div>
                </div>
              ))}
              {!data?.lessons?.length && <div className="empty">No lessons yet. Finish one task to save the first.</div>}
            </div>
          </Card>

          <Card className="tint">
            <div className="card-title">Running tasks</div>
            <div className="list">
              {activeTasks.map((task) => (
                <div key={task.id} className="list-row">
                  <div className="grow">
                    <div className="title">{task.instruction.slice(0, 46)}…</div>
                    <div className="sub">{task.status}</div>
                  </div>
                  <Chip tone="orange" onClick={() => { setActiveTaskId(task.id); navigate("monitor"); }}>watch</Chip>
                </div>
              ))}
              {!activeTasks.length && (
                <div className="empty">
                  No agent is working. Idle agents stay quiet to save voice and model budget.
                </div>
              )}
            </div>
          </Card>

          <Card className="flat">
            <div className="hint">
              Learning here means saved notes, not retraining the model. A lesson is written only when a task passes verification, and you can delete it from Settings.
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
