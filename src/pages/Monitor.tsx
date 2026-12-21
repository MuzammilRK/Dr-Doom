import { useEffect, useMemo, useRef, useState } from "react";
import confetti from "canvas-confetti";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Circle,
  Download,
  FileCheck2,
  FolderOpen,
  Loader2,
  RotateCcw,
  Square,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, Progress, agentName, timeAgo } from "../components/UI";
import type { Task } from "../lib/types";

function statusIcon(status: string) {
  if (status === "done") return <CheckCircle2 size={14} />;
  if (status === "running") return <Loader2 size={14} className="spin" />;
  if (status === "failed") return <AlertTriangle size={14} />;
  return <Circle size={9} />;
}

export function Monitor() {
  const { data, activeTask, tasks, navigate, setActiveTaskId, toast, agentState } = useApp();
  const seenStatus = useRef<Record<string, string>>({});
  const logRef = useRef<HTMLDivElement>(null);
  const task: Task | null = activeTask;

  const progress = useMemo(() => {
    const steps = task?.plan?.steps || [];
    if (!steps.length) return 0;
    return (steps.filter((s) => s.status === "done").length / steps.length) * 100;
  }, [task]);

  const logs = useMemo(() => {
    if (!task) return [];
    return data?.lounge.filter((m) => m.taskId === task.id).slice(0, 60).reverse() || [];
  }, [data?.lounge, task]);

  // Per-agent status comes from the real plan steps, not from a timer.
  const agentRows = useMemo(() => {
    const steps = task?.plan?.steps || [];
    const ids = Array.from(new Set(steps.map((s) => s.agentId)));
    return ids.map((agentId) => {
      const own = steps.filter((s) => s.agentId === agentId);
      const running = own.find((s) => s.status === "running");
      const failed = own.find((s) => s.status === "failed");
      const waiting = own.find((s) => s.status === "pending");
      if (running) return { agentId, status: "working", stepTitle: running.title };
      if (failed) return { agentId, status: "failed", stepTitle: failed.title };
      if (waiting) return { agentId, status: "waiting", stepTitle: waiting.title };
      return { agentId, status: "done", stepTitle: own[own.length - 1]?.title || "" };
    });
  }, [task]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [logs.length]);

  useEffect(() => {
    if (!task) return;
    const previous = seenStatus.current[task.id];
    seenStatus.current[task.id] = task.status;
    if (task.status === "completed" && previous && previous !== "completed") {
      confetti({
        particleCount: 120,
        spread: 78,
        origin: { y: 0.62 },
        colors: ["#FF7A1A", "#FFC53D", "#12B5A5", "#FF5C6C", "#7C5CFF"],
      });
      toast("Task complete. Files are verified and ready.", "ok");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.status, task?.id]);

  const cancel = async () => {
    if (!task) return;
    await window.radha.cancelTask(task.id);
    toast("Stop sent. No new steps will start.", "warn");
  };

  const openFile = async (path: string) => {
    const res = await window.radha.openFile(path);
    if (!res.ok) toast(res.error || "Could not open the file.", "error");
  };

  if (!task) {
    return (
      <Card style={{ padding: 40, textAlign: "center" }}>
        <div className="stat-icon" style={{ margin: "0 auto 14px", width: 54, height: 54, borderRadius: 18 }}>
          <FileCheck2 size={24} />
        </div>
        <h2>No task is selected</h2>
        <p className="page-lead" style={{ margin: "8px auto 18px" }}>
          Start a task and Victor will show every step here as it happens.
        </p>
        <Button variant="primary" onClick={() => navigate("new-task")}>Create a task</Button>
      </Card>
    );
  }

  const running = ["received", "planning", "running"].includes(task.status);

  return (
    <>
      <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
        <div>
          <div className="eyebrow">Task monitor</div>
          <h1 className="page-title" style={{ marginTop: 4 }}>
            {task.instruction.length > 90 ? task.instruction.slice(0, 87) + "…" : task.instruction}
          </h1>
          <p className="page-lead" style={{ marginTop: 6 }}>
            Started {timeAgo(task.createdAt)}
            {task.files.length ? ` · ${task.files.length} file(s)` : ""}
            {task.sourceSummary ? ` · ${task.sourceSummary.words} words read` : ""}
          </p>
        </div>
        <div className="spacer" />
        <select
          className="select"
          style={{ width: 230 }}
          value={task.id}
          onChange={(e) => setActiveTaskId(e.target.value)}
        >
          {tasks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.status.toUpperCase()} · {t.instruction.slice(0, 42)}
            </option>
          ))}
        </select>
        {running ? (
          <Button variant="danger" onClick={cancel}><Square size={14} /> Stop</Button>
        ) : (
          <Button variant="primary" onClick={() => navigate("new-task")}>New task</Button>
        )}
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.15fr 1fr", gap: 18 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Card accent="orange">
            <div className="row">
              <div className="card-title" style={{ margin: 0 }}>Execution plan</div>
              <div className="spacer" />
              <Chip tone={task.status === "completed" ? "teal" : task.status === "failed" ? "coral" : "orange"}>
                {task.status}
              </Chip>
            </div>
            <div style={{ margin: "12px 0 6px" }}>
              <Progress value={progress} />
            </div>
            <div className="row" style={{ marginBottom: 6 }}>
              <span className="hint">{Math.round(progress)}% · {task.plan?.steps.filter((s) => s.status === "done").length || 0} of {task.plan?.steps.length || 0} steps</span>
              <div className="spacer" />
              {task.recovery > 0 && <Chip tone="sun"><RotateCcw size={12} /> {task.recovery} recovery</Chip>}
            </div>

            <div style={{ marginTop: 6 }}>
              {(task.plan?.steps || []).map((step) => (
                <motion.div
                  key={step.id}
                  layout
                  className={`step ${step.status}`}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                >
                  <div className="step-mark">{step.status === "done" ? <CheckCircle2 size={14} /> : step.status === "running" ? <Loader2 size={13} className="spin" /> : statusIcon(step.status)}</div>
                  <div className="step-body">
                    <div className="step-title">{step.title}</div>
                    <div className="step-detail">{step.detail}</div>
                    <div className="step-meta">
                      <span>{agentName(data?.agents || [], step.agentId)}</span>
                      {step.startedAt && step.endedAt && (
                        <span>{Math.max(1, Math.round((new Date(step.endedAt).getTime() - new Date(step.startedAt).getTime()) / 1000))}s</span>
                      )}
                      {step.status === "running" && <span>working now…</span>}
                    </div>
                  </div>
                </motion.div>
              ))}
              {!task.plan && <div className="empty">Victor is building the plan…</div>}
            </div>
          </Card>

          <Card accent="violet">
            <div className="row">
              <div className="card-title" style={{ margin: 0 }}>Agent feed</div>
              <div className="spacer" />
              <Chip tone="violet">{Object.values(agentState).filter((s) => s === "working").length} working</Chip>
            </div>
            <div className="terminal" ref={logRef} style={{ marginTop: 10 }}>
              {logs.map((m) => (
                <div key={m.id}>
                  <span className="t-time">{new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
                  <span className="t-agent">{m.agentId}</span>
                  <span style={{ color: m.kind === "error" ? "#ff7a88" : m.kind === "verify" ? "#7ed957" : "#e9d6c2" }}>{m.text}</span>
                </div>
              ))}
              {!logs.length && <span style={{ opacity: 0.6 }}>Waiting for the first agent…</span>}
            </div>
          </Card>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Card accent="violet">
            <div className="row">
              <div className="card-title" style={{ margin: 0 }}><Bot size={15} color="var(--violet)" /> Agent activity</div>
              <div className="spacer" />
              <Chip tone="violet">{agentRows.filter((a) => a.status === "working").length} working</Chip>
            </div>
            <div className="list" style={{ marginTop: 6 }}>
              {agentRows.map((row) => (
                <div key={row.agentId} className="list-row agent-row" style={{ padding: "9px 0" }}>
                  <span className={`agent-state ${row.status}`}>
                    {row.status === "working" ? (
                      <Loader2 size={14} className="spin" />
                    ) : row.status === "done" ? (
                      <CheckCircle2 size={14} />
                    ) : row.status === "failed" ? (
                      <AlertTriangle size={14} />
                    ) : (
                      <Circle size={9} />
                    )}
                  </span>
                  <div className="grow">
                    <div className="title">{agentName(data?.agents || [], row.agentId)}</div>
                    <div className="sub">
                      {row.status === "working"
                        ? row.stepTitle
                        : row.status === "failed"
                          ? "Step failed. Victor is checking the cause."
                          : row.status === "waiting"
                            ? "Waiting for its turn"
                            : "Done"}
                    </div>
                  </div>
                  <Chip tone={row.status === "working" ? "orange" : row.status === "done" ? "teal" : row.status === "failed" ? "coral" : ""}>
                    {row.status === "waiting" ? "waiting" : row.status === "working" ? "working" : row.status}
                  </Chip>
                </div>
              ))}
              {!agentRows.length && <div className="empty">Victor is building the plan…</div>}
            </div>
          </Card>

          {task.verification && (
            <Card accent="green">
              <div className="row">
                <div className="card-title" style={{ margin: 0 }}><FileCheck2 size={15} color="var(--teal)" /> Verification</div>
                <div className="spacer" />
                <span className="stat-value" style={{ fontSize: 22, color: task.verification.score >= 75 ? "var(--teal)" : "var(--sun)" }}>
                  {task.verification.score}%
                </span>
              </div>
              <div className="list" style={{ marginTop: 8 }}>
                {task.verification.checks.map((check) => (
                  <div key={check.id} className="list-row" style={{ padding: "9px 0" }}>
                    <span className={`badge-dot`} style={{ background: check.status === "pass" ? "var(--teal)" : "var(--sun)" }} />
                    <div className="grow">
                      <div style={{ fontSize: 12.5, fontWeight: 700 }}>{check.label}</div>
                      <div className="sub" style={{ fontSize: 11 }}>{check.detail}</div>
                    </div>
                  </div>
                ))}
              </div>
              {task.verification.evidence.length > 0 && (
                <details style={{ marginTop: 8 }}>
                  <summary className="hint" style={{ cursor: "pointer" }}>Page evidence ({task.verification.evidence.length})</summary>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                    {task.verification.evidence.slice(0, 5).map((e, i) => (
                      <div key={i} className="hint" style={{ borderLeft: "2px solid var(--orange)", paddingLeft: 8 }}>{e}</div>
                    ))}
                  </div>
                </details>
              )}
            </Card>
          )}

          {task.outputs.length > 0 && (
            <Card>
              <div className="card-title"><Download size={15} color="var(--orange)" /> Files</div>
              <div className="list">
                {task.outputs.map((file) => (
                  <div key={file.id} className="list-row">
                    <div className={`file-icon ${file.kind}`}>{file.kind.toUpperCase().slice(0, 4)}</div>
                    <div className="grow">
                      <div className="title">{file.label}</div>
                      <div className="sub">{file.name} · {Math.max(1, Math.round(file.size / 1024))} KB</div>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => openFile(file.path)}>Open</Button>
                    <button className="win-btn" title="Show in folder" onClick={() => window.radha.revealFile(file.path)}>
                      <FolderOpen size={15} />
                    </button>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {task.recovering && (
            <motion.div initial={{ scale: 0.97 }} animate={{ scale: 1 }}>
              <Card style={{ borderColor: "var(--sun)", background: "color-mix(in srgb, var(--sun) 10%, var(--card))" }}>
                <div className="row">
                  <span className="stat-icon sun"><RotateCcw size={17} /></span>
                  <div>
                    <strong style={{ fontSize: 13.5 }}>Recovering, not restarting</strong>
                    <div className="hint">Finished steps are saved. Only the failed step runs again.</div>
                  </div>
                </div>
              </Card>
            </motion.div>
          )}

          {task.status === "completed" && (
            <Card className="task-done-card">
              <div className="row">
                <span className="stat-icon teal"><CheckCircle2 size={18} /></span>
                <div aria-live="polite">
                  <strong style={{ fontSize: 14 }}>Complete and checked</strong>
                  <div className="hint">{task.summary}</div>
                </div>
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <Button variant="primary" size="sm" onClick={() => navigate("files")}>Open files</Button>
                <Button variant="ghost" size="sm" onClick={() => navigate("analysis")}>See analysis</Button>
              </div>
            </Card>
          )}

          {task.status === "failed" && (
            <Card className="task-failed-card" role="alert">
              <div className="row">
                <span className="stat-icon" style={{ background: "color-mix(in srgb, var(--coral) 16%, transparent)", color: "var(--coral)" }}>
                  <AlertTriangle size={18} />
                </span>
                <div>
                  <strong style={{ fontSize: 14 }}>Task stopped</strong>
                  <div className="hint">{task.error || "An agent could not finish."}</div>
                </div>
              </div>
              <div className="hint" style={{ marginTop: 8 }}>
                Finished steps are saved. Only the failed step runs again when you retry.
              </div>
              <Button variant="ghost" size="sm" style={{ marginTop: 12 }} onClick={() => navigate("new-task")}>
                <RotateCcw size={13} /> Try again
              </Button>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
