import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  Gauge,
  LayoutGrid,
  ListChecks,
  Network,
  Search,
  ShieldCheck,
  Sparkles,
  Workflow,
  Wrench,
  X,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Vault3D } from "../components/Vault3D";
import { WorkflowArchitecture } from "../components/WorkflowDiagram";
import { Button, Card, Chip, PageHeader, timeAgo } from "../components/UI";
import type { AgentInfo, Task } from "../lib/types";
import {
  AGENT_GROUPS,
  agentStats,
  collaboratorsFor,
  formatDuration,
  groupOf,
  handovers,
  stateCopy,
  stateTone,
} from "../lib/agents";

type View = "vault" | "directory" | "graph" | "architecture" | "performance";

const VIEWS: { id: View; label: string; icon: typeof LayoutGrid }[] = [
  { id: "vault", label: "Visual Vault", icon: Sparkles },
  { id: "directory", label: "Agent Directory", icon: LayoutGrid },
  { id: "graph", label: "Collaboration Graph", icon: Network },
  { id: "architecture", label: "System Architecture", icon: Workflow },
  { id: "performance", label: "Agent Performance", icon: Gauge },
];

const STATUSES = ["all", "working", "standby", "sleeping", "waiting", "failed"];

export function VaultPage() {
  const { data, agentState, tasks, navigate, setActiveTaskId } = useApp();
  const agents = data?.agents || [];
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<View>("vault");
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // After a task the team is awake; a cold start shows them asleep.
  const visualStates: Record<string, string> = {};
  agents.forEach((a) => {
    visualStates[a.id] = agentState[a.id] || (tasks.length ? "standby" : "sleeping");
  });

  const agent = agents.find((a) => a.id === selected) || null;
  const flows = useMemo(() => handovers(tasks), [tasks]);

  const matches = (a: AgentInfo, useFilters: boolean) => {
    if (useFilters) {
      if (groupFilter !== "all" && groupOf(a).id !== groupFilter) return false;
      if (statusFilter !== "all" && (visualStates[a.id] || "sleeping") !== statusFilter) return false;
    }
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const text = [a.name, a.id, a.role, groupOf(a).label, ...(a.capabilities || []), ...(a.tools || [])]
      .join(" ")
      .toLowerCase();
    return text.includes(q);
  };

  const counts = (state: string) => Object.values(visualStates).filter((v) => v === state).length;

  return (
    <>
      <PageHeader
        eyebrow="Agent Vault"
        title="Victor and the team that does the work"
        lead="Victor sits at the centre. Every specialist sits in one functional group. The links, states and numbers below come from your real tasks."
        actions={
          <div className="row wrap">
            {["working", "standby", "sleeping"].map((s) => (
              <Chip key={s} tone={stateTone(s) || undefined}>
                {counts(s)} {s}
              </Chip>
            ))}
          </div>
        }
      />

      <div className="vault-toolbar">
        <div className="vault-views" role="tablist" aria-label="Vault views">
          {VIEWS.map((v) => {
            const Icon = v.icon;
            return (
              <button
                key={v.id}
                role="tab"
                aria-selected={view === v.id}
                className={`vault-view-btn ${view === v.id ? "active" : ""}`}
                onClick={() => setView(v.id)}
              >
                <Icon size={14} /> {v.label}
              </button>
            );
          })}
        </div>
        <div className="spacer" />
        <div className="vault-search">
          <Search size={15} aria-hidden="true" />
          <input
            className="input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search agents, roles, tools…"
            aria-label="Search agents"
          />
        </div>
      </div>

      {view !== "vault" && view !== "architecture" && (
        <div className="row wrap" style={{ marginBottom: 14, gap: 8 }}>
          <span className="hint">Group</span>
          <Chip tone={groupFilter === "all" ? "orange" : ""} selected={groupFilter === "all"} onClick={() => setGroupFilter("all")}>
            All
          </Chip>
          {AGENT_GROUPS.map((g) => (
            <Chip key={g.id} tone={groupFilter === g.id ? "orange" : ""} selected={groupFilter === g.id} onClick={() => setGroupFilter(g.id)}>
              {g.label}
            </Chip>
          ))}
          <span className="spacer" />
          <span className="hint">Status</span>
          {STATUSES.map((s) => (
            <Chip key={s} tone={statusFilter === s ? "orange" : ""} selected={statusFilter === s} onClick={() => setStatusFilter(s)}>
              {s}
            </Chip>
          ))}
        </div>
      )}

      {view === "vault" && (
        <>
          <div className="vault-wrap">
            <Vault3D agents={agents} states={visualStates} selected={selected} onSelect={setSelected} />
          </div>

          {AGENT_GROUPS.map((g) => {
            const groupAgents = agents.filter((a) => groupOf(a).id === g.id && matches(a, false));
            if (!groupAgents.length) return null;
            return (
              <section key={g.id} className={`vault-section accent-${g.accent}`}>
                <div className="vault-section-head">
                  <div>
                    <div className="eyebrow">{g.label}</div>
                    <div className="card-sub">{g.hint}</div>
                  </div>
                  <div className="spacer" />
                  <Chip tone={g.accent === "orange" ? "orange" : g.accent === "violet" ? "violet" : g.accent === "green" ? "teal" : "sun"}>
                    {groupAgents.length} {groupAgents.length === 1 ? "agent" : "agents"}
                  </Chip>
                </div>
                <div className="grid cols-3 vault-cards">
                  {groupAgents.map((a) => (
                    <AgentCard
                      key={a.id}
                      agent={a}
                      state={visualStates[a.id] || "sleeping"}
                      tasks={tasks}
                      onOpen={() => setSelected(a.id)}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </>
      )}

      {view === "directory" && (
        <>
          {AGENT_GROUPS.map((g) => {
            const groupAgents = agents.filter((a) => groupOf(a).id === g.id && matches(a, true));
            if (!groupAgents.length) return null;
            return (
              <section key={g.id} className={`vault-section accent-${g.accent}`}>
                <div className="vault-section-head">
                  <div>
                    <div className="eyebrow">{g.label}</div>
                    <div className="card-sub">{g.hint}</div>
                  </div>
                  <div className="spacer" />
                  <Chip tone="violet">{groupAgents.length}</Chip>
                </div>
                <div className="grid cols-3 vault-cards">
                  {groupAgents.map((a) => (
                    <AgentCard
                      key={a.id}
                      agent={a}
                      state={visualStates[a.id] || "sleeping"}
                      tasks={tasks}
                      detailed
                      onOpen={() => setSelected(a.id)}
                    />
                  ))}
                </div>
              </section>
            );
          })}
          {!agents.some((a) => matches(a, true)) && (
            <div className="empty">No agent matches this search and filter.</div>
          )}
        </>
      )}

      {view === "graph" && (
        <GraphView
          agents={agents.filter((a) => matches(a, true))}
          allAgents={agents}
          tasks={tasks}
          flows={flows}
          selected={selected}
          onSelect={setSelected}
        />
      )}

      {view === "architecture" && (
        <WorkflowArchitecture
          agents={agents}
          onSelectAgent={(id) => {
            if (agents.some((a) => a.id === id)) setSelected(id);
          }}
        />
      )}

      {view === "performance" && (
        <PerformanceView
          agents={agents.filter((a) => matches(a, true))}
          tasks={tasks}
          states={visualStates}
          onSelect={setSelected}
        />
      )}

      {/* Portal keeps the fixed panel aligned with the window inside the animated page wrapper. */}
      {createPortal(
        <AnimatePresence>
          {agent && (
            <Inspector
            key={agent.id}
            agent={agent}
            state={visualStates[agent.id] || "sleeping"}
            tasks={tasks}
            agents={agents}
            flows={flows}
            onClose={() => setSelected(null)}
              onActivity={() => {
                const running = tasks.find((t) =>
                  t.plan?.steps.some((s) => s.agentId === agent.id && s.status === "running"),
                );
                const task = running || tasks.find((t) => t.plan?.steps.some((s) => s.agentId === agent.id));
                if (task) {
                  setActiveTaskId(task.id);
                  navigate("monitor");
                }
              }}
            />
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}

function AgentCard({
  agent,
  state,
  tasks,
  detailed = false,
  onOpen,
}: {
  agent: AgentInfo;
  state: string;
  tasks: Task[];
  detailed?: boolean;
  onOpen: () => void;
}) {
  const stats = useMemo(() => agentStats(tasks, agent.id), [tasks, agent.id]);
  const links = useMemo(() => collaboratorsFor(tasks, agent.id), [tasks, agent.id]);
  const group = groupOf(agent);
  const caps = agent.capabilities || [];

  return (
    <Card
      hover
      accent={group.accent === "sun" ? "orange" : group.accent}
      className="vault-agent-card"
      style={{ cursor: "pointer" }}
      role="button"
      tabIndex={0}
      aria-label={`Open ${agent.name} agent profile`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="row" style={{ gap: 9 }}>
        <span className={`vault-node-dot ${state}`} aria-hidden="true" />
        <div>
          <strong style={{ fontSize: 13.5 }}>{agent.name}</strong>
          <div className="hint">{group.label}</div>
        </div>
        <div className="spacer" />
        <Chip tone={stateTone(state) || undefined}>{state}</Chip>
      </div>
      <div className="card-sub" style={{ marginTop: 8 }}>{agent.role}</div>
      {caps.length > 0 && (
        <ul className="vault-caps">
          {caps.slice(0, detailed ? caps.length : 3).map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      )}
      <div className="vault-card-foot">
        <span><ListChecks size={12} /> {stats.done} done{stats.assigned ? ` / ${stats.assigned} steps` : ""}</span>
        {links.upstream.length > 0 && (
          <span><ArrowUpRight size={12} /> from {links.upstream.map((u) => agentLabel(u.from)).join(", ")}</span>
        )}
        {links.downstream.length > 0 && (
          <span><ArrowDownRight size={12} /> to {links.downstream.map((d) => agentLabel(d.to)).join(", ")}</span>
        )}
      </div>
      {stats.current && (
        <div className="vault-card-now">
          <Activity size={12} /> {stats.current.task.instruction.slice(0, 46)}…
        </div>
      )}
    </Card>
  );
}

function agentLabel(id: string) {
  return id === "coordinator" ? "Victor" : id.charAt(0).toUpperCase() + id.slice(1);
}

function GraphView({
  agents,
  allAgents,
  tasks,
  flows,
  selected,
  onSelect,
}: {
  agents: AgentInfo[];
  allAgents: AgentInfo[];
  tasks: Task[];
  flows: ReturnType<typeof handovers>;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const W = 760;
  const H = 520;
  const cx = W / 2;
  const cy = H / 2;
  const R = 185;

  // Victor stays at the centre; the specialists sit on the ring in registry order.
  const centre = agents.find((a) => a.id === "coordinator") || allAgents.find((a) => a.id === "coordinator");
  const ring = agents.filter((a) => a.id !== "coordinator");
  const pos = new Map<string, { x: number; y: number }>();
  if (centre) pos.set(centre.id, { x: cx, y: cy });
  ring.forEach((a, i) => {
    const angle = (i / Math.max(1, ring.length)) * Math.PI * 2 - Math.PI / 2;
    pos.set(a.id, { x: cx + Math.cos(angle) * R, y: cy + Math.sin(angle) * R });
  });

  const visibleFlows = flows.filter((f) => pos.has(f.from) && pos.has(f.to));
  const visible = visibleFlows.length === 0;
  const fallbackFlows = allAgents.length
    ? allAgents
        .filter((a) => a.id !== "coordinator")
        .map((a) => ({ from: "coordinator", to: a.id, count: 0, lastAt: "" }))
    : [];

  type Edge = { from: string; to: string; count: number; lastAt: string; kind: "flow" | "step" };
  const items: Edge[] = visibleFlows.length
    ? visibleFlows.map((f) => ({ ...f, kind: "flow" }))
    : fallbackFlows.map((f) => ({ ...f, kind: "step" }));

  const activeEdges = selected ? items.filter((f) => f.from === selected || f.to === selected) : items;
  const shown = activeEdges.length ? activeEdges : items;

  return (
    <div className="grid" style={{ gridTemplateColumns: "1.6fr 1fr", gap: 16 }}>
      <Card accent="violet">
        <div className="card-title">
          <Network size={15} color="var(--violet)" /> Collaboration map
        </div>
        <div className="card-sub">
          {visible
            ? "No recorded task yet, so no handover is shown. Start a task to draw real links."
            : "Each line is a handover recorded in your task plans. Thicker lines mean more handovers."}
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} className="vault-graph" role="img" aria-label="Agent collaboration map">
          <defs>
            <marker id="vault-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill="var(--orange)" />
            </marker>
          </defs>
          {shown.map((f, idx) => {
            const a = pos.get(f.from)!;
            const b = pos.get(f.to)!;
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.hypot(dx, dy) || 1;
            const bend = f.kind === "step" ? 0 : 26;
            const ox = (-dy / len) * bend;
            const oy = (dx / len) * bend;
            const d = `M ${a.x + (dx / len) * 34} ${a.y + (dy / len) * 34} Q ${mx + ox} ${my + oy} ${b.x - (dx / len) * 34} ${b.y - (dy / len) * 34}`;
            const hot = !selected || f.from === selected || f.to === selected;
            return (
              <path
                key={`${f.from}-${f.to}-${idx}`}
                d={d}
                fill="none"
                stroke={hot ? "var(--orange)" : "var(--line-strong)"}
                strokeWidth={f.kind === "step" ? 1.2 : Math.min(4.5, 1.5 + f.count * 0.9)}
                strokeDasharray={f.kind === "step" ? "4 5" : undefined}
                opacity={hot ? 0.85 : 0.3}
                markerEnd="url(#vault-arrow)"
                className={f.kind === "flow" ? "vault-graph-edge" : ""}
              />
            );
          })}
          {[...pos.entries()].map(([id, p]) => {
            const ag = agents.find((a) => a.id === id) || allAgents.find((a) => a.id === id);
            if (!ag) return null;
            const g = groupOf(ag);
            const color =
              g.accent === "orange" ? "var(--orange)" : g.accent === "violet" ? "var(--violet)" : g.accent === "green" ? "var(--green)" : "var(--orange-deep)";
            const isCore = id === "coordinator";
            const isSel = selected === id;
            return (
              <g key={id} className="vault-graph-node" onClick={() => onSelect(isSel ? null : id)}>
                <circle cx={p.x} cy={p.y} r={isCore ? 34 : 26} fill="var(--card)" stroke={isSel ? "var(--orange)" : color} strokeWidth={isSel ? 4 : 2.5} />
                <circle cx={p.x} cy={p.y} r={isCore ? 12 : 8} fill={color} opacity={0.85} />
                <text x={p.x} y={p.y + (isCore ? 52 : 44)} textAnchor="middle" className="vault-graph-label">
                  {ag.name}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="hint">Click a node to focus its links. Dashed lines show the declared reporting line when no task data exists.</div>
      </Card>

      <Card accent="orange">
        <div className="card-title">
          <ListChecks size={15} color="var(--orange)" /> Recorded handovers
        </div>
        <div className="list">
          {flows.length === 0 && <div className="empty">No handovers recorded yet.</div>}
          {flows.map((f) => (
            <div key={`${f.from}-${f.to}`} className="list-row" onClick={() => onSelect(f.from)} style={{ cursor: "pointer" }}>
              <div className="grow">
                <div className="title">
                  {agentLabel(f.from)} <span aria-hidden="true">→</span> {agentLabel(f.to)}
                </div>
                <div className="sub">{f.count} recorded {f.count === 1 ? "handover" : "handovers"} · last {timeAgo(f.lastAt)}</div>
              </div>
              <Chip tone="orange">{f.count}</Chip>
            </div>
          ))}
        </div>
        <div className="hint" style={{ marginTop: 10 }}>
          One task in the system has {tasks.filter((t) => t.plan?.steps?.length).length} recorded plan
          {tasks.filter((t) => t.plan?.steps?.length).length === 1 ? "" : "s"}. Handovers come from those plans only.
        </div>
      </Card>
    </div>
  );
}

function PerformanceView({
  agents,
  tasks,
  states,
  onSelect,
}: {
  agents: AgentInfo[];
  tasks: Task[];
  states: Record<string, string>;
  onSelect: (id: string) => void;
}) {
  const rows = agents.map((a) => ({ agent: a, stats: agentStats(tasks, a.id) }));
  const anyData = rows.some((r) => r.stats.assigned > 0);
  return (
    <Card accent="green">
      <div className="card-title">
        <Gauge size={15} color="var(--green)" /> Performance from real task steps
      </div>
      <div className="card-sub">
        These numbers are counted from the plan steps in your task history. No estimated or sample values are shown.
      </div>
      <div className="vault-table-wrap">
        <table className="vault-table">
          <thead>
            <tr>
              <th>Agent</th>
              <th>Group</th>
              <th>Status</th>
              <th>Steps</th>
              <th>Done</th>
              <th>Failed</th>
              <th>Avg time</th>
              <th>Last activity</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ agent, stats }) => (
              <tr key={agent.id} onClick={() => onSelect(agent.id)} className="vault-table-row">
                <td><strong>{agent.name}</strong></td>
                <td>{groupOf(agent).label}</td>
                <td><Chip tone={stateTone(states[agent.id] || "sleeping") || undefined}>{states[agent.id] || "sleeping"}</Chip></td>
                <td>{stats.assigned}</td>
                <td>{stats.done}</td>
                <td>{stats.failed}</td>
                <td>{formatDuration(stats.avgMs)}</td>
                <td>{stats.lastAt ? timeAgo(stats.lastAt) : "No activity yet"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!anyData && <div className="empty" style={{ marginTop: 12 }}>No task step has run yet. Start one task to fill this table.</div>}
    </Card>
  );
}

function Inspector({
  agent,
  state,
  tasks,
  agents,
  flows,
  onClose,
  onActivity,
}: {
  agent: AgentInfo;
  state: string;
  tasks: Task[];
  agents: AgentInfo[];
  flows: ReturnType<typeof handovers>;
  onClose: () => void;
  onActivity: () => void;
}) {
  const stats = agentStats(tasks, agent.id);
  const group = groupOf(agent);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const links = collaboratorsFor(tasks, agent.id);
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name || agentLabel(id);
  const upstream = links.upstream.map((r) => ({ ...r, label: nameOf(r.from) }));
  const downstream = links.downstream.map((r) => ({ ...r, label: nameOf(r.to) }));
  // The real agent chain of the latest task this agent took part in.
  const flowTask = stats.current?.task || stats.history[0]?.task || null;
  const flowSteps = flowTask?.plan?.steps || [];

  return (
    <motion.aside
      className="vault-inspector"
      role="dialog"
      aria-label={`${agent.name} agent profile`}
      initial={{ x: 40, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: 40, opacity: 0 }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
    >
      <div className="vault-inspector-head">
        <div>
          <div className="eyebrow">{group.label}</div>
          <h3>{agent.name} agent profile</h3>
        </div>
        <div className="spacer" />
        <button className="win-btn" onClick={onClose} aria-label="Close inspector">
          <X size={16} />
        </button>
      </div>

      <div className="row" style={{ gap: 8, marginTop: 6 }}>
        <Chip tone={stateTone(state) || undefined}>{state}</Chip>
        {agent.id === "coordinator" && <Chip tone="violet">Supervisor</Chip>}
      </div>
      <p className="vault-inspector-desc">{agent.role}. {stateCopy(state)}</p>

      <details open className="vault-details">
        <summary><Sparkles size={13} /> Responsibilities</summary>
        <ul className="vault-caps">
          {(agent.capabilities || []).map((c) => <li key={c}>{c}</li>)}
          {!agent.capabilities?.length && <li>No capabilities declared in the registry.</li>}
        </ul>
      </details>

      <details className="vault-details">
        <summary><Wrench size={13} /> Permitted tools</summary>
        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
          {(agent.tools || []).map((t) => <Chip key={t} tone="violet">{t}</Chip>)}
          {!agent.tools?.length && <span className="hint">No tools declared.</span>}
        </div>
      </details>

      <details open className="vault-details">
        <summary><Network size={13} /> Collaborators</summary>
        <div style={{ marginTop: 8 }}>
          <div className="hint">Receives work from</div>
          <div className="row wrap" style={{ gap: 6, margin: "5px 0 10px" }}>
            {upstream.map((f) => (
              <Chip key={f.from} tone="teal"><ArrowUpRight size={11} /> {f.label} ({f.count})</Chip>
            ))}
            {!upstream.length && <span className="hint">{agent.id === "coordinator" ? "You send the request." : "None recorded yet."}</span>}
          </div>
          <div className="hint">Hands work to</div>
          <div className="row wrap" style={{ gap: 6, margin: "5px 0 10px" }}>
            {downstream.map((f) => (
              <Chip key={f.to} tone="orange"><ArrowDownRight size={11} /> {f.label} ({f.count})</Chip>
            ))}
            {!downstream.length && <span className="hint">None recorded yet.</span>}
          </div>
          {agent.id !== "coordinator" && flows.some((f) => f.to === "verification" && f.from === agent.id) && (
            <div className="vault-verify-note">
              <ShieldCheck size={13} /> Verification checks this agent's output before the task can finish.
            </div>
          )}
        </div>
      </details>

      {flowTask && (
        <details open className="vault-details">
          <summary><Network size={13} /> Task flow in this run</summary>
          <div className="vault-flow" aria-label="Agent order in the current task">
            {flowSteps.map((s, i) => (
              <span key={s.id} className="vault-flow-item">
                <span className={`vault-flow-chip ${s.status} ${s.agentId === agent.id ? "here" : ""}`}>
                  {nameOf(s.agentId)}
                </span>
                {i < flowSteps.length - 1 && <span className="vault-flow-arrow" aria-hidden="true">→</span>}
              </span>
            ))}
          </div>
          <div className="hint" style={{ marginTop: 6 }}>
            {flowTask.instruction.slice(0, 70)}… · {flowTask.status}
          </div>
        </details>
      )}

      <details open className="vault-details">
        <summary><Activity size={13} /> Current and recent work</summary>
        {stats.current ? (
          <div className="vault-now">
            <div className="title">{stats.current.task.instruction}</div>
            <div className="sub">{stats.current.step.title} · {stats.current.step.detail}</div>
          </div>
        ) : (
          <div className="hint" style={{ marginTop: 8 }}>No active step. Standing by.</div>
        )}
        <div className="list" style={{ marginTop: 8 }}>
          {stats.history.map((r) => (
            <div key={`${r.task.id}-${r.step.id}`} className="list-row">
              <div className="grow">
                <div className="title">{r.step.title}</div>
                <div className="sub">{r.task.instruction.slice(0, 44)}… · {r.step.status}</div>
              </div>
              <Chip tone={r.step.status === "done" ? "teal" : r.step.status === "failed" ? "coral" : "orange"}>{r.step.status}</Chip>
            </div>
          ))}
          {!stats.history.length && <div className="empty">No recorded step for this agent yet.</div>}
        </div>
      </details>

      <details className="vault-details">
        <summary><Clock size={13} /> Statistics</summary>
        <div className="vault-stat-grid">
          <div><span>Steps assigned</span><strong>{stats.assigned}</strong></div>
          <div><span>Steps done</span><strong>{stats.done}</strong></div>
          <div><span>Steps failed</span><strong>{stats.failed}</strong></div>
          <div><span>Average step time</span><strong>{formatDuration(stats.avgMs)}</strong></div>
          <div><span>Last activity</span><strong>{stats.lastAt ? timeAgo(stats.lastAt) : "None"}</strong></div>
        </div>
      </details>

      <div className="row" style={{ gap: 8, marginTop: 14 }}>
        <Button variant="primary" size="sm" onClick={onActivity}>View on Monitor</Button>
        <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
      </div>
    </motion.aside>
  );
}
