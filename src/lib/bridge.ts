import type {
  AppData,
  ApprovalRequest,
  AutomationEntry,
  AutomationResult,
  CommandLibrary,
  CommandPreview,
  DesktopAction,
  ReminderRow,
  RadhaAction,
  SearchResult,
  SkillInfo,
  SystemCheck,
} from "./types";

export type BootstrapData = AppData;

export interface RadhaBridge {
  bootstrap(): Promise<BootstrapData>;
  login(creds: { email: string; password: string }): Promise<{ ok: boolean; error?: string; data?: BootstrapData }>;
  register(creds: { name: string; email: string; password: string }): Promise<{ ok: boolean; error?: string; data?: BootstrapData }>;
  guest(): Promise<{ ok: boolean; data?: BootstrapData }>;
  logout(): Promise<{ ok: boolean; data?: BootstrapData }>;
  saveSurvey(survey: Record<string, unknown>): Promise<{ ok: boolean; data?: BootstrapData }>;
  savePrefs(patch: Record<string, unknown>): Promise<{ ok: boolean; data?: BootstrapData }>;
  pickFiles(): Promise<{ ok: boolean; files: { name: string; path: string; size: number }[] }>;
  startTask(payload: { instruction: string; files: { name: string; path: string; size: number }[] }): Promise<{ ok: boolean; error?: string; task?: unknown }>;
  cancelTask(taskId: string): Promise<{ ok: boolean }>;
  reply(text: string): Promise<{ reply: string; action?: RadhaAction; sources?: SearchResult[] }>;
  lookAt(image: string): Promise<{ ok: boolean; text?: string; error?: string; reason?: string }>;
  autoSkills(): Promise<{ ok: boolean; skills: SkillInfo[] }>;
  autoCheck(): Promise<{ ok: boolean; system: SystemCheck }>;
  autoRun(text: string): Promise<AutomationResult>;
  autoApprove(payload: { id: string; word?: string }): Promise<AutomationResult>;
  autoDeny(id: string): Promise<{ ok: boolean; reply?: string }>;
  autoHistory(): Promise<{ ok: boolean; rows: AutomationEntry[] }>;
  autoWaiting(): Promise<{ ok: boolean; rows: ApprovalRequest[] }>;
  autoStop(): Promise<{ ok: boolean }>;
  commandPreview(text: string): Promise<CommandPreview>;
  commandRun(text: string): Promise<AutomationResult>;
  commandLibrary(): Promise<CommandLibrary>;
  reminders(): Promise<{ ok: boolean; rows: ReminderRow[] }>;
  feedbackSubmit(payload: { text: string; taskId?: string }): Promise<{ ok: boolean; item?: import("./types").FeedbackItem; error?: string }>;
  feedbackConfirm(payload: { id: string; accept: boolean; remember?: boolean }): Promise<{ ok: boolean; item?: import("./types").FeedbackItem; error?: string }>;
  feedbackDelete(id: string): Promise<{ ok: boolean }>;
  search(query: string): Promise<{ ok: boolean; results: SearchResult[]; error?: string }>;
  speak(payload: { text: string; voiceId?: string; speed?: number }): Promise<{ ok: boolean; audio?: string; mime?: string; reason?: string; error?: string; provider?: string; voice?: string }>;
  transcribe(payload: { audio: string; mime?: string; sampleRate?: number; language?: string }): Promise<{ ok: boolean; text?: string; error?: string; reason?: string; local?: boolean; engine?: string; model?: string; ms?: number }>;
  speechStatus(): Promise<{ ok: boolean; engine?: string; model?: string; local?: boolean; loaded?: boolean; error?: string; reason?: string; languages?: { code: string; label: string }[] }>;
  voices(): Promise<{
    ok: boolean;
    voices: { id: string; name: string; gender?: string; accent?: string; category?: string; previewUrl?: string }[];
    quota?: { tier: string; used: number; limit: number; remaining: number; resetAt: string | null } | null;
    error?: string;
    reason?: string;
  }>;
  systemVoices(): Promise<{ ok: boolean; voices: { id: string; name: string; fullName?: string; gender?: string; language?: string }[] }>;
  desktopAction(payload: { action: DesktopAction; approved: boolean }): Promise<{ ok: boolean; detail?: string; error?: string }>;
  allowedApps(): Promise<string[]>;
  pointerMove(point: { x: number; y: number }): void;
  pointerDown(button?: PointerButton): Promise<{ ok: boolean; skipped?: boolean; held?: { left: boolean; right: boolean }; error?: string }>;
  pointerUp(button?: PointerButton): Promise<{ ok: boolean; skipped?: boolean; held?: { left: boolean; right: boolean } }>;
  /** Release every mouse button. Used by stop, pause and the emergency stop. */
  pointerReleaseAll(): Promise<{ ok: boolean; released?: boolean }>;
  pointerClick(): Promise<{ ok: boolean }>;
  pointerDouble(): Promise<{ ok: boolean }>;
  pointerRight(): Promise<{ ok: boolean }>;
  pointerWheel(delta: number): Promise<{ ok: boolean; error?: string }>;
  pointerMoveBy(step: { dx: number; dy: number }): Promise<{ ok: boolean; x?: number; y?: number; error?: string }>;
  pointerInfo(): Promise<{ ok: boolean; ready: boolean; running: boolean; screen: { width: number; height: number; scale: number }; displays: number; held?: { left: boolean; right: boolean }; error?: string }>;
  pointerStop(): Promise<{ ok: boolean }>;
  pointerButtons?(): Promise<{ ok: boolean; left: boolean; right: boolean }>;
  revealFile(path: string): Promise<{ ok: boolean }>;
  openFile(path: string): Promise<{ ok: boolean; error?: string }>;
  openExternal(url: string): Promise<void>;
  minimize(): Promise<void>;
  maximize(): Promise<void>;
  close(): Promise<void>;
  onEvent(cb: (event: RadhaEvent) => void): () => void;
}

export type RadhaEvent =
  | { type: "task:created"; task: import("./types").Task }
  | { type: "task:update"; task: import("./types").Task }
  | { type: "task:done"; task: import("./types").Task }
  | { type: "task:error"; taskId: string; error: string }
  | { type: "agent:event"; event: import("./types").AgentEvent }
  | { type: "lounge"; message: import("./types").LoungeMessage }
  | { type: "audit"; entry: import("./types").AuditEntry }
  | { type: "file:new"; file: import("./types").OutputFile }
  | { type: "lesson"; lesson: import("./types").Lesson }
  | { type: "vision:gesture"; gesture: string; confidence: number; ts: string }
  | { type: "auto:done"; entry: AutomationEntry }
  | { type: "auto:approval"; request: ApprovalRequest }
  | { type: "reminder:due"; reminder: ReminderRow }
  | { type: "handsfree:stop"; reason: string; ts: string };

export type PointerButton = "left" | "right";

declare global {
  interface Window {
    radha: RadhaBridge;
  }
}

export const bridge = (): RadhaBridge => window.radha;
export const isDesktop = typeof window !== "undefined" && !!window.radha;
