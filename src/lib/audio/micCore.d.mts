export const MIC_STATUSES: readonly string[];
export const MIC_NOTICES: Record<
  "unavailable" | "denied" | "busy" | "disconnected" | "unsupported",
  { id: string; tone: string; text: string }
>;
export const MIC_NOTICE_IDS: string[];

export interface MicStatusNotice {
  id: string;
  text: string;
  tone: string;
  sticky?: boolean;
}

export interface MicErrorInfo {
  status: string;
  id: string;
  tone: string;
  text: string;
}

export function classifyMicError(err: unknown): MicErrorInfo;
export function micNoticeForMessage(message: string): { id: string; text: string } | null;

export interface MicStateSnapshot {
  status: string;
  noticeId: string;
  deviceId: string;
  deviceLabel: string;
  detail: string;
  error: string;
  sessions: number;
  initializations: number;
  history: { from: string; to: string; at: number }[];
}

export function createMicState(initial?: { status?: string; deviceId?: string; deviceLabel?: string }): {
  readonly status: string;
  readonly noticeId: string;
  readonly deviceId: string;
  readonly deviceLabel: string;
  readonly detail: string;
  readonly error: string;
  readonly sessions: number;
  readonly initializations: number;
  readonly history: { from: string; to: string; at: number }[];
  set(next: string, extra?: { detail?: string; error?: string }): string;
  setDevice(id: string, label: string): void;
  starting(): string;
  opened(settings?: { deviceId?: string; label?: string }): void;
  failed(kind: string): { changed: boolean; notice: MicStatusNotice | null };
  closed(): string;
  beginNotice(kind: string): { changed: boolean; notice: MicStatusNotice | null };
  clearNotice(): { changed: boolean; resolved: string };
  noticeFor(kind: string): MicStatusNotice;
  snapshot(): MicStateSnapshot;
};
