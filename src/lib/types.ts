export type Page =
  | "home"
  | "new-task"
  | "monitor"
  | "intelligence"
  | "reliability"
  | "automation"
  | "commands"
  | "voice"
  | "analysis"
  | "vault"
  | "agents"
  | "files"
  | "history"
  | "memory"
  | "devices"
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
  /** True when the key is in the secure vault. The raw key never reaches the UI. */
  hasElevenLabsKey?: boolean;
  elevenKeyMask?: string;
  /** ElevenLabs model and voice shaping. */
  ttsModel?: string;
  voiceStability?: number;
  voiceSimilarity?: number;
  voiceStyle?: number;
  /** Windows fallback runs only when the user turns it on. */
  voiceFallbackEnabled?: boolean;
  /** Wake-word sensitivity: 0.2 strict … 0.95 loose. */
  wakeSensitivity?: number;
  /** Voice pointer settings and its priority against the gesture pointer. */
  voicePointer?: {
    speed?: number;
    stepPx?: number;
    smoothMs?: number;
    scrollStep?: number;
    priority?: "voice" | "gesture";
    feedback?: boolean;
  };
  voicePointerFeedback?: boolean;
  pointerPriority?: "voice" | "gesture";
  llmKey: string;
  llmBaseUrl: string;
  llmModel: string;
  /** auto | ollama | llamacpp | openai */
  llmProvider?: string;
  /** Start the local wake-word loop with the app. */
  alwaysListening?: boolean;
  /** Chosen microphone device id. Empty means the Windows default. */
  audioInputId?: string;
  /** Clean speech with the local GTCRN denoiser before recognition. */
  noiseSuppression?: boolean;
  /** Check speech against the enrolled local voice profile. */
  speakerRecognition?: boolean;
  /** 0.2 strict … 0.95 loose voice match sensitivity. */
  speakerSensitivity?: number;
  /** Optional SearXNG instance for structured web results. */
  webSearxngUrl?: string;
  /** Ollama keep-alive, for example "5m" or "30m". */
  llmKeepAlive?: string;
  /** Optional installed fallback model name. */
  llmFallbackModel?: string;
  llmTimeoutMs?: number;
  llmLoadTimeoutMs?: number;
  llmFirstTokenTimeoutMs?: number;
  llmIdleTimeoutMs?: number;
  /** Extra folders or drives the user approved for file access. */
  approvedFolders?: string[];
  /** Apps Victor may type into after checking the window in front. */
  textAllowedApps?: string[];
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
  date?: string;
  provider?: string;
}

export interface Contact {
  id: string;
  name: string;
  phone: string;
  aliases?: string[];
  createdAt?: string;
}

export interface FileHit {
  path: string;
  name: string;
  dir?: string;
  ext?: string;
  size?: number;
  mtimeMs?: number;
  snippet?: string;
}

export interface FileIndexStatus {
  ok: boolean;
  building: boolean;
  files: number;
  contentIndexed: number;
  builtAt: string | null;
  truncated: boolean;
  lastError?: string;
  roots: { path: string; name: string; kind: string }[];
}

export interface FileSearchResult {
  ok: boolean;
  query: string;
  total?: number;
  files: FileHit[];
  error?: string;
  note?: string;
}

export interface ModelHealth {
  ok: boolean;
  provider: string;
  model: string;
  state: string;
  manager?: {
    state: string;
    wantedModel: string;
    wantedInstalled: boolean;
    installed: string[];
    fallback: string;
    keepAlive: string;
    recommended: string;
    activeRequests: number;
  };
  error?: string;
}

export interface MemoryFact {
  id: string;
  text: string;
  kind: string;
  source: string;
  createdAt: string;
}

export interface WritingSample {
  id: string;
  text: string;
  createdAt: string;
}

export interface WritingStyle {
  samples: number;
  avgWords: number;
  avgChars: number;
  contractions: boolean;
  emoji: boolean;
  exclamation: boolean;
  question: boolean;
  greetings: string[];
  closings: string[];
  tone: string;
  lowercaseStart: boolean;
}

export interface MemoryState {
  ok: boolean;
  memoryEnabled: boolean;
  facts: MemoryFact[];
  samples: WritingSample[];
  summaries: { id: string; text: string; createdAt: string }[];
  style: WritingStyle;
  styleGuide: string;
  conversationTurns: number;
}

