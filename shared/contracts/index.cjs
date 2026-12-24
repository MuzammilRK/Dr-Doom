/**
 * Shared Victor device contracts.
 *
 * One list of capability ids, risk levels and parameter rules. The Windows
 * gateway checks every incoming and outgoing task against this file. The
 * Android app ships the same capabilities.json in its assets, and a test
 * checks that the two copies match.
 */
const data = require("./capabilities.json");

const PROTOCOL_VERSION = 2;

const RISK = Object.freeze({
  ROUTINE: "routine",
  SENSITIVE: "sensitive",
  HIGH: "high",
  BLOCKED: "blocked",
});

const CAPABILITIES = Object.freeze(data.capabilities.map((c) => Object.freeze({ ...c })));

function get(id) {
  return CAPABILITIES.find((c) => c.id === id) || null;
}

function supports(id, platform) {
  const cap = get(id);
  return !!cap && cap.platforms.includes(platform);
}

function forPlatform(platform) {
  return CAPABILITIES.filter((c) => c.platforms.includes(platform));
}

function checkParameters(cap, parameters) {
  if (!parameters || typeof parameters !== "object" || Array.isArray(parameters)) {
    return { ok: false, error: "parameters must be an object." };
  }
  const allowed = new Set(cap.parameters);
  for (const key of Object.keys(parameters)) {
    if (!allowed.has(key)) return { ok: false, error: `Unexpected parameter: ${key}.` };
  }
  for (const key of cap.parameters) {
    const value = parameters[key];
    if (typeof value !== "string" || !value.trim()) {
      return { ok: false, error: `Parameter ${key} must be a non-empty string.` };
    }
    if (value.length > 400) return { ok: false, error: `Parameter ${key} is too long.` };
  }
  return { ok: true };
}

/**
 * Validates a task message against the shared contract and the target platform.
 * Returns { ok } or { ok:false, error }.
 */
function validateTask(task, targetPlatform, opts = {}) {
  if (!task || typeof task !== "object") return { ok: false, error: "Task is missing." };
  const required = ["taskId", "sourceDeviceId", "targetDeviceId", "capability", "riskLevel", "expiresAt", "idempotencyKey", "correlationId"];
  for (const field of required) {
    if (typeof task[field] !== "string" || !task[field].trim()) {
      return { ok: false, error: `Task field ${field} is missing.` };
    }
  }
  const cap = get(task.capability);
  if (!cap) return { ok: false, error: `Unknown capability: ${task.capability}.` };
  if (targetPlatform && !cap.platforms.includes(targetPlatform)) {
    return { ok: false, error: `Capability ${task.capability} is not valid for ${targetPlatform}.` };
  }
  if (task.riskLevel !== cap.risk) {
    return { ok: false, error: `Risk level must be ${cap.risk} for ${task.capability}.` };
  }
  if (cap.risk === RISK.BLOCKED) {
    return { ok: false, error: `Capability ${task.capability} is blocked.` };
  }
  if (cap.risk === RISK.SENSITIVE || cap.risk === RISK.HIGH) {
    if (!opts.allowPendingApproval && (typeof task.approvalId !== "string" || !task.approvalId.trim())) {
      return { ok: false, error: `Capability ${task.capability} needs user approval.` };
    }
  }
  const expiry = Date.parse(task.expiresAt);
  if (!Number.isFinite(expiry)) return { ok: false, error: "expiresAt must be an ISO date." };
  if (expiry <= Date.now()) return { ok: false, error: "This task request has expired." };
  const params = checkParameters(cap, task.parameters);
  if (!params.ok) return params;
  return { ok: true };
}

/** Builds a task message with every field the protocol requires. */
function makeTask({ taskId, sourceDeviceId, targetDeviceId, capability, parameters, approvalId, ttlMs = 15000, correlationId }) {
  const cap = get(capability);
  if (!cap) throw new Error(`Unknown capability: ${capability}.`);
  return {
    taskId,
    sourceDeviceId,
    targetDeviceId,
    capability,
    parameters: parameters || {},
    riskLevel: cap.risk,
    requiredPermissions: [...(cap.permissions || [])],
    approvalId: approvalId || null,
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    idempotencyKey: taskId,
    correlationId: correlationId || taskId,
  };
}

module.exports = {
  PROTOCOL_VERSION,
  RISK,
  CAPABILITIES,
  get,
  supports,
  forPlatform,
  checkParameters,
  validateTask,
  makeTask,
};
