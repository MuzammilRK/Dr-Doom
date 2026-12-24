"use strict";

/**
 * Persistent wake-word service controller.
 *
 * The Electron main process owns this controller, so Always Listening does
 * not depend on a React window. The controller does four things:
 *
 * 1. Starts the local keyword spotter and a microphone worker.
 * 2. Feeds worker audio to the spotter while in standby.
 * 3. On one clear hit, releases the worker microphone, then reports the wake.
 * 4. Resumes standby when the conversation is over.
 *
 * The microphone is held only in "standby". In "wake" and "paused" the
 * worker is stopped, so the conversation window can own the microphone. In
 * "disabled" and "error" no microphone worker runs.
 *
 * This module has no Electron dependency. Tests can pass a fake engine and a
 * fake worker.
 */

const STATES = ["disabled", "starting", "standby", "wake", "paused", "error"];

function messageOf(err) {
  return err instanceof Error ? err.message : String(err || "The microphone could not start.");
}

/** Add the shared "Microphone: " prefix once, so notices dedupe. */
function micMessage(text) {
  const clean = String(text || "").trim() || "The microphone could not start.";
  return /^Microphone:/i.test(clean) ? clean : `Microphone: ${clean}`;
}

function createWakeService({ engine, worker, onChange, onWake, onError } = {}) {
  let state = "disabled";
  let enabled = false;
  let error = "";
  let keyword = "";
  let micHeld = false;
  let generation = 0;
  let starting = null;
  let resuming = null;

  function snapshot() {
    return { owned: true, state, enabled, micHeld, keyword, error };
  }

  function emit() {
    try {
      onChange?.(snapshot());
    } catch {
      /* a status listener must not break the service */
    }
  }

  function set(next, patch = {}) {
    state = STATES.includes(next) ? next : "error";
    if ("error" in patch) error = patch.error || "";
    if ("keyword" in patch) keyword = patch.keyword || "";
    if ("micHeld" in patch) micHeld = !!patch.micHeld;
    emit();
  }

  async function stopWorkerSafe() {
    try {
      await worker?.stop?.();
    } catch {
      /* the worker may already be gone */
    }
  }

  function beginEngine(options) {
    const res = engine?.begin?.({ sensitivity: options?.sensitivity });
    if (res && res.ok === false) return res;
    if (!res) return { ok: false, error: "The local wake-word engine is not ready." };
    return res;
  }

  /** Start standby listening. Safe to call twice. */
  function start(options = {}) {
    if (starting) return starting;
    if (state === "standby" || state === "wake") return Promise.resolve(snapshot());
    const gen = ++generation;
    enabled = true;
    set("starting", { error: "", keyword: "", micHeld: false });
    starting = (async () => {
      try {
        const begun = beginEngine(options);
        if (!begun.ok) {
          if (gen === generation) {
            const text = begun.error || "The local wake-word engine is not ready.";
            set("error", { error: text, micHeld: false });
            onError?.(text);
          }
          return snapshot();
        }
        if (gen !== generation) return snapshot();
        await worker.start({
          deviceId: options.deviceId || "",
          noiseSuppression: options.noiseSuppression !== false,
        });
        if (gen !== generation) {
          await stopWorkerSafe();
          return snapshot();
        }
        set("standby", { error: "", micHeld: true });
      } catch (err) {
        if (gen === generation) {
          const text = micMessage(messageOf(err));
          try {
            engine?.end?.();
          } catch {
            /* ignore */
          }
          await stopWorkerSafe();
          if (gen === generation) {
            set("error", { error: text, micHeld: false });
            onError?.(text);
          }
        }
      }
      return snapshot();
    })();
    const done = starting;
    done.then(() => { if (starting === done) starting = null; }, () => { if (starting === done) starting = null; });
    return starting;
  }

  /** Feed one base64 PCM chunk from the worker. Returns the keyword on a hit. */
  function feed(audioBase64) {
    if (state !== "standby" || !enabled || !engine || !audioBase64) return "";
    let hit = "";
    try {
      hit = engine.feedBase64(audioBase64) || "";
    } catch {
      hit = "";
    }
    if (!hit) return "";
    void onHit(hit);
    return hit;
  }

  async function onHit(hit) {
    if (state !== "standby") return;
    const gen = generation;
    set("wake", { keyword: hit, micHeld: false });
    try {
      engine?.reset?.();
    } catch {
      /* ignore a stale stream */
    }
    await stopWorkerSafe();
    if (gen !== generation) return;
    set("paused", { micHeld: false });
    try {
      onWake?.(hit);
    } catch {
      /* a wake listener must not break the service */
    }
  }

  /** Stop the worker microphone and wait for the window to take it. */
  async function pause() {
    if (!enabled || state === "disabled" || state === "paused" || state === "error") return snapshot();
    if (state === "starting" && starting) {
      try {
        await starting;
      } catch {
        /* handled inside start */
      }
    }
    const gen = generation;
    if (state === "standby" || state === "wake") {
      await stopWorkerSafe();
      if (gen !== generation) return snapshot();
      set("paused", { micHeld: false });
    }
    return snapshot();
  }

  /** Reopen standby listening after a conversation turn ends. */
  function resume(options = {}) {
    if (resuming) return resuming;
    if (state !== "paused" && state !== "wake") return Promise.resolve(snapshot());
    const gen = generation;
    set("starting", { micHeld: false });
    resuming = (async () => {
      try {
        const begun = beginEngine(options);
        if (!begun.ok) {
          if (gen === generation) {
            const text = begun.error || "The local wake-word engine is not ready.";
            set("error", { error: text, micHeld: false });
            onError?.(text);
          }
          return snapshot();
        }
        if (gen !== generation) return snapshot();
        await worker.start({
          deviceId: options.deviceId || "",
          noiseSuppression: options.noiseSuppression !== false,
        });
        if (gen !== generation) {
          await stopWorkerSafe();
          return snapshot();
        }
        set("standby", { error: "", keyword: "", micHeld: true });
      } catch (err) {
        if (gen === generation) {
          const text = micMessage(messageOf(err));
          await stopWorkerSafe();
          if (gen === generation) {
            set("error", { error: text, micHeld: false });
            onError?.(text);
          }
        }
      }
      return snapshot();
    })();
    const done = resuming;
    done.then(() => { if (resuming === done) resuming = null; }, () => { if (resuming === done) resuming = null; });
    return resuming;
  }

  /** Stop listening and release the microphone and the keyword stream. */
  async function stop() {
    enabled = false;
    generation += 1;
    await stopWorkerSafe();
    try {
      engine?.end?.();
    } catch {
      /* ignore */
    }
    set("disabled", { error: "", keyword: "", micHeld: false });
    return snapshot();
  }

  /** A worker error after start (for example a disconnected microphone). */
  async function workerFailed(message) {
    if (!enabled || state === "disabled") return snapshot();
    const gen = generation;
    await stopWorkerSafe();
    if (gen !== generation) return snapshot();
    const text = micMessage(message);
    set("error", { error: text, micHeld: false });
    onError?.(text);
    return snapshot();
  }

  function configure(options = {}) {
    try {
      if (options && options.sensitivity !== undefined) engine?.configure?.({ sensitivity: options.sensitivity });
    } catch {
      /* ignore */
    }
    return snapshot();
  }

  function status() {
    return snapshot();
  }

  return { start, stop, pause, resume, feed, workerFailed, configure, status, STATES };
}

module.exports = { createWakeService, micMessage, STATES };