export interface IntegrationSource {
  id: string;
  name: string;
  mode: "active" | "installed" | "reference";
  role: string;
  usedBy: string;
  installed: boolean;
  folder: string;
}

export interface LlmStatus {
  ok: boolean;
  provider: string;
  model: string;
  hasCloudKey: boolean;
  capabilities: { cpus: number; totalMemGB: number; recommended: string };
  local: {
    ollama: { base: string; available: boolean; models: string[] };
    llamacpp: { base: string; available: boolean; models: string[] };
  };
  providers: { name: string; title: string; model: string; local: boolean; available: boolean }[];
  manager?: {
    state: string;
    wantedModel: string;
    wantedInstalled: boolean;
    installed: string[];
    fallback: string;
    keepAlive: string;
    recommended: string;
    activeRequests: number;
  };
}

export interface BackgroundSettings {
  startWithWindows: boolean;
  closeToTray: boolean;
  alwaysListening?: boolean;
  wakeWordAfterClose?: boolean;
  microphoneReleasedOnClose?: boolean;
}

export interface VadReport {
  ok: boolean;
  engine?: string;
  model?: string;
  local?: boolean;
  totalMs?: number;
  speechMs?: number;
  speechRatio?: number;
  segments?: number;
  speechDetected?: boolean;
  ms?: number;
  error?: string;
  reason?: string;
}

export interface SpeakerCheck {
  ok: boolean;
  enrolled: boolean;
  decision: "match" | "uncertain" | "none" | "skipped";
  score: number | null;
  threshold?: number;
  uncertainThreshold?: number;
  reason?: string;
  message?: string;
  model?: string;
  ms?: number;
  error?: string;
}

export interface SpeakerStatus {
  ok: boolean;
  engine?: string;
  model?: string;
  local?: boolean;
  loaded?: boolean;
  enrolled: boolean;
  samples?: number;
  updatedAt?: string | null;
  encrypted?: boolean;
  profileFile?: string;
  error?: string;
  reason?: string;
}

export interface AudioEngineStatus {
  ok: boolean;
  engine?: string;
  model?: string;
  local?: boolean;
  loaded?: boolean;
  error?: string;
  reason?: string;
}

export interface AudioStatus {
  ok: boolean;
  error?: string;
  vad?: AudioEngineStatus;
  denoise?: AudioEngineStatus;
  speaker?: SpeakerStatus;
  stt?: { ok: boolean; engine?: string; model?: string; local?: boolean; loaded?: boolean; lastMs?: number; error?: string; languages?: { code: string; label: string }[] } | null;
  wake?: { ok: boolean; engine?: string; model?: string; wakeWord?: string; local?: boolean; error?: string } | null;
}

export interface DeviceInfo {
  id: string;
  name: string;
  platform: string;
  osVersion: string;
  appVersion: string;
  capabilities: string[];
  permissions: Record<string, boolean>;
  battery: number | null;
  pairedAt: string | null;
  lastSeenAt: string | null;
  online: boolean;
  connectedAt: string | null;
  remoteAddress: string;
}

export interface DeviceTaskRow {
  taskId: string;
  capability: string;
  sourceDeviceId: string;
  sourceName?: string;
  targetDeviceId: string;
  targetName?: string;
  status: "sent" | "waiting-approval" | "done" | "failed" | "denied" | "timeout";
  parameters?: Record<string, unknown>;
  detail?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface PairInvite {
  ok: boolean;
  code?: string;
  port?: number;
  host?: string;
  addresses?: string[];
  expiresAt?: string;
  pairingText?: string;
  error?: string;
}

export interface DeviceApproval {
  approvalId: string;
  taskId: string;
  deviceId: string;
  deviceName?: string;
  capability: string;
  parameters?: Record<string, unknown>;
  expiresAt: string;
  status: string;
}

export interface DevicesSnapshot {
  ok: boolean;
  error?: string;
  gateway: {
    running: boolean;
    port: number;
    addresses: string[];
    host: string;
    error: string;
    pcDeviceId?: string;
    pcName?: string;
  };
  devices: DeviceInfo[];
  onlineCount: number;
  invites: { code: string; expiresAt: string }[];
  tasks: DeviceTaskRow[];
  approvals?: DeviceApproval[];
  capabilities?: { id: string; title: string; risk: string }[];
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
