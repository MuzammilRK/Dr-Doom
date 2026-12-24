const fs = require("fs");
const path = require("path");

const { SKILLS, LEVELS, find } = require("./skills.cjs");
const planner = require("./planner.cjs");
const freefall = require("./freefall.cjs");
const llm = require("./llm.cjs");

/**
 * Voice and text control over the PC.
 *
 * One command becomes one skill call with fixed inputs. Safe skills run at
 * once. Sensitive skills wait for a yes. High-risk skills wait for a typed
 * word. Blocked requests are refused. Every step is written to the audit log.
 */

const pending = new Map();
let emit = () => {};
let stopFlag = false;
let storeRef = null;

function setEmitter(fn) {
  emit = fn || (() => {});
}

/** Save waiting approvals so a restart does not lose them. */
function persistPending() {
  if (!storeRef) return;
  try {
    storeRef.data.pendingAutomation = [...pending.values()];
    storeRef.save();
  } catch {
    /* a preview store may not save */
  }
}

/** Load waiting approvals after a restart. */
function restore(store) {
  storeRef = store || storeRef;
  if (!store) return { restored: 0 };
  const rows = Array.isArray(store.data.pendingAutomation) ? store.data.pendingAutomation : [];
  let restored = 0;
  for (const row of rows) {
    if (!row || !row.id || pending.has(row.id)) continue;
    if (!find(row.skill)) continue;
    pending.set(row.id, row);
    restored += 1;
  }
  return { restored };
}

function stopAll() {
  stopFlag = true;
  pending.clear();
  persistPending();
  freefall.stop();
  setTimeout(() => {
    stopFlag = false;
  }, 1200);
}

function tidy(text) {
  return planner.tidy(text);
}

/** Local rules only: no model call, no credits. */
function planRules(input) {
  return planner.planRules(input);
}

async function planWithModel(store, userId, text) {
  // Any connected model can map a sentence to a skill: local Ollama, a local
  // llama.cpp server or an OpenAI-compatible API. No key is needed for local.
  const catalog = SKILLS.filter((s) => s.level !== LEVELS.BLOCKED)
    .map((s) => `${s.id}(${s.args.join(", ")}) - ${s.title}; example: ${(s.examples && s.examples[0]) || ""}`)
    .join("\n");
  const messages = [
    {
      role: "system",
      content:
        "You map one spoken or typed request to one PC skill. Reply with JSON only: {\"skill\":\"id\",\"args\":{...}}. " +
        "Use only these skills:\n" +
        catalog +
        "\nFill every needed arg from the request. Keep the user's words for text, names and search queries. " +
        "If no skill fits, reply {\"skill\":\"none\"}.",
    },
    { role: "user", content: text },
  ];
  let res = null;
  try {
    res = await llm.chat(store, userId, messages, { temperature: 0, maxTokens: 260, timeouts: { totalMs: 15000, firstTokenMs: 12000 } });
  } catch {
    res = null;
  }
  if (!res || !res.ok || !res.text) return null;
  const raw = String(res.text)
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "")
    .trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    if (!parsed?.skill || parsed.skill === "none") return null;
    const skill = find(parsed.skill);
    if (!skill || skill.level === LEVELS.BLOCKED) return null;
    return { skill: parsed.skill, args: parsed.args && typeof parsed.args === "object" ? parsed.args : {} };
  } catch {
    return null;
  }
}

function describe(plan) {
  const skill = find(plan.skill);
  if (!skill) return plan.skill;
  const parts = [...new Set(Object.values(plan.args || {}).filter(Boolean).map(String))];
  return parts.length ? `${skill.title}: ${parts.join(" · ")}` : skill.title;
}

