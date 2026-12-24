"use strict";

/**
 * Connection state and reconnect policy for paired devices.
 *
 * States: paired, connecting, online (direct LAN or relay), offline, revoked.
 *
 * Rules:
 *  - A paired device is never asked to pair again after a network change.
 *  - Reconnect waits grow with a cap and a random jitter, so the app does not
 *    spin on the CPU or the battery.
 *  - Only routine tasks may wait in the offline queue. A sensitive or high
 *    risk task is refused while the device is offline. An expired task is
 *    dropped. A task with an uncertain result is never sent twice.
 */

const STATES = ["paired", "connecting", "local-online", "remote-online", "offline", "revoked"];
const QUEUE_LIMIT = 20;

function createConnectionManager({
  now = () => Date.now(),
  baseMs = 1500,
  maxMs = 60000,
  jitter = 0.3,
  random = Math.random,
} = {}) {
  /** deviceId -> record */
  const rows = new Map();

  function row(deviceId) {
    const id = String(deviceId || "");
    if (!rows.has(id)) {
      rows.set(id, {
        deviceId: id,
        state: "paired",
        mode: "",
        attempts: 0,
        lastChangeAt: 0,
        lastError: "",
        queue: [],
        inFlight: null,
      });
    }
    return rows.get(id);
  }

  function setState(deviceId, state, patch = {}) {
    const r = row(deviceId);
    if (!STATES.includes(state)) throw new Error(`Unknown connection state: ${state}`);
    r.state = state;
    r.lastChangeAt = now();
    if ("mode" in patch) r.mode = patch.mode || "";
    if ("error" in patch) r.lastError = patch.error || "";
    if (state === "local-online" || state === "remote-online") r.attempts = 0;
    return snapshotOne(r);
  }

  function snapshotOne(r) {
    return {
      deviceId: r.deviceId,
      state: r.state,
      mode: r.mode,
      online: r.state === "local-online" || r.state === "remote-online",
      attempts: r.attempts,
      lastError: r.lastError,
      queued: r.queue.length,
      inFlight: r.inFlight,
      lastChangeAt: r.lastChangeAt ? new Date(r.lastChangeAt).toISOString() : "",
    };
  }

  /** Delay before the next reconnect attempt, in ms. */
  function nextDelay(deviceId) {
    const r = row(deviceId);
    const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.min(r.attempts, 8)));
    const spread = exp * Math.max(0, Math.min(1, jitter));
    const value = Math.round(exp - spread + random() * spread * 2);
    return Math.max(baseMs, value);
  }

  function beginConnecting(deviceId) {
    const r = row(deviceId);
    if (r.state === "revoked") return { ok: false, error: "This device was removed. Pair it again." };
    r.attempts += 1;
    return { ok: true, state: setState(deviceId, "connecting"), retryInMs: nextDelay(deviceId) };
  }

  function markOnline(deviceId, mode = "local") {
    const m = mode === "relay" || mode === "remote" ? "remote-online" : "local-online";
    return setState(deviceId, m, { mode: mode === "relay" || mode === "remote" ? "relay" : "local" });
  }

  function markOffline(deviceId, reason = "") {
    const r = row(deviceId);
    if (r.state === "revoked") return snapshotOne(r);
    // An interrupted task is uncertain, not failed. It is never re-sent.
    if (r.inFlight) {
      r.inFlight.status = "uncertain";
      r.inFlight = null;
    }
    return setState(deviceId, "offline", { error: reason, mode: "" });
  }

  function markRevoked(deviceId) {
    const r = row(deviceId);
    r.queue = [];
    r.inFlight = null;
    return setState(deviceId, "revoked", { mode: "" });
  }

  /**
   * Hold a routine task until the device is back. The caller must give the
   * task's risk level. Sensitive and high tasks are never queued.
   */
  function enqueue(deviceId, task = {}) {
    const r = row(deviceId);
    if (r.state === "revoked") return { ok: false, error: "This device was removed." };
    const risk = String(task.risk || "routine");
    if (risk === "sensitive" || risk === "high" || risk === "blocked") {
      return { ok: false, error: "A sensitive task is never queued. Do it while the phone is online." };
    }
    const expiresAt = task.expiresAt ? Date.parse(task.expiresAt) : 0;
    if (expiresAt && expiresAt <= now()) return { ok: false, error: "The task has expired." };
    const key = String(task.idempotencyKey || task.taskId || "");
    if (key && r.queue.some((t) => t.idempotencyKey === key)) {
      return { ok: false, error: "That task is already waiting." };
    }
    if (r.queue.length >= QUEUE_LIMIT) r.queue.shift();
    const entry = {
      taskId: String(task.taskId || ""),
      capability: String(task.capability || ""),
      parameters: task.parameters || {},
      risk,
      idempotencyKey: key,
      expiresAt: task.expiresAt || "",
      queuedAt: new Date(now()).toISOString(),
      status: "queued",
    };
    r.queue.push(entry);
    return { ok: true, entry, queued: r.queue.length };
  }

  /** Tasks that may run now. Expired ones are dropped. */
  function drain(deviceId) {
    const r = row(deviceId);
    if (!(r.state === "local-online" || r.state === "remote-online")) return { ok: false, tasks: [], error: "The device is not online." };
    const keep = [];
    const ready = [];
    for (const task of r.queue) {
      const exp = task.expiresAt ? Date.parse(task.expiresAt) : 0;
      if (exp && exp <= now()) continue;
      ready.push(task);
    }
    r.queue = keep;
    return { ok: true, tasks: ready };
  }

  function startTask(deviceId, taskId) {
    const r = row(deviceId);
    r.inFlight = { taskId: String(taskId || ""), startedAt: now(), status: "running" };
    return snapshotOne(r);
  }

  function finishTask(deviceId, status) {
    const r = row(deviceId);
    const id = r.inFlight ? r.inFlight.taskId : "";
    r.inFlight = null;
    r.queue = r.queue.filter((t) => t.taskId !== id);
    return { ok: true, taskId: id, status: String(status || "done") };
  }

  function status(deviceId) {
    return snapshotOne(row(deviceId));
  }

  function snapshot() {
    const devices = [...rows.values()].map(snapshotOne);
    return {
      ok: true,
      devices,
      onlineCount: devices.filter((d) => d.online).length,
      queued: devices.reduce((sum, d) => sum + d.queued, 0),
    };
  }

  return { STATUSES: STATES, status, snapshot, nextDelay, beginConnecting, markOnline, markOffline, markRevoked, enqueue, drain, startTask, finishTask };
}

module.exports = { createConnectionManager, STATES, QUEUE_LIMIT };
