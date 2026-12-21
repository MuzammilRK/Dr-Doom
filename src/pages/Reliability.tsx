import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  Gauge,
  Hand,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader, timeAgo } from "../components/UI";
import { handsfree, type HandsFreeSnapshot } from "../lib/handsfree";

function pct(part: number, whole: number) {
  return whole ? `${Math.round((part / whole) * 100)}%` : "—";
}

export function Reliability() {
  const { data, tasks, navigate, toast } = useApp();
  const [snap, setSnap] = useState<HandsFreeSnapshot>(handsfree.snapshot);

  useEffect(() => handsfree.subscribe(setSnap), []);

  const rows = useMemo(() => {
    const finished = tasks.filter((t) => t.verification);
    const verified = tasks.filter((t) => t.status === "completed" || t.verification?.state === "verified");
    const corrected = tasks.filter((t) => (t.corrections || []).some((c) => c.scope === "verification" || c.outcome));
    const correctedOk = corrected.filter((t) => verified.includes(t));
    const firstPass = verified.filter((t) => !(t.corrections || []).length);
    const open = tasks.filter((t) => ["needs_review", "needs_input", "partially_completed"].includes(t.status));
    const failed = tasks.filter((t) => t.status === "failed");
    const notes = data?.feedback || [];
    return {
      total: tasks.length,
      finished: finished.length,
      verified: verified.length,
      firstPass: firstPass.length,
      corrected: corrected.length,
      correctedOk: correctedOk.length,
      open: open.length,
      failed: failed.length,
      notes: notes.length,
      confirmed: notes.filter((f) => f.status === "confirmed").length,
    };
  }, [tasks, data?.feedback]);

  const downloadDiagnostics = () => {
    const report = {
      exportedAt: new Date().toISOString(),
      app: { version: data?.version, platform: data?.platform },
      tasks: tasks.slice(0, 30).map((t) => ({
        id: t.id,
        status: t.status,
        final: t.finalReport || null,
        corrections: (t.corrections || []).length,
        verification: t.verification
          ? { score: t.verification.score, state: t.verification.state, checks: t.verification.checks }
          : null,
        failure: t.failureDiagnostics || null,
        createdAt: t.createdAt,
      })),
      audit: (data?.audit || []).slice(0, 100),
      feedback: (data?.feedback || []).map((f) => ({ id: f.id, key: f.key, scope: f.scope, status: f.status })),
      handsfree: {
        status: snap.status,
        mode: snap.mode,
        hand: snap.hand,
        perf: snap.perf,
        buttons: snap.buttons,
        pointerReady: snap.pointerReady,
        screen: snap.screen,
        log: snap.log.slice(0, 10),
      },
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `radha-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast("Diagnostics file made. It holds no keys and no voice audio.", "ok");
  };

  const cards = [
    {
      label: "Verified tasks",
      value: pct(rows.verified, rows.total),
      sub: `${rows.verified} of ${rows.total} tasks passed every required check`,
      icon: CheckCircle2,
      tone: "teal",
    },
    {
      label: "First-pass rate",
      value: pct(rows.firstPass, rows.verified),
      sub: `${rows.firstPass} verified without a correction`,
      icon: ShieldCheck,
      tone: "",
    },
    {
      label: "Correction success",
      value: rows.corrected ? pct(rows.correctedOk, rows.corrected) : "—",
      sub: rows.corrected ? `${rows.correctedOk} of ${rows.corrected} corrected tasks passed` : "No correction has been needed yet",
      icon: RotateCcw,
      tone: "sun",
    },
    {
      label: "Open or partial",
      value: rows.open,
      sub: `${rows.failed} failed task(s)`,
      icon: AlertTriangle,
      tone: "coral",
    },
  ];

  const handOn = snap.status === "active" || snap.status === "frozen" || snap.status === "paused";
  const live = [
    { label: "Status", value: snap.status === "halted" ? "stopped" : snap.status },
    { label: "Mode", value: snap.mode === "both" ? "Hand + voice" : snap.mode === "voice" ? "Voice only" : "Hand only" },
    { label: "Hand", value: snap.hand.present ? snap.hand.state : "no hand in view" },
    { label: "Gesture", value: snap.hand.present ? snap.hand.gesture : "—" },
    { label: "Pointer state", value: snap.hand.phase },
    { label: "Confidence", value: snap.hand.present ? `${Math.round(snap.hand.confidence * 100)}%` : "—" },
    { label: "Mouse buttons", value: `left ${snap.buttons.left ? "down" : "up"} · right ${snap.buttons.right ? "down" : "up"}` },
    { label: "System pointer", value: snap.pointerReady ? "ready" : "not started" },
  ];

  return (
    <>
      <PageHeader
        eyebrow="Performance and reliability"
        title="Measured numbers, not guesses"
        lead="Task numbers come from your saved task records. Gesture numbers are the live readings from the hands-free engine. A dash means there is no data yet."
        actions={
          <Button variant="ghost" onClick={downloadDiagnostics}>
            <Download size={14} /> Save diagnostics
          </Button>
        }
      />

      <div className="grid cols-4">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <Card key={c.label} hover>
              <div className="row">
                <div className={`stat-icon ${c.tone}`}><Icon size={18} /></div>
                <div className="stat">
                  <span className="stat-value">{c.value}</span>
                  <span className="stat-label">{c.label}</span>
                </div>
              </div>
              <div className="hint" style={{ marginTop: 8 }}>{c.sub}</div>
            </Card>
          );
        })}
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.1fr 1fr", gap: 18 }}>
        <Card>
          <div className="row">
            <div className="card-title" style={{ margin: 0 }}>
              <Gauge size={15} color="var(--violet)" /> Task reliability
            </div>
            <div className="spacer" />
            <Chip tone="violet">{rows.total} task(s)</Chip>
          </div>
          <div className="check-list" style={{ marginTop: 10 }}>
            <div className="check-row"><span>Verified tasks</span><strong>{rows.verified}</strong></div>
            <div className="check-row"><span>Verified on the first try</span><strong>{rows.firstPass}</strong></div>
            <div className="check-row"><span>Tasks with a correction attempt</span><strong>{rows.corrected}</strong></div>
            <div className="check-row"><span>Corrections that led to a verified result</span><strong>{rows.correctedOk}</strong></div>
            <div className="check-row"><span>Needs review, input or partial</span><strong>{rows.open}</strong></div>
            <div className="check-row"><span>Failed tasks</span><strong>{rows.failed}</strong></div>
            <div className="check-row"><span>Feedback notes from you</span><strong>{rows.notes} ({rows.confirmed} saved)</strong></div>
          </div>
          <div className="hint" style={{ marginTop: 10 }}>
            Duplicate external actions: Victor does not send messages or files from a task, so no duplicate send has happened. A correction never re-runs a side effect.
          </div>
          {rows.total > 0 && tasks[0] && (
            <div className="hint" style={{ marginTop: 6 }}>Last task {timeAgo(tasks[0].createdAt)}. Details for each task are on the Task Intelligence screen.</div>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <Button variant="ghost" size="sm" onClick={() => navigate("intelligence")}>Open Task Intelligence</Button>
          </div>
        </Card>

        <Card>
          <div className="row">
            <div className="card-title" style={{ margin: 0 }}>
              <Hand size={15} color="var(--orange)" /> Gesture and pointer, live
            </div>
            <div className="spacer" />
            <Chip tone={handOn ? "teal" : ""}>{handOn ? "engine on" : "engine off"}</Chip>
          </div>
          <div className="grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 12 }}>
            {[
              { label: "Camera fps", value: snap.perf.camera },
              { label: "Tracking fps", value: snap.perf.tracking },
              { label: "Arrow fps", value: snap.perf.pointer },
              { label: "Delay (ms)", value: snap.perf.latency ? Math.round(snap.perf.latency) : 0 },
            ].map((m) => (
              <div key={m.label} style={{ background: "var(--bg-soft)", borderRadius: 12, padding: "10px 12px" }}>
                <div style={{ fontSize: 20, fontWeight: 800 }}>{handOn ? m.value : "—"}</div>
                <div className="hint">{m.label}</div>
              </div>
            ))}
          </div>
          <div className="check-list" style={{ marginTop: 10 }}>
            {live.map((row) => (
              <div key={row.label} className="check-row">
                <span>{row.label}</span>
                <strong style={{ textTransform: "capitalize" }}>{handOn || row.label === "Status" ? row.value : "—"}</strong>
              </div>
            ))}
          </div>
          <div className="hint" style={{ marginTop: 10 }}>
            <Camera size={12} style={{ verticalAlign: "-2px" }} /> Turn on hands-free from the hand button at the bottom right. These numbers are measured only while it runs. Calibration and the emergency stop are in that panel.
          </div>
          {snap.error && (
            <div className="console-result fail" style={{ marginTop: 10 }}>
              <AlertTriangle size={14} />
              <span>{snap.error}</span>
            </div>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <Button variant="ghost" size="sm" onClick={() => navigate("commands")}>Voice and commands</Button>
            <Button variant="ghost" size="sm" onClick={() => navigate("automation")}>
              <Activity size={13} /> System control
            </Button>
          </div>
        </Card>
      </div>
    </>
  );
}
