const fs = require("fs");
const path = require("path");

const { SKILLS, LEVELS, find } = require("./skills.cjs");
const planner = require("./planner.cjs");
const freefall = require("./freefall.cjs");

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

function setEmitter(fn) {
  emit = fn || (() => {});
}

function stopAll() {
  stopFlag = true;
  pending.clear();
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
  const prefs = store.profile(userId).prefs;
  const key = prefs.llmKey || process.env.OPENAI_API_KEY;
  if (!key) return null;
  const catalog = SKILLS.filter((s) => s.level !== LEVELS.BLOCKED)
    .map((s) => `${s.id}(${s.args.join(", ")})`)
    .join("; ");
  const base = (prefs.llmBaseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = prefs.llmModel || process.env.OPENAI_MODEL || "gpt-4o-mini";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 200,
        messages: [
          {
            role: "system",
            content:
              "You map one spoken request to one skill. Reply with JSON only: {\"skill\":\"id\",\"args\":{...}}. " +
              "Use only these skills: " +
              catalog +
              ". If no skill fits, reply {\"skill\":\"none\"}.",
          },
          { role: "user", content: text },
        ],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const raw = String(data?.choices?.[0]?.message?.content || "").trim();
    const json = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
    const parsed = JSON.parse(json);
    if (!parsed?.skill || parsed.skill === "none" || !find(parsed.skill)) return null;
    store.addUsage("tokens", data.usage?.total_tokens ?? 120, { kind: "automation" });
    return { skill: parsed.skill, args: parsed.args || {} };
  } catch {
    clearTimeout(timer);
    return null;
  } finally {
    clearTimeout(timer);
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
  };
}

/**
 * Runs one command. Safe work happens now; everything else becomes a request
 * that the user must approve in the app.
 */
async function handle(store, userId, text) {
  const clean = tidy(text);
  if (!clean) return { status: "unknown", reply: "" };

  const rules = planRules(clean);
  const plan = rules || (await planWithModel(store, userId, clean));
  if (!plan) return { status: "unknown", reply: "" };

  const skill = find(plan.skill);
  if (!skill) return { status: "unknown", reply: "" };

  if (skill.level === LEVELS.BLOCKED) {
    const res = await execute(store, userId, plan);
    return { ...res, status: "blocked" };
  }

  if (skill.level === LEVELS.SAFE) return execute(store, userId, plan);

  const id = `req-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  const request = {
    id,
    userId,
    ts: new Date().toISOString(),
    skill: plan.skill,
    title: skill.title,
    level: skill.level,
    detail: describe(plan),
    needsWord: skill.level === LEVELS.HIGH,
    args: plan.args,
  };
  pending.set(id, request);
  emit({ type: "auto:approval", request });
  return {
    status: "needs-approval",
    request,
    reply:
      skill.level === LEVELS.HIGH
        ? `That is a high-risk action. I need your yes plus the word APPROVE in the app. ${request.detail}.`
        : `I can do this, but I need your yes first. ${request.detail}.`,
  };
}

async function approve(store, userId, id, word) {
  const request = pending.get(id);
  if (!request || request.userId !== userId) return { status: "failed", reply: "That request is no longer waiting." };
  pending.delete(id);
  if (request.needsWord && String(word || "").trim().toUpperCase() !== "APPROVE") {
    return { status: "failed", reply: "The word did not match, so I did nothing." };
  }
  return execute(store, userId, { skill: request.skill, args: request.args });
}

function deny(id) {
  pending.delete(id);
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
  logLine,
  describe,
  plan: planRules,
  LEVELS,
};
