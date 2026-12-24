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
  reply(text: string): Promise<{ reply: string; action?: RadhaAction; sources?: SearchResult[]; meta?: Record<string, unknown>; preview?: Record<string, unknown>; files?: import("./types").FileHit[]; auto?: AutomationResult }>;
  wakeStatus?(): Promise<{ ok: boolean; engine?: string; model?: string; wakeWord?: string; local?: boolean; loaded?: boolean; reason?: string; error?: string }>;
  wakeStart?(payload?: { sensitivity?: number }): Promise<{ ok: boolean; error?: string }>;
  wakeStop?(): Promise<{ ok: boolean }>;
  wakeReset?(): Promise<{ ok: boolean }>;
  wakeChunk?(audio: string): void;
  wakeServiceStatus?(): Promise<WakeServiceStatus>;
  wakeServiceStart?(payload?: { sensitivity?: number; deviceId?: string; noiseSuppression?: boolean }): Promise<WakeServiceStatus>;
  wakeServiceResume?(payload?: { sensitivity?: number; deviceId?: string; noiseSuppression?: boolean }): Promise<WakeServiceStatus>;
  wakeServiceStop?(): Promise<WakeServiceStatus>;
  audioStatus?(): Promise<import("./types").AudioStatus>;
  speakerEnroll?(payload: { samples: string[]; sampleRate?: number }): Promise<{ ok: boolean; error?: string; consistency?: number; samples?: number; status?: import("./types").SpeakerStatus }>;
  speakerVerify?(payload: { audio: string; sampleRate?: number; speakerSensitivity?: number }): Promise<import("./types").SpeakerCheck>;
  speakerDelete?(): Promise<{ ok: boolean; status?: import("./types").SpeakerStatus; error?: string }>;
  audioAnalyze?(payload: { audio: string; sampleRate?: number }): Promise<import("./types").VadReport>;
  llmStatus?(): Promise<import("./types").LlmStatus>;
  llmModels?(): Promise<unknown>;
  llmHealth?(): Promise<import("./types").ModelHealth>;
  llmWarmup?(payload?: { model?: string }): Promise<{ ok: boolean; model?: string; ms?: number; loadMs?: number; detail?: string; error?: string; code?: string }>;
  llmCancel?(): Promise<{ ok: boolean; cancelled?: number }>;
  research?(query: string): Promise<{ ok: boolean; query?: string; summary?: string; sources?: SearchResult[]; error?: string }>;
  contactsList?(): Promise<{ ok: boolean; contacts: import("./types").Contact[] }>;
  contactsAdd?(payload: { name: string; phone: string; aliases?: string[] }): Promise<{ ok: boolean; error?: string; contact?: import("./types").Contact }>;
  contactsRemove?(id: string): Promise<{ ok: boolean; removed?: number }>;
  filesStatus?(): Promise<import("./types").FileIndexStatus>;
  filesDrives?(): Promise<{ ok: boolean; drives: { path: string; name: string; label: string; type: string; size: number; free: number; ready: boolean; approved?: boolean }[] }>;
  filesPickFolder?(): Promise<{ ok: boolean; error?: string; canceled?: boolean; folders?: { path: string; name: string; kind: string }[] }>;
  filesApprove?(folderPath: string): Promise<{ ok: boolean; error?: string; folders?: { path: string; name: string; kind: string }[] }>;
  filesRemoveApproved?(folderPath: string): Promise<{ ok: boolean; folders?: { path: string; name: string; kind: string }[] }>;
  filesRebuildIndex?(payload?: { content?: boolean }): Promise<import("./types").FileIndexStatus>;
  filesSearch?(payload: { query: string; limit?: number; content?: boolean }): Promise<import("./types").FileSearchResult>;
  filesRead?(payload: { path: string; maxChars?: number }): Promise<{ ok: boolean; name?: string; path?: string; kind?: string; text?: string; error?: string; note?: string }>;
  filesOpenPath?(filePath: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  textActiveWindow?(): Promise<{ process: string; title: string }>;
  memoryGet?(): Promise<import("./types").MemoryState>;
  memoryAdd?(payload: { text: string; kind?: string }): Promise<{ ok: boolean; error?: string; memory?: import("./types").MemoryState }>;
  memoryRemove?(id: string): Promise<{ ok: boolean; memory?: import("./types").MemoryState }>;
  memoryClear?(): Promise<{ ok: boolean; memory?: import("./types").MemoryState }>;
  memoryAddSample?(text: string): Promise<{ ok: boolean; error?: string; memory?: import("./types").MemoryState }>;
  conversationClear?(): Promise<{ ok: boolean }>;
  integrationsList?(): Promise<{ ok: boolean; sources: import("./types").IntegrationSource[]; voiceSources?: import("./types").IntegrationSource[]; controlSources?: import("./types").IntegrationSource[] }>;
  backgroundGet?(): Promise<{ ok: boolean; settings: import("./types").BackgroundSettings }>;
  backgroundSet?(patch: Partial<import("./types").BackgroundSettings>): Promise<{ ok: boolean; settings: import("./types").BackgroundSettings; warning?: string }>;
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
  speakStream?(payload: {
    streamId: string;
    text: string;
    voiceId?: string;
    speed?: number;
    model?: string;
    stability?: number;
    similarity?: number;
    style?: number;
  }): Promise<{ ok: boolean; streamId?: string; reason?: string; error?: string; message?: string; provider?: string; voice?: string; model?: string }>;
  speakCancel?(streamId?: string): Promise<{ ok: boolean; cancelled?: boolean }>;
  elevenStatus?(payload?: { testSpeech?: boolean; voiceId?: string; model?: string }): Promise<{
    ok: boolean;
    state?: string;
    reason?: string;
    status?: number;
    error?: string;
    message?: string;
    provider?: string;
    voice?: string;
    model?: string;
    hasKey?: boolean;
    keyMask?: string;
    voices?: { id: string; name: string; gender?: string; accent?: string; category?: string }[];
    quota?: { tier: string; used: number; limit: number; remaining: number; resetAt: string | null } | null;
    selectedVoice?: { id: string; name: string } | null;
    availableModels?: string[];
    audioBytes?: number;
    checks?: { key?: boolean; account?: boolean; voices?: boolean; voice?: boolean; model?: boolean; speech?: boolean | null };
  }>;
  keyStatus?(): Promise<{ ok: boolean; hasKey: boolean; mask?: string; protected?: boolean; source?: string }>;
  keySet?(key: string): Promise<{ ok: boolean; hasKey?: boolean; mask?: string; protected?: boolean; error?: string }>;
  keyClear?(): Promise<{ ok: boolean; hasKey: boolean }>;
  transcribe(payload: {
    audio: string;
    mime?: string;
    sampleRate?: number;
    language?: string;
    denoise?: boolean;
    verifySpeaker?: boolean;
    speakerSensitivity?: number;
  }): Promise<{
    ok: boolean;
    text?: string;
    error?: string;
    reason?: string;
    local?: boolean;
    engine?: string;
    model?: string;
    ms?: number;
    denoised?: boolean;
    denoiseMs?: number;
    vad?: { speechMs: number; speechRatio: number; segments?: number; ms?: number } | null;
    speaker?: import("./types").SpeakerCheck;
  }>;
  speechStatus(): Promise<{ ok: boolean; engine?: string; model?: string; local?: boolean; loaded?: boolean; lastMs?: number; error?: string; reason?: string; languages?: { code: string; label: string }[] }>;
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
  // Paired Android devices (secure device gateway).
  devicesStatus?(): Promise<import("./types").DevicesSnapshot>;
  devicesInvite?(): Promise<import("./types").PairInvite>;
  devicesCancelInvite?(): Promise<{ ok: boolean }>;
  devicesDisconnect?(id: string): Promise<{ ok: boolean; error?: string }>;
  devicesRevoke?(id: string): Promise<{ ok: boolean; error?: string }>;
  devicesSendTask?(payload: { deviceId: string; capability: string; parameters: Record<string, unknown>; waitMs?: number; approved?: boolean }): Promise<{ ok: boolean; status?: string; detail?: string; error?: string; taskId?: string; needsApproval?: boolean }>;
  devicesApprove?(payload: { approvalId: string; allow: boolean }): Promise<{ ok: boolean; status?: string; detail?: string; error?: string }>;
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
  | { type: "handsfree:stop"; reason: string; ts: string }
  | { type: "voice:wake"; keyword: string }
  | { type: "voice:wake-service"; state: WakeServiceState; enabled?: boolean; micHeld?: boolean; keyword?: string; error?: string }
  | { type: "voice:wake-service-error"; error: string }
  | { type: "voice:stream-chunk"; streamId: string; audio: string }
  | { type: "voice:stream-end"; streamId: string; ok: boolean; reason?: string; error?: string; bytes?: number }
  | { type: "voice:mute-toggle"; ts: string }
  | { type: "voice:open-center"; ts: string }
  | { type: "devices:update" }
  | { type: "device:task"; task: import("./types").DeviceTaskRow }
  | { type: "device:approval"; approval: import("./types").DeviceApproval }
  | { type: "chat:delta"; delta: string; runId?: string }
  | { type: "chat:reset"; runId?: string };

export type WakeServiceState = "disabled" | "starting" | "standby" | "wake" | "paused" | "error";

export interface WakeServiceStatus {
  owned: boolean;
  state: WakeServiceState;
  enabled: boolean;
  micHeld: boolean;
  keyword?: string;
  error?: string;
}

export type PointerButton = "left" | "right";

declare global {
  interface Window {
    radha: RadhaBridge;
  }
}

export const bridge = (): RadhaBridge => window.radha;
export const isDesktop = typeof window !== "undefined" && !!window.radha;
