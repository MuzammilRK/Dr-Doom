/**
 * Central Microphone Manager for Victor.
 *
 * One shared audio stream feeds every voice feature (wake word, barge-in,
 * dictation, tests, voice profile and pointer commands). Each caller takes a
 * lease and gets frames; the stream opens once and closes when the last lease
 * is released. Device changes, disconnects and errors are handled here, with
 * one deduplicated notification per problem.
 */
import {
  createMicCapture,
  listMicrophones,
  type MicCaptureHandle,
  type MicDevice,
  type MicFrame,
  type MicSettings,
} from "./capture";
import { classifyMicError, createMicState } from "./micCore.mjs";
import type { VadMetrics } from "./vadCore.mjs";
import { createAdaptiveVad } from "./vadCore.mjs";

export type { MicDevice, MicFrame, MicSettings };
export { listMicrophones };
export { micErrorMessage, micCaptureActive, stopActiveCapture } from "./capture";

export type MicFrameListener = (frame: MicFrame) => void;

export interface MicLease {
  release: () => void;
  readonly settings: MicSettings | null;
  readonly active: boolean;
}

export interface MicManagerNotice {
  id: string;
  text: string;
  tone: "ok" | "warn" | "error" | "info";
  sticky?: boolean;
  resolve?: boolean;
}

export interface MicManagerSnapshot {
  status: string;
  devices: MicDevice[];
  deviceId: string;
  deviceLabel: string;
  detail: string;
  error: string;
  active: boolean;
  sessions: number;
  initializations: number;
  settings: MicSettings | null;
}

export interface MicTestResult {
  ok: boolean;
  settings?: MicSettings;
  error?: string;
  metrics?: VadMetrics;
  summary?: { speechMs: number; totalMs: number; speechRatio: number; noiseFloorDb: number | null; speechSnrDb: number };
}

const state = createMicState();
let devices: MicDevice[] = [];
let config: { deviceId?: string; noiseSuppression: boolean } = { deviceId: undefined, noiseSuppression: true };
let captureHandle: MicCaptureHandle | null = null;
let currentSettings: MicSettings | null = null;
let openPromise: Promise<void> | null = null;
let reopenPromise: Promise<void> | null = null;
let recoverTimer = 0;
let deviceTimer = 0;
let bound = false;
let leaseSeq = 0;

interface LeaseRow extends MicLease {
  id: number;
  listener: MicFrameListener;
  live: boolean;
}

const leases = new Set<LeaseRow>();
const statusListeners = new Set<(snap: MicManagerSnapshot) => void>();
const deviceListeners = new Set<(list: MicDevice[]) => void>();
const noticeListeners = new Set<(notice: MicManagerNotice) => void>();

function selectedDevice(): MicDevice | null {
  if (config.deviceId) {
    const hit = devices.find((d) => d.deviceId === config.deviceId);
    if (hit) return hit;
  }
  return devices[0] || null;
}

export function snapshot(): MicManagerSnapshot {
  const dev = selectedDevice();
  return {
    status: state.status,
    devices: devices.map((d) => ({ ...d })),
    deviceId: dev?.deviceId || config.deviceId || "",
    deviceLabel: currentSettings?.label || state.deviceLabel || dev?.label || "",
    detail: state.detail,
    error: state.error,
    active: !!captureHandle && captureHandle.isActive(),
    sessions: state.sessions,
    initializations: state.initializations,
    settings: currentSettings ? { ...currentSettings } : null,
  };
}

function emitStatus() {
  const snap = snapshot();
  statusListeners.forEach((cb) => {
    try {
      cb(snap);
    } catch {
      /* listener errors must not stop the manager */
    }
  });
}

function emitDevices() {
  const list = devices.map((d) => ({ ...d }));
  deviceListeners.forEach((cb) => {
    try {
      cb(list);
    } catch {
      /* ignore */
    }
  });
}

function emitNotice(notice: MicManagerNotice) {
  noticeListeners.forEach((cb) => {
    try {
      cb(notice);
    } catch {
      /* ignore */
    }
  });
}

function beginFailure(kind: string) {
  if (state.noticeId && state.noticeId !== state.noticeFor(kind).id) {
    const old = state.clearNotice();
    if (old.changed) emitNotice({ id: old.resolved, text: "", tone: "info", resolve: true });
  }
  const res = state.failed(kind);
  if (res.changed && res.notice) {
    emitNotice({ id: res.notice.id, text: res.notice.text, tone: "error", sticky: true });
  }
}

function resolveNotice() {
  const res = state.clearNotice();
  if (res.changed) emitNotice({ id: res.resolved, text: "", tone: "info", resolve: true });
}

export function subscribeMicStatus(cb: (snap: MicManagerSnapshot) => void): () => void {
  statusListeners.add(cb);
  cb(snapshot());
  return () => {
    statusListeners.delete(cb);
  };
}