async function execute(store, userId, plan) {
  const skill = find(plan.skill);
  if (!skill) return { status: "unknown", reply: "I have no skill for that yet." };
  const started = Date.now();
  let result;
  try {
    result = await skill.run({ store, userId }, plan.args || {});
  } catch (err) {
    result = { ok: false, error: err.message };
  }
  const ms = Date.now() - started;
  const entry = {
    id: `act-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    ts: new Date().toISOString(),
    userId,
    action: plan.skill,
    title: skill.title,
    level: skill.level,
    status: result.ok ? "ok" : "error",
    detail: result.ok ? result.detail || "" : result.error || "",
    ms,
    undo: result.undo || null,
  };
  store.addAudit({ userId, action: `skill.${plan.skill}`, status: entry.status, detail: entry.detail });
  store.addUsage("skill", 1, { kind: plan.skill });
  store.data.automation = Array.isArray(store.data.automation) ? store.data.automation : [];
  store.data.automation.unshift(entry);
  store.data.automation = store.data.automation.slice(0, 400);
  store.save();
  emit({ type: "auto:done", entry });
  return {
    status: result.ok ? "done" : "failed",
    skill: plan.skill,
    reply: result.ok ? result.say || "Done." : result.error || "That did not work.",
    entry,
    sources: result.sources,
    files: result.files,
    path: result.path,
    verified: result.verified,
    sent: result.sent,
  };
}

function buildRequest(store, userId, plan, detailOverride) {
  const skill = find(plan.skill);
  if (!skill) return null;
  const key = `${userId}|${plan.skill}|${JSON.stringify(plan.args || {})}`;
  for (const row of pending.values()) {
    if (row.dedupeKey === key) return row;
  }
  const id = `req-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  const request = {
    id,
    userId,
    ts: new Date().toISOString(),
    skill: plan.skill,
    title: skill.title,
    level: skill.level,
    detail: detailOverride || describe(plan),
    needsWord: skill.level === LEVELS.HIGH,
    args: plan.args,
    dedupeKey: key,
  };
  pending.set(id, request);
  persistPending();
  if (store && !storeRef) storeRef = store;
  emit({ type: "auto:approval", request });
  return request;
}

/**
 * Queue a ready plan for approval. Used when Victor has already resolved the
 * contact and drafted the exact message. Returns the waiting request.
 */
function request(store, userId, plan, options = {}) {
  storeRef = store || storeRef;
  const skill = find(plan?.skill);
  if (!skill) return { status: "unknown", reply: "I have no skill for that yet." };
  if (!plan.args || typeof plan.args !== "object") plan.args = {};
  if (skill.level === LEVELS.BLOCKED) return execute(store, userId, plan).then((r) => ({ ...r, status: "blocked" }));
  if (skill.level === LEVELS.SAFE) return execute(store, userId, plan);
  const row = buildRequest(store, userId, plan, options.detail);
  return {
    status: "needs-approval",
    request: row,
    reply: options.reply || `I can do this, but I need your yes first. ${row.detail}. Say “yes” and I will do it now.`,
  };
}

/**
 * Runs one command. Safe work happens now; everything else becomes a request
 * that the user must approve in the app. A spoken "yes" approves a waiting
 * normal request. A high-risk request needs the typed word APPROVE.
 */
const YES = /^(?:yes|yeah|yep|yup|ok|okay|sure|do it|go ahead|approve|confirm|yes please|please do|fine)\b[.!]?$/i;
const NO = /^(?:no|nope|nah|cancel|deny|don't|do not|no thanks|nothing|never mind|nevermind)\b[.!]?$/i;

function waitingFor(userId) {
  return [...pending.values()].filter((row) => !userId || row.userId === userId);
}

async function confirmWaiting(store, userId, yes) {
  const rows = waitingFor(userId);
  if (!rows.length) return null;
  if (rows.length > 1) {
    if (!yes) return deny(rows[0].id);
    return {
      status: "needs-approval",
      request: rows[0],
      reply: `More than one request is waiting: ${rows.map((r) => r.title).join(", ")}. Open the app and approve the one you want.`,
    };
  }
  const request = rows[0];
  if (!yes) return deny(request.id);
  if (request.needsWord) {
    return {
      status: "needs-approval",
      request,
      reply: `That is a high-risk action. Type the word APPROVE in the app window to confirm: ${request.detail}.`,
    };
  }
  return approve(store, userId, request.id);
}

async function runSingle(store, userId, clean) {
  storeRef = store || storeRef;
  const rules = planRules(clean);
  // Only ask a model to plan a command when a model is actually ready.
  // An offline model must never delay or block a normal PC command.
  let plan = rules;
  if (!plan && planner.looksLikeCommand(clean)) {
    let canPlan = false;
    try {
      const health = await llm.health(store, userId);
      canPlan = !!health.ok;
    } catch {
      canPlan = false;
    }
    if (canPlan) plan = await planWithModel(store, userId, clean);
  }
  if (!plan) return { status: "unknown", reply: "" };

  const skill = find(plan.skill);
  if (!skill) return { status: "unknown", reply: "" };

  if (skill.level === LEVELS.BLOCKED) {
    const res = await execute(store, userId, plan);
    return { ...res, status: "blocked" };
  }

  if (skill.level === LEVELS.SAFE) return execute(store, userId, plan);

  const request = buildRequest(store, userId, plan);
  const fresh = request.ts && Date.now() - new Date(request.ts).getTime() < 500;
  return {
    status: "needs-approval",
    request,
    reply:
      skill.level === LEVELS.HIGH
        ? `That is a high-risk action. I saved the request. Open the app and type APPROVE to confirm: ${request.detail}.`
        : fresh
          ? `I can do this, but I need your yes first. ${request.detail}. Say “yes” and I will do it now.`
          : `That request is already waiting for your yes. ${request.detail}. Say “yes” to run it.`,
  };
}

/** Run a ready plan through the same gate: safe runs now, risky waits for yes. */
async function runPlan(store, userId, plan, options = {}) {
  storeRef = store || storeRef;
  const skill = find(plan?.skill);
  if (!skill) return { status: "unknown", reply: "I have no skill for that yet." };
  if (!plan.args || typeof plan.args !== "object") plan.args = {};
  if (skill.level === LEVELS.BLOCKED) {
    const res = await execute(store, userId, plan);
    return { ...res, status: "blocked" };
  }
  if (skill.level === LEVELS.SAFE) return execute(store, userId, plan);
  const row = buildRequest(store, userId, plan, options.detail);
  return {
    status: "needs-approval",
    request: row,
    reply: options.reply || `I can do this, but I need your yes first. ${row.detail}. Say “yes” and I will do it now.`,
  };
}

async function handle(store, userId, text) {
  const clean = tidy(text);
  if (!clean) return { status: "unknown", reply: "" };

  // A spoken yes or no answers the request that is waiting.
  if (YES.test(clean) || NO.test(clean)) {
    const confirmed = await confirmWaiting(store, userId, YES.test(clean));
    if (confirmed) return confirmed;
  }

  // Several orders in one sentence: run them in order.
  const parts = planner.splitCommands(clean).map((part) => tidy(part)).filter(Boolean);
  if (parts.length > 1) {
    const replies = [];
    let last = null;
    for (let i = 0; i < parts.length; i++) {
      const res = await runSingle(store, userId, parts[i]);
      if (res.status === "unknown") {
        if (!replies.length) return res;
        return {
          status: "failed",
          reply: `${replies.join(" ")} I could not match the next part, “${parts[i]}”, to a command.`,
        };
      }
      if (res.reply) replies.push(res.reply);
      last = res;
      if (res.status === "needs-approval") {
        const rest = parts.length - 1 - i;
        if (rest > 0) replies.push(`${rest} more step${rest > 1 ? "s" : ""} wait until you approve this one.`);
        return { ...res, reply: replies.join(" ") };
      }
    }
    return { ...(last || {}), status: last?.status || "done", reply: replies.join(" "), steps: replies.length };
  }

  return runSingle(store, userId, clean);
}

async function approve(store, userId, id, word) {
  const request = pending.get(id);
  if (!request || request.userId !== userId) return { status: "failed", reply: "That request is no longer waiting." };
  if (request.needsWord && String(word || "").trim().toUpperCase() !== "APPROVE") {
    return { status: "failed", reply: "The word did not match, so I did nothing." };
  }
  pending.delete(id);
  persistPending();
  return execute(store, userId, { skill: request.skill, args: request.args });
}

function deny(id) {
  pending.delete(id);
  persistPending();
  return { status: "done", reply: "Fine, I did nothing." };
}

function waiting() {
  return [...pending.values()];
}

function history(store, userId) {
  const rows = Array.isArray(store.data.automation) ? store.data.automation : [];
  return rows.filter((row) => !row.userId || row.userId === userId).slice(0, 80);
}

function logLine(store, userId, text) {
  const target = path.join(store.dir, "automation.log");
  try {
    fs.appendFileSync(target, `${new Date().toISOString()} ${userId || "-"} ${text}\n`, "utf8");
  } catch {
    /* ignore */
  }
}

module.exports = {
  handle,
  approve,
  deny,
  waiting,
  history,
  stopAll,
  setEmitter,
  restore,
  request,
  runPlan,
  persistPending,
  logLine,
  describe,
  plan: planRules,
  LEVELS,
};
