import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BrainCircuit,
  CheckCircle2,
  Circle,
  ListChecks,
  MessageSquareText,
  RotateCcw,
  Send,
  XCircle,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader, timeAgo } from "../components/UI";
import { bridge } from "../lib/bridge";
import type { FeedbackItem, Task, VerificationCheck } from "../lib/types";

const STAGES: [string, string][] = [
  ["understand", "Understanding"],
  ["plan", "Plan check"],
  ["execute", "Execution"],
  ["verify", "Verification"],
  ["correct", "Correction"],
  ["final", "Final report"],
];

const STAGE_COPY: Record<string, { text: string; tone: "teal" | "coral" | "sun" | "orange" | "violet" | "" }> = {
  passed: { text: "passed", tone: "teal" },
  fixed: { text: "fixed", tone: "teal" },
  verified: { text: "verified", tone: "teal" },
  failed: { text: "failed", tone: "coral" },
  running: { text: "running", tone: "orange" },
  needs_review: { text: "needs review", tone: "sun" },
  needs_input: { text: "needs input", tone: "sun" },
  partially_completed: { text: "partially done", tone: "sun" },
  cancelled: { text: "cancelled", tone: "" },
  not_recorded: { text: "not recorded", tone: "" },
  waiting: { text: "waiting", tone: "" },
};

const LAYER_TEXT: Record<string, string> = {
  structural: "1 · Structure",
  instruction: "2 · Instruction",
  factual: "3 · Facts",
  operational: "4 · Operation",
  preference: "5 · Preferences",
  safety: "6 · Safety",
};

const CHECK_TONE: Record<VerificationCheck["status"], "teal" | "coral" | "sun"> = {
  pass: "teal",
  fail: "coral",
  review: "sun",
  warn: "sun",
};

const CHECK_LABEL: Record<VerificationCheck["status"], string> = {
  pass: "passed",
  fail: "failed",
  review: "needs review",
  warn: "needs review",
};

const OUTCOME_TEXT: Record<string, string> = {
  fixed: "Fixed. The check passed after this correction.",
  still_failing: "Still failing after this correction.",
  stopped: "Stopped. This needs your input.",
};

function statusTone(status: string): "teal" | "coral" | "sun" | "orange" | "" {
  if (["completed", "verified"].includes(status)) return "teal";
  if (["needs_review", "needs_input", "partially_completed"].includes(status)) return "sun";
  if (status === "failed") return "coral";
  if (["running", "planning", "received"].includes(status)) return "orange";
  return "";
}