export function subscribeMicDevices(cb: (list: MicDevice[]) => void): () => void {
  deviceListeners.add(cb);
  cb(devices.map((d) => ({ ...d })));
  return () => {
    deviceListeners.delete(cb);
  };
}

export function subscribeMicNotices(cb: (notice: MicManagerNotice) => void): () => void {
  noticeListeners.add(cb);
  return () => {
    noticeListeners.delete(cb);
  };
}

/** Enumerate devices. Does not ask for microphone permission. */
export async function refreshDevices(): Promise<MicDevice[]> {
  ensureBound();
  try {
    devices = (await listMicrophones()).filter((d) => !!d.deviceId || devices.length === 0);
    if (!devices.length) {
      // Some Windows builds return entries without an id before permission.
      devices = await listMicrophones();
    }
  } catch {
    devices = [];
  }
  const dev = selectedDevice();
  state.setDevice(dev?.deviceId || "", dev?.label || "");
  emitDevices();
  if (!devices.length) {
    if (state.status !== "ready" && state.status !== "starting" && leases.size === 0) {
      beginFailure("unavailable");
      emitStatus();
    } else if (state.status !== "ready" && leases.size > 0) {
      beginFailure("unavailable");
      emitStatus();
    }
  } else if (["unavailable", "disconnected", "idle"].includes(state.status) && !captureHandle) {
    // A device is present again. The notice clears when the stream opens.
    if (state.status !== "idle") {
      state.set("idle", { detail: dev?.label || "Microphone ready" });
      emitStatus();
    }
  }
  return devices.map((d) => ({ ...d }));
}

export function deviceIdNow(): string {
  return selectedDevice()?.deviceId || config.deviceId || "";
}

export function selectedDeviceLabel(): string {
  return currentSettings?.label || state.deviceLabel || selectedDevice()?.label || "";
}

/** Change the selected microphone or noise suppression. Reopens an active stream once. */
export function configure(patch: { deviceId?: string; noiseSuppression?: boolean }): void {
  const nextDeviceId = patch.deviceId !== undefined ? (patch.deviceId || undefined) : config.deviceId;
  const nextNoise = patch.noiseSuppression !== undefined ? !!patch.noiseSuppression : config.noiseSuppression;
  const changed = nextDeviceId !== config.deviceId || nextNoise !== config.noiseSuppression;
  config = { deviceId: nextDeviceId, noiseSuppression: nextNoise };
  if (!changed) return;
  const dev = selectedDevice();
  state.setDevice(dev?.deviceId || "", dev?.label || "");
  emitStatus();
  if (captureHandle && leases.size > 0) void restartCapture();
}

async function stopCapture(): Promise<void> {
  const handle = captureHandle;
  captureHandle = null;
  currentSettings = null;
  if (handle) {
    try {
      handle.stop();
    } catch {
      /* already stopped */
    }
  }
}

async function handleDisconnect(handle: MicCaptureHandle, message: string): Promise<void> {
  if (captureHandle !== handle) return;
  captureHandle = null;
  currentSettings = null;
  state.set("disconnected", { error: message });
  // One notice per problem; repeated disconnects with the same row update it.
  beginFailure("disconnected");
  emitStatus();
  scheduleRecover();
}

function scheduleRecover(delay = 1200) {
  if (recoverTimer || !leases.size) return;
  recoverTimer = window.setTimeout(() => {
    recoverTimer = 0;
    if (!leases.size || captureHandle) return;
    void openInternal().catch(() => undefined);
  }, delay);
}

function ensureBound() {
  if (bound || typeof navigator === "undefined" || !navigator.mediaDevices) return;
  bound = true;
  try {
    navigator.mediaDevices.addEventListener("devicechange", () => {
      void handleDeviceChange();
    });
  } catch {
    /* old runtime */
  }
}

async function handleDeviceChange() {
  if (deviceTimer) window.clearTimeout(deviceTimer);
  deviceTimer = window.setTimeout(() => {
    deviceTimer = 0;
    void (async () => {
      await refreshDevices();
      if (!devices.length) return;
      // A device came back while listeners are waiting: reopen one time.
      if (leases.size > 0 && !captureHandle && !openPromise) {
        try {
          await openInternal();
        } catch {
          /* manager already reported the failure once */
        }
      } else {
        emitStatus();
      }
    })();
  }, 250);
}

/** Start discovery at app start. Does not request permission. */
export async function initMicManager(): Promise<MicManagerSnapshot> {
  ensureBound();
  await refreshDevices();
  return snapshot();
}

/** Explicit retry from a user action (Test microphone, mic button). */
export async function retryMicrophone(): Promise<void> {
  ensureBound();
  if (recoverTimer) {
    window.clearTimeout(recoverTimer);
    recoverTimer = 0;
  }
  await refreshDevices();
  if (!devices.length) {
    beginFailure("unavailable");
    emitStatus();
    throw Object.assign(new Error("No microphone was found. Plug one in, then try again."), { name: "NotFoundError" });
  }
  if (captureHandle && captureHandle.isActive()) return;
  await openInternal();
}

