"use strict";

/**
 * Bounded self-recovery.
 *
 *  detect -> classify -> diagnose -> pick a safe step list -> run it -> verify.
 *
 * Safety rules:
 *  - A retry budget. The same fingerprint is not retried for ever.
 *  - Only the failed component is touched.
 *  - No security change, no admin rights, no package install, no source edit.
 *  - A step that would send an external message or pay money is refused.
 *  - The result is written to the recovery memory only after verification.
 */

const { classify } = require("./failure-classifier.cjs");

const DEFAULT_BUDGET = 3;
const COOLDOWN_MS = 60000;
const FORBIDDEN = /\b(?:sudo|admin|runas|install|npm i|pip install|disable|firewall|registry|reg add|send|pay|purchase)\b/i;

function createRecoveryExecutor({ diagnostics, memory, now = () => Date.now(), budget = DEFAULT_BUDGET, handlers = {}, log = () => {} } = {}) {
  const attempts = new Map();

  function allowed(fingerprint) {
    const row = attempts.get(fingerprint) || { count: 0, lastAt: 0, lastOk: false };
    if (row.count >= budget) return { ok: false, error: "The repair budget for this problem is used up." };
    if (!row.lastOk && row.lastAt && now() - row.lastAt < COOLDOWN_MS) {
      return { ok: false, error: "Wait a moment before trying the same repair again." };
    }
    return { ok: true };
  }

  /**
   * Run one recovery for an error.
   * steps come from the verified recipe first, then the classifier default.
   * Every step is a named handler, never a shell command.
   */
  async function recover(error, options = {}) {
    const found = classify(error, options.hint || {});
    const gate = allowed(found.fingerprint);
    if (!gate.ok) {
      const row = diagnostics?.record({
        component: found.component,
        category: found.category,
        fingerprint: found.fingerprint,
        message: found.message,
        attempt: attempts.get(found.fingerprint)?.count || 0,
        context: { stopped: gate.error },
      });
      return { ok: false, recovered: false, category: found.category, component: found.component, error: gate.error, diagnosticId: row?.id || "" };
    }

    const known = memory?.best(found.fingerprint);
    const plan = (known?.steps?.length ? known.steps : found.steps).slice(0, 6);
    const record = diagnostics?.record({
      component: found.component,
      category: found.category,
      fingerprint: found.fingerprint,
      message: found.message,
      attempt: (attempts.get(found.fingerprint)?.count || 0) + 1,
      context: { plan, usedVerifiedRecipe: !!known },
    });
    const before = attempts.get(found.fingerprint) || { count: 0 };
    const row = { count: before.count + 1, lastAt: now(), lastOk: false };
    attempts.set(found.fingerprint, row);

    const done = [];
    for (const step of plan) {
      if (FORBIDDEN.test(step)) {
        done.push({ step, ok: false, error: "This step is not allowed: security and external actions stay with the user." });
        continue;
      }
      const handler = handlers[step];
      if (typeof handler !== "function") {
        done.push({ step, ok: false, error: "No safe repair is available for this step." });
        continue;
      }
      try {
        const res = await handler({ error, classification: found });
        const ok = res === undefined ? true : res.ok !== false;
        done.push({ step, ok, detail: res && res.detail ? String(res.detail).slice(0, 200) : "" });
        if (!ok) break;
      } catch (err) {
        done.push({ step, ok: false, error: err instanceof Error ? err.message : String(err) });
        break;
      }
    }

    const verified = typeof options.verify === "function" ? await Promise.resolve(options.verify()).catch(() => false) : null;
    const recovered = verified === true;
    row.lastOk = recovered;
    if (record) diagnostics?.mark(record.id, recovered);
    if (memory && recovered) {
      memory.remember({
        fingerprint: found.fingerprint,
        category: found.category,
        component: found.component,
        steps: done.filter((d) => d.ok).map((d) => d.step),
        verified: true,
        note: `Repair verified after ${done.length} step(s).`,
      });
    }
    log(`recovery ${found.fingerprint}: ${recovered ? "verified" : verified === null ? "ran" : "not verified"}`);
    return {
      ok: recovered,
      recovered,
      verified,
      category: found.category,
      component: found.component,
      fingerprint: found.fingerprint,
      steps: done,
      diagnosticId: record?.id || "",
      error: recovered ? "" : "The repair did not fix the problem. Victor stopped instead of repeating it.",
    };
  }

  function status() {
    return {
      budget,
      tracked: [...attempts.entries()].map(([fingerprint, row]) => ({ fingerprint, attempts: row.count, lastAt: new Date(row.lastAt).toISOString() })),
    };
  }

  return { recover, status, budget };
}

module.exports = { createRecoveryExecutor, DEFAULT_BUDGET, COOLDOWN_MS, FORBIDDEN };
