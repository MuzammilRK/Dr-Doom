/**
 * Universal Command Engine.
 *
 * One entry point for spoken and typed commands. It reads the sentence with
 * local rules, says what it understood, and runs the matching skill through the
 * normal permission gate. No AI credit is used here.
 */

const automation = require("./automation.cjs");
const skills = require("./skills.cjs");
const apps = require("./apps.cjs");

/** A short, plain description of the action, for the preview card. */
function describe(plan) {
  const skill = skills.find(plan.skill);
  if (!skill) return "Unknown action";
  const args = plan.args || {};
  const detail = [
    args.app,
    args.site,
    args.task,
    args.contact,
    args.text,
    args.name,
    args.query,
    args.page,
    args.action,
    args.percent !== undefined ? `${args.percent}%` : "",
    args.kind,
    args.when ? new Date(args.when).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "",
  ]
    .filter(Boolean)
    .map(String)
    .join(" · ");
  return detail ? `${skill.title}: ${detail}` : skill.title;
}

function agentFor(skillId) {
  if (["send_message", "send_email"].includes(skillId)) return "communication";
  if (["open_app", "focus_app", "window_control", "volume", "screenshot", "lock_pc", "open_settings", "type_text", "press_keys", "freefall_plan", "freefall_agent", "freefall_status"].includes(skillId)) return "desktop";
  if (["find_file", "open_file", "latest_file", "open_folder", "create_folder", "create_note", "delete_file", "upload_file"].includes(skillId)) return "files";
  if (["search_web", "open_website", "browser_open", "browser_click", "browser_type"].includes(skillId)) return "browser";
  if (["play_media", "media_control", "trim_video"].includes(skillId)) return "media";
  if (["create_reminder", "list_reminders"].includes(skillId)) return "scheduler";
  return "desktop";
}

/**
 * Reads one sentence with local rules only.
 * The window shows this before anything runs.
 */
function preview(text) {
  const clean = String(text || "").trim();
  if (!clean) return { ok: false, understood: false, error: "Say or type a command first." };
  const plan = automation.plan(clean);
  if (!plan) {
    return {
      ok: true,
      understood: false,
      text: clean,
      hint: "No local rule matched this sentence. Type it as an AI request instead.",
    };
  }
  const skill = skills.find(plan.skill);
  if (!skill) return { ok: true, understood: false, text: clean };
  return {
    ok: true,
    understood: true,
    text: clean,
    skill: plan.skill,
    args: plan.args,
    title: skill.title,
    detail: describe(plan),
    agent: agentFor(plan.skill),
    risk: skill.level,
    needsApproval: skill.level !== skills.LEVELS.SAFE,
    blocked: skill.level === skills.LEVELS.BLOCKED,
  };
}

/** Runs one command through the same permission gate as the console. */
async function run(store, userId, text) {
  return automation.handle(store, userId, text);
}

/** The command library and the app registry for the Commands screen. */
async function library() {
  return {
    ok: true,
    skills: skills.list(),
    apps: await apps.registry(),
  };
}

function reminders(store, userId) {
  const rows = Array.isArray(store.data.reminders) ? store.data.reminders : [];
  return rows
    .filter((row) => !row.userId || row.userId === userId)
    .sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)))
    .slice(0, 40);
}

/**
 * Reminders whose time has come and that were not announced yet.
 * The caller shows them and saves the store.
 */
function dueReminders(store, now = new Date()) {
  const rows = Array.isArray(store.data.reminders) ? store.data.reminders : [];
  const due = [];
  rows.forEach((row) => {
    if (row.done || row.notified) return;
    const at = new Date(row.dueAt).getTime();
    if (Number.isFinite(at) && at <= now.getTime()) {
      row.notified = true;
      due.push(row);
    }
  });
  return due;
}

module.exports = { preview, run, library, reminders, dueReminders, describe, agentFor };
