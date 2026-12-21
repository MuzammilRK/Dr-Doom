/**
 * Victor workflow map.
 *
 * This is the orchestration flow shown in docs/architecture/victor-workflow.webp.
 * The diagram is redrawn here in the app palette so it stays sharp, and every
 * box links to the real agent that runs it. Nothing here invents a step:
 * each node matches the coordinator flow in the engine.
 */

export type WorkflowNodeKind = "step" | "decision" | "terminal";

export interface WorkflowNode {
  id: string;
  label: string;
  /** [centre x, centre y, width, height] in the diagram viewBox. */
  box: [number, number, number, number];
  kind: WorkflowNodeKind;
  /** Registry agent ids that run this step. "user" means you. Empty means the selected specialists. */
  agents: string[];
  description: string;
}

export interface WorkflowEdge {
  from: string;
  to: string;
  /** SVG path in the diagram viewBox. */
  path: string;
  label?: string;
  labelAt?: [number, number];
}

export const WORKFLOW_SIZE = { w: 1060, h: 740 };

export const WORKFLOW_NODES: WorkflowNode[] = [
  {
    id: "memory",
    label: "Check memory and conversation",
    box: [370, 36, 176, 48],
    kind: "step",
    agents: ["coordinator"],
    description: "Victor reads the saved memory and the current conversation first, so a follow-up request keeps its context.",
  },
  {
    id: "capabilities",
    label: "Check available capabilities",
    box: [370, 110, 166, 46],
    kind: "step",
    agents: ["coordinator"],
    description: "Victor checks which agents and tools are enabled before it builds a plan.",
  },
  {
    id: "enough",
    label: "Enough information?",
    box: [370, 180, 156, 42],
    kind: "decision",
    agents: ["coordinator"],
    description: "Victor decides if the request has enough detail to act on. If not, it asks you first.",
  },
  {
    id: "voice",
    label: "Voice instruction",
    box: [105, 265, 132, 40],
    kind: "step",
    agents: ["coordinator"],
    description: "The request can start as a spoken instruction when voice input is enabled.",
  },
  {
    id: "ask",
    label: "Ask naturally",
    box: [250, 265, 132, 40],
    kind: "step",
    agents: ["coordinator"],
    description: "When a detail is missing, Victor asks one short question in natural language. It does not guess.",
  },
  {
    id: "understand",
    label: "Victor understands intention",
    box: [105, 348, 178, 52],
    kind: "step",
    agents: ["coordinator"],
    description: "Victor states what you want and why, then returns to memory with the missing detail.",
  },
  {
    id: "plan",
    label: "Create task plan",
    box: [390, 262, 150, 44],
    kind: "step",
    agents: ["coordinator"],
    description: "Victor creates the task plan. Each step names one agent and one expected output.",
  },
  {
    id: "permissions",
    label: "Check permissions",
    box: [410, 346, 140, 44],
    kind: "step",
    agents: ["coordinator"],
    description: "Victor checks the permission level of each step against your settings and the tool allow-list.",
  },
  {
    id: "approval",
    label: "Approval needed?",
    box: [610, 262, 150, 42],
    kind: "decision",
    agents: ["coordinator", "user"],
    description: "Victor checks if a step needs your approval before it runs.",
  },
  {
    id: "pause",
    label: "Ask boss and pause",
    box: [525, 406, 148, 44],
    kind: "step",
    agents: ["coordinator"],
    description: "Victor pauses the task and shows you the step that needs approval. The task waits for your answer.",
  },
  {
    id: "halt",
    label: "Halt and retain task",
    box: [480, 538, 150, 44],
    kind: "terminal",
    agents: ["coordinator"],
    description: "If you reject the step, the task stops. It stays saved, so you can review or resume it later.",
  },
  {
    id: "execute",
    label: "Execute",
    box: [620, 538, 100, 44],
    kind: "step",
    agents: ["coordinator"],
    description: "The approved work moves to the specialist agents.",
  },
  {
    id: "select",
    label: "Select specialist agents",
    box: [620, 614, 156, 44],
    kind: "step",
    agents: ["coordinator"],
    description: "Victor selects the specialist agents that the plan needs. Other agents stay idle.",
  },
  {
    id: "steps",
    label: "Execute task steps",
    box: [712, 690, 132, 44],
    kind: "step",
    agents: [],
    description: "Each selected agent runs its own steps. The Agent Vault shows the real handovers of each run.",
  },
  {
    id: "verify",
    label: "Verify results",
    box: [930, 400, 128, 44],
    kind: "step",
    agents: ["verification"],
    description: "The verification agent checks each result against the request and the plan before the task can finish.",
  },
  {
    id: "correct",
    label: "Correct?",
    box: [930, 470, 104, 42],
    kind: "decision",
    agents: ["coordinator", "verification"],
    description: "Victor reads the verification result and decides if the output is correct.",
  },
  {
    id: "repair",
    label: "Diagnose and repair",
    box: [795, 606, 152, 44],
    kind: "step",
    agents: ["coordinator"],
    description: "If the result is wrong, the fault is diagnosed and repaired, then the steps run again.",
  },
  {
    id: "report",
    label: "Report completion",
    box: [955, 606, 148, 44],
    kind: "step",
    agents: ["coordinator"],
    description: "Victor reports the completed result, with the files and steps of the task.",
  },
  {
    id: "remain",
    label: "Remain in conversation",
    box: [955, 690, 164, 44],
    kind: "terminal",
    agents: ["coordinator"],
    description: "Victor stays in the conversation and keeps the context for your next request.",
  },
];

