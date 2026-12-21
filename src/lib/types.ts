export type Page =
  | "home"
  | "new-task"
  | "monitor"
  | "intelligence"
  | "reliability"
  | "automation"
  | "commands"
  | "analysis"
  | "vault"
  | "agents"
  | "files"
  | "history"
  | "settings";

export type SkillLevel = "safe" | "sensitive" | "high";

export interface SkillInfo {
  id: string;
  title: string;
  level: SkillLevel;
  args: string[];
  examples: string[];
}

export interface AutomationEntry {
  id: string;
  ts: string;
  userId?: string;
  action: string;
  title: string;
  level: SkillLevel;
  status: "ok" | "error" | "denied";
  detail: string;
  ms: number;
  undo?: { skill: string; args: Record<string, unknown> } | null;
}

export interface ApprovalRequest {
  id: string;
  userId: string;
  ts: string;
  skill: string;
  title: string;
  level: SkillLevel;
  detail: string;
  needsWord: boolean;
  args: Record<string, unknown>;
}

export interface AutomationResult {
  ok: boolean;
  status: "done" | "failed" | "needs-approval" | "blocked" | "unknown";
  reply: string;
  skill?: string;
  entry?: AutomationEntry;
  request?: ApprovalRequest;
}

export interface CommandPreview {
  ok: boolean;
  understood: boolean;
  text?: string;
  skill?: string;
  args?: Record<string, unknown>;
  title?: string;
  detail?: string;
  agent?: string;
  risk?: SkillLevel | "blocked";
  needsApproval?: boolean;
  blocked?: boolean;
  hint?: string;
  error?: string;
}

export interface RegistryApp {
  id: string;
  title: string;
  kind: string;
  status: "installed" | "not-found";
  detail: string;
}

export interface ConnectorInfo {
  id: string;
  title: string;
  kind: string;
  status: "connected" | "handoff" | "not-set-up" | "expired";
  note: string;
}

export interface CommandLibrary {
  ok: boolean;
  skills: SkillInfo[];
  apps: { ok: boolean; apps: RegistryApp[]; connectors: ConnectorInfo[]; installedCount: number };
}

export interface ReminderRow {
  id: string;
  userId?: string;
  text: string;
  dueAt: string;
  createdAt: string;
  done: boolean;
  notified?: boolean;
}

export interface SystemCheck {
  powershell: string;
  startApps: number;
  ffmpeg: boolean;
  browser: { open: boolean; url: string };
  folders: number;
}

export interface User {
  id: string;
  name: string;
  email: string;
  guest?: boolean;
}

export interface Prefs {
  theme: "light" | "dark";
  responseStyle: string;
  defaultFormat: string;
  language: string;
  voiceId: string;
  voiceSpeed: number;
  permissionLevel: "auto" | "ask" | "strict";
  memory: boolean;
  reduceMotion: boolean;
  lowGraphics: boolean;
  elevenLabsKey: string;
  llmKey: string;
  llmBaseUrl: string;
  llmModel: string;
  simulateRecovery: boolean;
  visionGestures?: boolean;
  visionStartWithApp?: boolean;
  callMe?: string;
  /** Saved hands-free pointer settings. */
  handsfree?: Record<string, unknown>;
}

export interface SurveyAnswers {
  callMe?: string;
  userType?: string;
  purpose?: string;
  language?: string;
  answerStyle?: string;
  tone?: string;
  learnStyle?: string;
  format?: string;
  theme?: string;
  permissionLevel?: string;
  voiceId?: string;
  remember?: boolean;
  completedAt?: string;
}

export interface Profile {
  survey: SurveyAnswers;
  prefs: Prefs;
}

export interface PlanStep {
  id: string;
  agentId: string;
  title: string;
  detail: string;
  status: "pending" | "running" | "done" | "failed";
  startedAt: string | null;
  endedAt: string | null;
}

export interface TaskFile {
  name: string;
  path: string;
  size: number;
}

export interface VerificationCheck {
  id: string;
  layer?: string;
  label: string;
  status: "pass" | "warn" | "fail" | "review";
  detail: string;
}

export interface Verification {
  score: number;
  passed?: number;
  total?: number;
  state?: "verified" | "needs_review" | "failed";
  canComplete?: boolean;
  failed?: string[];
  review?: string[];
  checks: VerificationCheck[];
  evidence: string[];
  issues: string[];
  verifiedAt: string;
}

export interface TaskSpecOutput {
  id: string;
  label: string;
  formats: string[];
}