async function openInternal(): Promise<void> {
  if (captureHandle && captureHandle.isActive()) return;
  if (openPromise) return openPromise;
  openPromise = (async () => {
    ensureBound();
    if (!devices.length) await refreshDevices();
    if (!devices.length) {
      beginFailure("unavailable");
      emitStatus();
      throw Object.assign(new Error("No microphone was found. Plug one in, then try again."), { name: "NotFoundError" });
    }
    // Pick a device id when the saved one is gone, so Windows uses the default.
    const wanted = config.deviceId && devices.some((d) => d.deviceId === config.deviceId) ? config.deviceId : undefined;
    state.starting();
    emitStatus();
    try {
      const handle = await createMicCapture({
        deviceId: wanted,
        noiseSuppression: config.noiseSuppression !== false,
        frameMs: 40,
        onFrame: (frame) => {
          for (const row of leases) {
            if (!row.live) continue;
            try {
              row.listener(frame);
            } catch {
              /* one listener must not stop the others */
            }
          }
        },
        onDisconnect: (message) => {
          void handleDisconnect(handle, message);
        },
      });
      // A fast release may have happened while getUserMedia was pending.
      if (!leases.size) {
        try {
          handle.stop();
        } catch {
          /* ignore */
        }
        state.closed();
        emitStatus();
        return;
      }
      captureHandle = handle;
      currentSettings = handle.settings;
      state.opened(handle.settings);
      resolveNotice();
      emitStatus();
      emitDevices();
      if (typeof window !== "undefined") window.clearTimeout(deviceTimer);
    } catch (err) {
      const info = classifyMicError(err);
      beginFailure(info.status);
      emitStatus();
      throw err;
    } finally {
      openPromise = null;
    }
  })();
  return openPromise;
}

async function restartCapture(): Promise<void> {
  if (reopenPromise) return reopenPromise;
  reopenPromise = (async () => {
    await stopCapture();
    state.closed();
    emitStatus();
    if (!leases.size) return;
    try {
      await openInternal();
    } catch {
      /* notice already raised once */
    }
  })().finally(() => {
    reopenPromise = null;
  });
  return reopenPromise;
}

/**
 * Take one lease on the shared microphone. The stream opens once for all
 * callers and closes when the last lease is released.
 */
export async function acquireMic(
  listener: MicFrameListener,
  options: { frameMs?: number } = {},
): Promise<MicLease> {
  ensureBound();
  const row: LeaseRow = {
    id: ++leaseSeq,
    listener,
    live: true,
    get settings() {
      return currentSettings ? { ...currentSettings } : null;
    },
    get active() {
      return row.live;
    },
    release() {
      if (!row.live) return;
      row.live = false;
      leases.delete(row);
      if (leases.size === 0) {
        if (recoverTimer) {
          window.clearTimeout(recoverTimer);
          recoverTimer = 0;
        }
        void stopCapture().then(() => {
          state.closed();
          emitStatus();
        });
      } else {
        emitStatus();
      }
    },
  };
  leases.add(row);
  try {
    await openInternal();
    return row;
  } catch (err) {
    row.live = false;
    leases.delete(row);
    if (!leases.size) {
      state.closed();
      emitStatus();
    }
    throw err;
  }
  void options;
}

/** Record for a fixed time and report real metrics. Uses the shared stream. */
export function runMicTest(
  durationMs: number,
  onMetrics: (metrics: VadMetrics, settings: MicSettings) => void,
  options: { deviceId?: string; noiseSuppression?: boolean } = {},
): Promise<MicTestResult> {
  return new Promise((resolve) => {
    let lease: MicLease | null = null;
    let timer = 0;
    let last: VadMetrics | undefined;
    const vad = createAdaptiveVad();
    let done = false;
    const finish = (res: MicTestResult) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      if (lease) lease.release();
      resolve(res);
    };
    void (async () => {
      // A test should use the selected microphone, but never steal another lease.
      if (options.deviceId || options.noiseSuppression !== undefined) {
        configure({ deviceId: options.deviceId, noiseSuppression: options.noiseSuppression });
      }
      try {
        lease = await acquireMic((frame) => {
          if (!lease || done) return;
          const settings = lease.settings;
          if (!settings) return;
          last = vad.analyze(frame.samples, frame.sampleRate);
          onMetrics(last, settings);
        });
        if (done) {
          lease.release();
          return;
        }
        timer = window.setTimeout(() => {
          const s = vad.summary();
          finish({
            ok: true,
            settings: lease?.settings || undefined,
            metrics: last,
            summary: {
              speechMs: s.speechMs,
              totalMs: s.totalMs,
              speechRatio: s.speechRatio,
              noiseFloorDb: s.noiseFloorDb,
              speechSnrDb: s.speechSnrDb,
            },
          });
        }, Math.max(1000, durationMs));
      } catch (err) {
        const info = classifyMicError(err);
        finish({ ok: false, error: info.text.replace(/^Microphone:\s*/, "") });
      }
    })();
  });
}