export function Intelligence() {
  const { data, tasks, activeTask, setActiveTaskId, refresh, toast } = useApp();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const task: Task | null = activeTask;
  const feedback = data?.feedback || [];

  useEffect(() => {
    if (!task) return;
    setNote("");
  }, [task?.id]);

  const checks = task?.verification?.checks || [];
  const passed = checks.filter((c) => c.status === "pass").length;

  const pending = useMemo(() => feedback.filter((f) => f.status === "pending"), [feedback]);
  const confirmed = useMemo(() => feedback.filter((f) => f.status === "confirmed"), [feedback]);

  const submitFeedback = async () => {
    const clean = note.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      const res = await bridge().feedbackSubmit({ text: clean, taskId: task?.id });
      if (!res.ok) {
        toast(res.error || "The note was not saved.", "error");
        return;
      }
      setNote("");
      await refresh();
      toast("Saved as a suggestion. Victor saves it only after you confirm.", "ok");
    } finally {
      setBusy(false);
    }
  };

  const decide = async (item: FeedbackItem, accept: boolean, remember?: boolean) => {
    const res = await bridge().feedbackConfirm({ id: item.id, accept, remember });
    if (!res.ok) toast(res.error || "That did not work.", "error");
    await refresh();
  };

  const remove = async (item: FeedbackItem) => {
    await bridge().feedbackDelete(item.id);
    await refresh();
  };

  return (
    <>
      <PageHeader
        eyebrow="Task intelligence"
        title="What Victor understood, and what Victor checked"
        lead="Every task keeps its own requirement list, plan check, verification report and correction history. A task is marked complete only when every required check passes."
        actions={
          task ? (
            <Chip tone={statusTone(task.finalReport?.state || task.status)}>
              {task.finalReport?.label || task.status.replace(/_/g, " ")}
            </Chip>
          ) : undefined
        }
      />

      {!task ? (
        <Card style={{ padding: 36, textAlign: "center" }}>
          <div className="stat-icon" style={{ margin: "0 auto 14px", width: 54, height: 54, borderRadius: 18 }}>
            <BrainCircuit size={24} />
          </div>
          <h2>No task yet</h2>
          <p className="page-lead" style={{ margin: "8px auto 0" }}>
            Start a task. Victor writes down what it understood and how it checked the result.
          </p>
        </Card>
      ) : (
        <>
          <div className="row wrap" style={{ marginBottom: 16 }}>
            <select
              className="select"
              style={{ width: 360 }}
              value={task.id}
              onChange={(e) => setActiveTaskId(e.target.value)}
            >
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {(t.finalReport?.label || t.status).toUpperCase()} · {t.instruction.slice(0, 46)}
                </option>
              ))}
            </select>
            <span className="hint">Started {timeAgo(task.createdAt)}</span>
            <div className="spacer" />
            {task.verification && (
              <Chip tone={statusTone(task.verification.state || "")}>
                {passed} of {checks.length} checks passed
              </Chip>
            )}
          </div>

          <div className="grid" style={{ gridTemplateColumns: "1.2fr 1fr", gap: 18 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <Card accent="violet">
                <div className="card-title">
                  <BrainCircuit size={15} color="var(--violet)" /> What Victor understood
                </div>
                {task.spec ? (
                  <>
                    <div className="card-sub" style={{ marginTop: 4 }}>Original request</div>
                    <p style={{ margin: "4px 0 12px", fontSize: 13.5 }}>{task.spec.objective}</p>
                    <div className="row wrap" style={{ gap: 6, marginBottom: 10 }}>
                      {task.spec.outputs.map((o) => (
                        <Chip key={o.id} tone="orange">{o.label}</Chip>
                      ))}
                      {task.spec.constraints.map((c) => (
                        <Chip key={c} tone="violet">{c}</Chip>
                      ))}
                      {task.spec.delivery.requested && (
                        <Chip tone="sun">send to {task.spec.delivery.recipient || "someone"}</Chip>
                      )}
                    </div>
                    <div className="hint">
                      Source: {task.spec.sources.provided.length ? task.spec.sources.provided.join(", ") : "your instruction only"}
                      {task.spec.assumptions.length ? ` · ${task.spec.assumptions.join(" ")}` : ""}
                    </div>
                    {task.clarification?.length ? (
                      <div className="console-result fail" style={{ marginTop: 10 }}>
                        <AlertTriangle size={15} />
                        <span>
                          <strong>Needs your input:</strong> {task.clarification.join(" ")}
                        </span>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="hint" style={{ marginTop: 8 }}>
                    This task ran before the Intelligence Core was added. Its saved verification is still shown below.
                  </div>
                )}
              </Card>

              <Card>
                <div className="row">
                  <div className="card-title" style={{ margin: 0 }}>
                    <ListChecks size={15} color="var(--violet)" /> Execution stages
                  </div>
                  <div className="spacer" />
                  {task.planValidation && (
                    <Chip tone={task.planValidation.ok ? "teal" : "coral"}>
                      plan {task.planValidation.ok ? "valid" : "rejected"}
                    </Chip>
                  )}
                </div>
                <div style={{ marginTop: 10 }}>
                  {STAGES.map(([key, label]) => {
                    const value = task.stages?.[key] || (task.status === "completed" ? (key === "final" ? "verified" : "not_recorded") : "waiting");
                    const copy = STAGE_COPY[value] || { text: value.replace(/_/g, " "), tone: "" as const };
                    return (
                      <div key={key} className="check-row">
                        <span>{label}</span>
                        <Chip tone={copy.tone}>{copy.text}</Chip>
                      </div>
                    );
                  })}
                </div>
                {task.planValidation && task.planValidation.errors.length > 0 && (
                  <div className="hint" style={{ color: "var(--coral)", marginTop: 8 }}>
                    {task.planValidation.errors.join(" ")}
                  </div>
                )}
              </Card>

              <Card>
                <div className="row">
                  <div className="card-title" style={{ margin: 0 }}>
                    <RotateCcw size={15} color="var(--sun)" /> Corrections and revisions
                  </div>
                  <div className="spacer" />
                  <Chip>{task.corrections?.length || 0} attempt(s)</Chip>
                </div>
                {task.corrections?.length ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
                    {task.corrections.map((c) => (
                      <div
                        key={c.id}
                        style={{
                          borderLeft: "3px solid var(--sun)",
                          paddingLeft: 10,
                          fontSize: 12.5,
                        }}
                      >
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong>Correction {c.attempt} of {c.maxAttempts}</strong>
                          <Chip tone={c.outcome === "fixed" ? "teal" : c.outcome === "stopped" ? "sun" : "coral"}>
                            {c.outcome ? c.outcome.replace(/_/g, " ") : "planned"}
                          </Chip>
                        </div>
                        <div style={{ marginTop: 4 }}><strong>Problem:</strong> {c.problem}</div>
                        <div><strong>Root cause:</strong> {c.rootCause}</div>
                        {c.evidence.length > 0 && (
                          <div><strong>Evidence:</strong> {c.evidence.join(" · ")}</div>
                        )}
                        <div><strong>What Victor did:</strong> {c.strategy}</div>
                        {c.outcome && <div className="hint">{OUTCOME_TEXT[c.outcome] || c.outcome}</div>}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="hint" style={{ marginTop: 8 }}>
                    No correction was needed. Victor retries the affected report only, at most two times, and then asks you.
                  </div>
                )}
                {task.revisions?.length ? (
                  <div style={{ marginTop: 14 }}>
                    <div className="group-label">Revisions</div>
                    {task.revisions.map((r) => (
                      <div key={r.rev} className="check-row">
                        <span>
                          Rev {r.rev} · {r.kind} · {timeAgo(r.at)}
                        </span>
                        <strong>{r.score}%</strong>
                      </div>
                    ))}
                  </div>
                ) : null}
              </Card>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <Card accent="green">
                <div className="row">
                  <div className="card-title" style={{ margin: 0 }}>
                    <CheckCircle2 size={15} color="var(--green)" /> Verification report
                  </div>
                  <div className="spacer" />
                  {task.verification?.state && (
                    <Chip tone={statusTone(task.verification.state)}>{task.verification.state.replace(/_/g, " ")}</Chip>
                  )}
                </div>
                {task.verification ? (
                  <>
                    <div className="card-sub" style={{ marginTop: 4 }}>
                      {task.verification.state === "verified"
                        ? "All required checks passed."
                        : "Not all required checks passed. This task is not marked complete."}
                    </div>
                    <div style={{ marginTop: 10 }}>
                      {checks.map((check) => (
                        <div key={check.id} className="list-row" style={{ padding: "9px 0" }}>
                          <span
                            className="badge-dot"
                            style={{
                              background:
                                check.status === "pass"
                                  ? "var(--teal)"
                                  : check.status === "fail"
                                    ? "var(--coral)"
                                    : "var(--sun)",
                            }}
                          />
                          <div className="grow">
                            <div style={{ fontSize: 12.5, fontWeight: 700 }}>
                              {check.layer ? `${LAYER_TEXT[check.layer] || check.layer} · ` : ""}
                              {check.label}
                            </div>
                            <div className="sub" style={{ fontSize: 11 }}>{check.detail}</div>
                          </div>
                          <Chip tone={CHECK_TONE[check.status]}>{CHECK_LABEL[check.status]}</Chip>
                        </div>
                      ))}
                    </div>
                    {task.verification.evidence?.length > 0 && (
                      <details style={{ marginTop: 8 }}>
                        <summary className="hint" style={{ cursor: "pointer" }}>
                          Page evidence ({task.verification.evidence.length})
                        </summary>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                          {task.verification.evidence.slice(0, 6).map((line, i) => (
                            <div key={i} className="hint" style={{ borderLeft: "2px solid var(--orange)", paddingLeft: 8 }}>
                              {line}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </>
                ) : (
                  <div className="hint" style={{ marginTop: 8 }}>
                    {task.status === "needs_input"
                      ? "Victor has not run this task. Answer the question above and start it again."
                      : ["received", "planning", "running"].includes(task.status)
                        ? "The task is still running. Checks appear when the result is ready."
                        : "No verification report was saved for this task."}
                  </div>
                )}
              </Card>

              <Card
                style={
                  task.finalReport?.state === "verified"
                    ? { borderColor: "color-mix(in srgb, var(--teal) 35%, transparent)" }
                    : task.finalReport
                      ? { borderColor: "color-mix(in srgb, var(--sun) 45%, transparent)" }
                      : undefined
                }
              >
                <div className="card-title">
                  {task.finalReport?.state === "verified" ? (
                    <CheckCircle2 size={15} color="var(--teal)" />
                  ) : task.finalReport ? (
                    <AlertTriangle size={15} color="var(--sun)" />
                  ) : (
                    <Circle size={13} />
                  )}{" "}
                  Final report
                </div>
                {task.finalReport ? (
                  <>
                    <div style={{ fontSize: 18, fontWeight: 800, marginTop: 4 }}>{task.finalReport.label}</div>
                    <div className="hint">{task.summary || task.error || ""}</div>
                    {task.finalReport.unresolved?.length > 0 && (
                      <ul style={{ margin: "10px 0 0", paddingLeft: 18, fontSize: 12.5, color: "var(--muted)", lineHeight: 1.7 }}>
                        {task.finalReport.unresolved.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    )}
                    {task.failureDiagnostics && (
                      <div className="hint" style={{ marginTop: 10 }}>
                        Failure type: <strong>{task.failureDiagnostics.label}</strong>. {task.failureDiagnostics.hint}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="hint" style={{ marginTop: 8 }}>
                    {task.status === "needs_input"
                      ? "Waiting for your answer."
                      : "Victor has not finished this task yet."}
                  </div>
                )}
              </Card>

              <Card>
                <div className="card-title">
                  <MessageSquareText size={15} color="var(--orange)" /> Learning from you
                </div>
                <div className="card-sub">
                  Tell Victor what was wrong. Victor suggests a preference, and saves it only after you confirm.
                </div>
                <textarea
                  className="textarea"
                  style={{ minHeight: 70, fontSize: 13, marginTop: 10 }}
                  placeholder="For example: this report is too long. I prefer shorter answers."
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
                <div className="row" style={{ marginTop: 8 }}>
                  <span className="hint">A suggestion is never saved as a fact on its own.</span>
                  <div className="spacer" />
                  <Button variant="primary" size="sm" onClick={() => void submitFeedback()} disabled={busy || !note.trim()}>
                    <Send size={13} /> {busy ? "Saving…" : "Send note"}
                  </Button>
                </div>

                {pending.length > 0 && (
                  <div style={{ marginTop: 14 }}>
                    <div className="group-label">Pending suggestions</div>
                    {pending.map((item) => (
                      <div key={item.id} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 10, marginTop: 8 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 700 }}>{item.proposal}</div>
                        <div className="hint">
                          Scope: {item.scope} · Confidence: {Math.round(item.confidence * 100)}% · Source: {item.source}
                        </div>
                        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                          <Button variant="primary" size="sm" onClick={() => void decide(item, true, true)}>
                            Remember
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => void decide(item, true, false)}>
                            This task only
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => void decide(item, false)}>
                            <XCircle size={13} /> Dismiss
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {confirmed.length > 0 && (
                  <div style={{ marginTop: 14 }}>
                    <div className="group-label">Saved preferences</div>
                    {confirmed.map((item) => (
                      <div key={item.id} className="check-row">
                        <span>
                          {item.proposal}
                          <span className="hint"> · {timeAgo(item.createdAt)}</span>
                        </span>
                        <Button variant="ghost" size="sm" onClick={() => void remove(item)}>
                          Delete
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </div>
        </>
      )}
    </>
  );
}