export interface TaskSpec {
  objective: string;
  outputs: TaskSpecOutput[];
  constraints: string[];
  sources: { needed: boolean; provided: string[] };
  people: { name: string; email: string }[];
  delivery: { requested: boolean; recipient: string; email: string; channel: string };
  missing: { id: string; question: string }[];
  assumptions: string[];
  createdAt: string;
}

export interface PlanValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  checkedAt: string;
}

export interface CorrectionReport {
  id: string;
  scope: string;
  attempt: number;
  maxAttempts: number;
  problem: string;
  rootCause: string;
  evidence: string[];
  strategy: string;
  canRetry?: boolean;
  askUser?: boolean;
  at: string;
  outcome?: string;
  after?: number;
}

export interface TaskRevision {
  rev: number;
  kind: string;
  at: string;
  note: string;
  score: number;
}

export interface VerificationHistoryRow {
  rev: number;
  at: string;
  score: number;
  state: string;
  checks: VerificationCheck[];
}

export interface FinalReport {
  state: string;
  label: string;
  unresolved: string[];
  score?: number;
  at: string;
  canComplete?: boolean;
}

export interface FailureDiagnostics {
  type: string;
  label: string;
  hint: string;
  message: string;
}

export interface FeedbackItem {
  id: string;
  userId?: string;
  taskId?: string;
  text: string;
  key: string;
  value: string;
  scope: string;
  proposal: string;
  confidence: number;
  source: string;
  status: "pending" | "confirmed" | "task-only" | "dismissed";
  createdAt: string;
}

export interface OutputFile {
  id: string;
  taskId: string;
  userId: string;
  label: string;
  name: string;
  path: string;
  kind: string;
  size: number;
  createdAt: string;
  verified: boolean;
}

export interface Task {
  id: string;
  userId: string;
  userName: string;
  instruction: string;
  files: TaskFile[];
  status:
    | "received"
    | "planning"
    | "running"
    | "completed"
    | "needs_input"
    | "needs_review"
    | "partially_completed"
    | "failed"
    | "cancelled";
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  plan: { objective: string; steps: PlanStep[] } | null;
  currentStep?: string | null;
  outputs: OutputFile[];
  verification: Verification | null;
  recovery: number;
  recovering?: boolean;
  cancelled: boolean;
  summary?: string;
  error?: string;
  sourceSummary?: { words: number; files: string[]; ocrPages?: number };
  spec?: TaskSpec;
  planValidation?: PlanValidation;
  stages?: Record<string, string>;
  corrections?: CorrectionReport[];
  revisions?: TaskRevision[];
  verificationHistory?: VerificationHistoryRow[];
  finalReport?: FinalReport;
  clarification?: string[];
  failureDiagnostics?: FailureDiagnostics;
}

export interface AgentInfo {
  id: string;
  name: string;
  role: string;
  /** Functional group declared by the engine registry. */
  group?: string;
  /** What the agent can do, from the engine registry. */
  capabilities?: string[];
  /** Tools the agent may use, from the engine registry. */
  tools?: string[];
}

export interface AgentEvent {
  id: string;
  taskId: string;
  agentId: string;
  text: string;
  ts: string;
  state?: string;
}

export interface LoungeMessage {
  id: string;
  taskId: string;
  agentId: string;
  text: string;
  kind: "talk" | "error" | "verify";
  ts: string;
}

export interface AuditEntry {
  id: string;
  ts: string;
  userId?: string;
  taskId?: string;
  agentId?: string;
  action: string;
  status: string;
  detail?: string;
}

export interface UsageEntry {
  id: string;
  ts: string;
  kind: string;
  amount: number;
}

export interface Lesson {
  id: string;
  taskId: string;
  userId: string;
  text: string;
  createdAt: string;
}

export interface AppData {
  user: User | null;
  profile: Profile | null;
  tasks: Task[];
  files: OutputFile[];
  audit: AuditEntry[];
  automation?: AutomationEntry[];
  lounge: LoungeMessage[];
  usage: UsageEntry[];
  lessons: Lesson[];
  feedback?: FeedbackItem[];
  agents: AgentInfo[];
  version: string;
  platform: string;
}

export interface DesktopAction {
  type: "open_url" | "open_app";
  url?: string;
  app?: string;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface RadhaAction {
  type: string;
  page?: string;
  instruction?: string;
  theme?: "light" | "dark";
  sources?: SearchResult[];
  on?: boolean;
  delta?: number;
}
