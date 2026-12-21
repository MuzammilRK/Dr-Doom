import type { AgentInfo, PlanStep, Task } from "./types";

/**
 * Agent Vault helpers.
 *
 * Groups, stats and handovers all come from the registry and recorded task
 * plans. Nothing here invents a metric: if the data is missing, the value is
 * null and the UI says so.
 */

export type AgentGroupId = "core" | "input" | "content" | "quality";
export type AgentAccent = "orange" | "violet" | "green" | "sun";

export interface AgentGroup {
  id: AgentGroupId;
  label: string;
  hint: string;
  accent: AgentAccent;
  hex: number;
}

export const AGENT_GROUPS: AgentGroup[] = [
  { id: "core", label: "Core intelligence", hint: "Victor plans, assigns and recovers", accent: "orange", hex: 0xef862f },
  { id: "input", label: "Input and knowledge", hint: "Reads the material and finds the facts", accent: "violet", hex: 0x7957b5 },
  { id: "content", label: "Content and delivery", hint: "Writes the report and the deck", accent: "sun", hex: 0xdb7222 },
  { id: "quality", label: "Quality and recovery", hint: "Checks the result, Victor repairs it", accent: "green", hex: 0x36986b },
];

export function groupOf(agent: AgentInfo): AgentGroup {
  const byId = AGENT_GROUPS.find((g) => g.id === agent.group);
  if (byId) return byId;
  if (agent.id === "coordinator") return AGENT_GROUPS[0];
  if (agent.id === "verification") return AGENT_GROUPS[3];
  if (agent.id === "writer" || agent.id === "presentation") return AGENT_GROUPS[2];
  return AGENT_GROUPS[1];
}

export function agentIdAlias(id: string): string {
  return id === "coordinator" ? "Victor" : id;
}

export interface StepRecord {
  task: Task;
  step: PlanStep;
}

export interface AgentStats {
  /** Steps given to this agent in your recorded tasks. */
  assigned: number;
  done: number;
  failed: number;
  running: boolean;
  /** Mean of started → ended times, in ms. Null when no step has finished. */
  avgMs: number | null;
  lastAt: string | null;
  current: { task: Task; step: PlanStep } | null;
  history: StepRecord[];
}

export function agentStats(tasks: Task[], agentId: string): AgentStats {
  const records: StepRecord[] = [];
  for (const task of tasks) {
    for (const step of task.plan?.steps || []) {
      if (step.agentId === agentId) records.push({ task, step });
    }
  }
  const done = records.filter((r) => r.step.status === "done");
  const failed = records.filter((r) => r.step.status === "failed");
  const durations = done
    .filter((r) => r.step.startedAt && r.step.endedAt)
    .map((r) => new Date(r.step.endedAt!).getTime() - new Date(r.step.startedAt!).getTime())
    .filter((ms) => Number.isFinite(ms) && ms >= 0);
  const stamps = records
    .flatMap((r) => [r.step.endedAt, r.step.startedAt])
    .filter((v): v is string => Boolean(v));
  const current = records.find((r) => r.step.status === "running") || null;
  return {
    assigned: records.length,
    done: done.length,
    failed: failed.length,
    running: Boolean(current),
    avgMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
    lastAt: stamps.length ? stamps.sort().at(-1)! : null,
    current,
    history: records
      .filter((r) => r.step.startedAt)
      .sort((a, b) => new Date(b.step.startedAt!).getTime() - new Date(a.step.startedAt!).getTime())
      .slice(0, 8),
  };
}

export interface Handover {
  from: string;
  to: string;
  count: number;
  lastAt: string;
}

/**
 * Handovers observed in your recorded plans: a step from one agent followed by
 * a step from another agent in the same task. Real dependencies, no guesses.
 */
export function handovers(tasks: Task[]): Handover[] {
  const map = new Map<string, Handover>();
  for (const task of tasks) {
    const steps = (task.plan?.steps || []).filter((s) => s.startedAt);
    for (let i = 0; i < steps.length - 1; i++) {
      const from = steps[i].agentId;
      const to = steps[i + 1].agentId;
      if (from === to) continue;
      const key = `${from}->${to}`;
      const at = steps[i + 1].startedAt || steps[i].startedAt || task.updatedAt;
      const row = map.get(key);
      if (row) {
        row.count += 1;
        if (at > row.lastAt) row.lastAt = at;
      } else {
        map.set(key, { from, to, count: 1, lastAt: at });
      }
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from));
}

export function collaboratorsFor(tasks: Task[], agentId: string) {
  const rows = handovers(tasks);
  return {
    upstream: rows.filter((r) => r.to === agentId),
    downstream: rows.filter((r) => r.from === agentId),
  };
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return "No data";
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
}

export type AgentLiveState = "working" | "standby" | "sleeping" | "waiting" | "failed" | "recovering";

export function stateTone(state: string): "orange" | "teal" | "violet" | "coral" | "sun" | "" {
  if (state === "working") return "orange";
  if (state === "standby") return "teal";
  if (state === "waiting") return "sun";
  if (state === "failed") return "coral";
  if (state === "recovering") return "orange";
  return "violet";
}

export function stateCopy(state: string): string {
  switch (state) {
    case "working":
      return "Working now on a real step.";
    case "standby":
      return "Awake and ready. Victor calls it when needed.";
    case "waiting":
      return "Waiting for your approval.";
    case "failed":
      return "A step failed. Victor is repairing it.";
    case "recovering":
      return "Recovering. Finished steps are kept.";
    default:
      return "Sleeping. Victor wakes it only when a task needs it.";
  }
}