export const WORKFLOW_EDGES: WorkflowEdge[] = [
  { from: "memory", to: "capabilities", path: "M370,60 V87" },
  { from: "capabilities", to: "enough", path: "M370,133 V159" },
  { from: "enough", to: "ask", path: "M292,180 H250 V245", label: "No", labelAt: [262, 180] },
  { from: "enough", to: "voice", path: "M250,180 H105 V245" },
  { from: "enough", to: "plan", path: "M370,201 V240", label: "Yes", labelAt: [370, 220] },
  { from: "voice", to: "understand", path: "M105,285 V322" },
  { from: "ask", to: "understand", path: "M250,285 V304 H140 V322" },
  { from: "understand", to: "memory", path: "M16,348 H8 V36 H282" },
  { from: "plan", to: "permissions", path: "M400,284 V324" },
  { from: "permissions", to: "approval", path: "M480,346 H508 V262 H535" },
  { from: "approval", to: "pause", path: "M610,283 V340 H525 V384", label: "Yes", labelAt: [610, 312] },
  {
    from: "approval",
    to: "execute",
    path: "M685,262 H760 V490 H645 V516",
    label: "No",
    labelAt: [760, 392],
  },
  { from: "pause", to: "halt", path: "M525,428 V480 H480 V516", label: "Rejected", labelAt: [525, 452] },
  { from: "pause", to: "execute", path: "M599,406 H620 V516", label: "Approved", labelAt: [620, 466] },
  { from: "execute", to: "select", path: "M620,560 V592" },
  { from: "select", to: "steps", path: "M620,636 V652 H712 V668" },
  { from: "steps", to: "verify", path: "M700,668 V440 H820 V400 H866" },
  { from: "verify", to: "correct", path: "M930,422 V449" },
  { from: "correct", to: "repair", path: "M878,470 H795 V584", label: "No", labelAt: [836, 470] },
  { from: "repair", to: "steps", path: "M795,628 V648 H740 V668" },
  { from: "correct", to: "report", path: "M945,491 V584", label: "Yes", labelAt: [945, 540] },
  { from: "report", to: "remain", path: "M955,628 V668" },
];

export function workflowNode(id: string): WorkflowNode | undefined {
  return WORKFLOW_NODES.find((n) => n.id === id);
}

export function workflowLinks(id: string): { incoming: WorkflowNode[]; outgoing: WorkflowEdge[] } {
  const incoming = WORKFLOW_EDGES.filter((e) => e.to === id)
    .map((e) => workflowNode(e.from))
    .filter((n): n is WorkflowNode => Boolean(n));
  const outgoing = WORKFLOW_EDGES.filter((e) => e.from === id);
  return { incoming, outgoing };
}
