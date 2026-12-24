export interface NoticeInput {
  id?: string;
  text: string;
  tone?: "ok" | "warn" | "error" | "info";
  sticky?: boolean;
}
export interface NoticeRow {
  id: string;
  text: string;
  tone: string;
  sticky: boolean;
  count: number;
  createdAt: number;
  updatedAt: number;
}
export function createNotificationManager(options?: { now?: () => number }): {
  raise(input: NoticeInput): { changed: boolean; updated?: boolean; notification: NoticeRow | null };
  resolve(id: string): boolean;
  dismiss(id: string): boolean;
  has(id: string): boolean;
  get(id: string): NoticeRow | null;
  list(): NoticeRow[];
  clear(): void;
};
