import { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Activity, BarChart3, Clock3, Download, FileCheck2, Search, Volume2 } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader, timeAgo } from "../components/UI";
import { speak } from "../lib/voice";
import type { Task } from "../lib/types";

const C = {
  orange: "#FF7A1A",
  sun: "#FFC53D",
  teal: "#12B5A5",
  violet: "#7C5CFF",
  coral: "#FF5C6C",
  blue: "#4EA8FF",
  green: "#7ED957",
  muted: "#B9AA9C",
};

function classify(task: Task): string {
  const t = task.instruction.toLowerCase();
  const slides = /slide|presentation|ppt|deck/.test(t);
  const report = /report|analys|compare/.test(t);
  if (slides && report) return "Report & slides";
  if (slides) return "Slides";
  if (/question|quiz|q&a|interview/.test(t)) return "Questions";
  if (/summar|notes|short/.test(t)) return "Summary";
  if (/search|web|latest|news/.test(t)) return "Web research";
  if (report) return "Report";
  return "Other";
}

const dayKey = (iso: string) => new Date(iso).toISOString().slice(0, 10);

export function Analysis() {
  const { data, tasks, navigate, toast } = useApp();
  const [range, setRange] = useState(14);
  const [explaining, setExplaining] = useState(false);

  const stats = useMemo(() => {
    const completed = tasks.filter((t) => t.status === "completed");
    const failed = tasks.filter((t) => t.status === "failed");
    const cancelled = tasks.filter((t) => t.status === "cancelled");
    const running = tasks.filter((t) => ["running", "planning", "received"].includes(t.status));
    const scores = tasks.map((t) => t.verification?.score).filter((n): n is number => typeof n === "number");
    const avgScore = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
    const recoveries = tasks.reduce((sum, t) => sum + (t.recovery || 0), 0);
    const voice = (data?.usage || []).filter((u) => u.kind === "voice");
    const voiceMinutes = Math.round(voice.reduce((a, b) => a + b.amount, 0) / 60 * 10) / 10;
    const searches = (data?.usage || []).filter((u) => u.kind === "search").length;
    return {
      completed: completed.length,
      failed: failed.length,
      cancelled: cancelled.length,
      running: running.length,
      completionRate: tasks.length ? Math.round((completed.length / tasks.length) * 100) : 0,
      avgScore,
      recoveries,
      voiceMinutes,
      searches,
      files: data?.files.length || 0,
    };
  }, [tasks, data]);

  const timeline = useMemo(() => {
    const days: { key: string; label: string }[] = [];
    for (let i = range - 1; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      days.push({
        key: d.toISOString().slice(0, 10),
        label: d.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
      });
    }
    return days.map((day) => {
      const dayTasks = tasks.filter((t) => dayKey(t.createdAt) === day.key);
      return {
        day: day.label,
        tasks: dayTasks.length,
        completed: dayTasks.filter((t) => t.status === "completed").length,
        failed: dayTasks.filter((t) => t.status === "failed").length,
      };
    });
  }, [tasks, range]);

  const byType = useMemo(() => {
    const counts: Record<string, number> = {};
    tasks.forEach((t) => {
      const type = classify(t);
      counts[type] = (counts[type] || 0) + 1;
    });
    const colors: Record<string, string> = {
      Report: C.orange,
      "Report & slides": C.sun,
      Slides: C.coral,
      Questions: C.violet,
      Summary: C.teal,
      "Web research": C.blue,
      Other: C.muted,
    };
    return Object.entries(counts).map(([name, value]) => ({ name, value, color: colors[name] || C.muted }));
  }, [tasks]);

  const outcomes = useMemo(
    () => [
      { name: "Completed", value: stats.completed, color: C.teal },
      { name: "Failed", value: stats.failed, color: C.coral },
      { name: "Cancelled", value: stats.cancelled, color: C.muted },
      { name: "Running", value: stats.running, color: C.orange },
    ].filter((o) => o.value > 0),
    [stats],
  );

  const agentPerf = useMemo(() => {
    const agents = data?.agents || [];
    return agents.map((agent) => {
      const acts = (data?.audit || []).filter((a) => a.agentId === agent.id);
      const errors = acts.filter((a) => a.status === "error").length;
      return {
        name: agent.name,
        actions: acts.length,
        problems: errors,
      };
    });
  }, [data?.agents, data?.audit]);

  const voiceSeries = useMemo(() => {
    const days: string[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      days.push(d.toISOString().slice(0, 10));
    }
    return days.map((key) => {
      const minutes = (data?.usage || [])
        .filter((u) => u.kind === "voice" && dayKey(u.ts) === key)
        .reduce((a, b) => a + b.amount, 0);
      return {
        day: new Date(key).toLocaleDateString(undefined, { weekday: "short" }),
        minutes: Math.round(minutes * 10) / 10,
      };
    });
  }, [data?.usage]);

  const profile = useMemo(() => {
    const s = data?.profile?.survey || {};
    const detail = s.answerStyle === "Detailed" ? 5 : s.answerStyle === "Short" ? 2 : 3.5;
    const autonomy = s.permissionLevel === "auto" ? 5 : s.permissionLevel === "strict" ? 1.5 : 3;
    const memory = s.remember ? 5 : 1.5;
    const visual = s.learnStyle === "Visuals" ? 5 : s.learnStyle === "Examples" ? 3.5 : 2.5;
    const practical = s.userType === "Professional" ? 4.5 : s.userType === "Student" ? 4 : 3;
    const warmth = s.tone === "Warm" ? 5 : s.tone === "Playful" ? 4.5 : 2.5;
    return [
      { axis: "Detail", value: detail },
      { axis: "Autonomy", value: autonomy },
      { axis: "Memory", value: memory },
      { axis: "Visual", value: visual },
      { axis: "Practical", value: practical },
      { axis: "Warmth", value: warmth },
    ];
  }, [data?.profile?.survey]);

  const explain = async () => {
    setExplaining(true);
    const topType = byType.slice().sort((a, b) => b.value - a.value)[0];
    const line =
      `You have run ${tasks.length} tasks. ${stats.completed} completed and ${stats.failed} failed. ` +
      `Your average verification score is ${stats.avgScore} percent. ` +
      (topType ? `Most of your work is ${topType.name}. ` : "") +
      `${stats.files} files are saved, and you used ${stats.voiceMinutes} minutes of voice this month.`;
    await speak(line, {
      voiceId: data?.profile?.prefs?.voiceId,
      onFallback: (info) => toast(info?.message || "Using an offline Windows voice.", "warn"),
    });
    setExplaining(false);
  };

  const kpis = [
    { label: "Tasks run", value: tasks.length, icon: Activity, tone: "" },
    { label: "Completion rate", value: `${stats.completionRate}%`, icon: FileCheck2, tone: "teal" },
    { label: "Average check score", value: `${stats.avgScore}%`, icon: BarChart3, tone: "violet" },
    { label: "Files created", value: stats.files, icon: Download, tone: "sun" },
  ];

  return (
    <>
      <PageHeader
        eyebrow="Analysis"
        title="Your track record, in numbers"
        lead="Every chart below is built from your own task records and preferences. Nothing is invented."
        actions={
          <div className="row">
            <div className="segmented">
              {[7, 14, 30].map((r) => (
                <button key={r} className={range === r ? "active" : ""} onClick={() => setRange(r)}>
                  {r} days
                </button>
              ))}
            </div>
            <Button variant="primary" onClick={explain} disabled={explaining || !tasks.length}>
              <Volume2 size={15} /> {explaining ? "Speaking…" : "Explain aloud"}
            </Button>
          </div>
        }
      />

      <div className="grid cols-4">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <Card key={k.label} hover>
              <div className="row">
                <div className={`stat-icon ${k.tone}`}><Icon size={18} /></div>
                <div className="stat">
                  <span className="stat-value">{k.value}</span>
                  <span className="stat-label">{k.label}</span>
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      {!tasks.length ? (
        <Card style={{ padding: 36, textAlign: "center" }}>
          <h2>No data yet</h2>
          <p className="page-lead" style={{ margin: "8px auto 16px" }}>
            Run your first task. These charts fill up from real activity, not sample numbers.
          </p>
          <Button variant="primary" onClick={() => navigate("new-task")}>Create a task</Button>
        </Card>
      ) : (
        <>
          <div className="grid" style={{ gridTemplateColumns: "1.4fr 1fr" }}>
            <Card>
              <div className="row">
                <div>
                  <div className="card-title">Tasks over time</div>
                  <div className="card-sub">How much are you getting done?</div>
                </div>
                <div className="spacer" />
                <Chip tone="orange">{stats.running} running</Chip>
              </div>
              <div className="chart-wrap">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={timeline} margin={{ top: 12, right: 8, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                    <XAxis dataKey="day" tickLine={false} axisLine={false} interval="preserveStartEnd" />
                    <YAxis allowDecimals={false} tickLine={false} axisLine={false} />
                    <Tooltip />
                    <Line type="monotone" dataKey="tasks" name="Started" stroke={C.orange} strokeWidth={2.6} dot={{ r: 3, fill: C.orange }} activeDot={{ r: 5 }} />
                    <Line type="monotone" dataKey="completed" name="Completed" stroke={C.teal} strokeWidth={2.2} dot={false} />
                    <Legend />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card>
              <div className="card-title">Task types</div>
              <div className="card-sub">What do you use Victor for?</div>
              <div className="chart-wrap">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={byType} dataKey="value" nameKey="name" innerRadius={52} outerRadius={86} paddingAngle={3}>
                      {byType.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </Card>
          </div>

          <div className="grid cols-3">
            <Card>
              <div className="card-title">Outcomes</div>
              <div className="card-sub">How many succeeded?</div>
              <div className="chart-wrap">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={outcomes} margin={{ top: 12, right: 8, left: -22, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                    <XAxis dataKey="name" tickLine={false} axisLine={false} />
                    <YAxis allowDecimals={false} tickLine={false} axisLine={false} />
                    <Tooltip />
                    <Bar dataKey="value" name="Tasks" radius={[8, 8, 0, 0]}>
                      {outcomes.map((o) => (
                        <Cell key={o.name} fill={o.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card>
              <div className="card-title">Agent activity</div>
              <div className="card-sub">Who works and who needs a fix?</div>
              <div className="chart-wrap">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={agentPerf} margin={{ top: 12, right: 8, left: -22, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                    <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fontSize: 9 }} interval={0} angle={-22} textAnchor="end" height={46} />
                    <YAxis allowDecimals={false} tickLine={false} axisLine={false} />
                    <Tooltip />
                    <Bar dataKey="actions" name="Actions" fill={C.orange} radius={[6, 6, 0, 0]} />
                    <Bar dataKey="problems" name="Problems" fill={C.coral} radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card>
              <div className="card-title">Voice minutes</div>
              <div className="card-sub">Last 7 days of talking with Victor</div>
              <div className="chart-wrap">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={voiceSeries} margin={{ top: 12, right: 8, left: -22, bottom: 0 }}>
                    <defs>
                      <linearGradient id="voiceFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={C.violet} stopOpacity={0.5} />
                        <stop offset="100%" stopColor={C.violet} stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                    <XAxis dataKey="day" tickLine={false} axisLine={false} />
                    <YAxis allowDecimals={false} tickLine={false} axisLine={false} />
                    <Tooltip />
                    <Area type="monotone" dataKey="minutes" name="Minutes" stroke={C.violet} strokeWidth={2.2} fill="url(#voiceFill)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Card>
          </div>

          <div className="grid" style={{ gridTemplateColumns: "1fr 1.2fr" }}>
            <Card>
              <div className="card-title">Your profile</div>
              <div className="card-sub">What Victor believes you prefer, from your survey.</div>
              <div className="chart-wrap tall">
                <ResponsiveContainer width="100%" height="100%">
                  <RadarChart data={profile} outerRadius="72%">
                    <PolarGrid stroke="var(--line-strong)" />
                    <PolarAngleAxis dataKey="axis" tick={{ fill: "var(--muted)", fontSize: 11 }} />
                    <Radar dataKey="value" stroke={C.orange} fill={C.orange} fillOpacity={0.28} strokeWidth={2} />
                    <Tooltip />
                  </RadarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card>
              <div className="card-title">Stored preferences</div>
              <div className="card-sub">Each one lists where it came from. You can change any of them.</div>
              <div className="list" style={{ marginTop: 8 }}>
                {Object.entries(data?.profile?.survey || {})
                  .filter(([key, value]) => key !== "completedAt" && value !== undefined && value !== "")
                  .map(([key, value]) => (
                    <div key={key} className="list-row">
                      <div className="grow">
                        <div className="title" style={{ textTransform: "capitalize" }}>{key.replace(/([A-Z])/g, " $1")}</div>
                        <div className="sub">{String(value)}</div>
                      </div>
                      <Chip tone="teal">survey</Chip>
                    </div>
                  ))}
                {!data?.profile?.survey?.completedAt && <div className="empty">No preferences saved yet.</div>}
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <Chip tone="violet"><Clock3 size={12} /> {stats.recoveries} recovery step(s)</Chip>
                <Chip tone="sun"><Search size={12} /> {stats.searches} web search(es)</Chip>
                {tasks[0] && <span className="hint" style={{ marginLeft: "auto" }}>Last task {timeAgo(tasks[0].createdAt)}</span>}
              </div>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
