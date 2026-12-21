const test = require("node:test");
const assert = require("node:assert");

const { planRules } = require("../electron/planner.cjs");
const { findWhen, stripWhen } = require("../electron/timeparse.cjs");

test("plans a reminder with a clock time", () => {
  const plan = planRules("Remind me to call Mom at 7 PM");
  assert.equal(plan.skill, "create_reminder");
  assert.equal(plan.args.text, "call Mom");
  const when = new Date(plan.args.when);
  assert.equal(when.getHours(), 19);
  assert.equal(when.getMinutes(), 0);
});

test("plans a reminder in a few minutes", () => {
  const now = new Date();
  const plan = planRules("remind me to stretch in 20 minutes");
  assert.equal(plan.skill, "create_reminder");
  assert.equal(plan.args.text, "stretch");
  const diff = Math.round((new Date(plan.args.when).getTime() - now.getTime()) / 60000);
  assert.ok(diff >= 19 && diff <= 21, `expected about 20 minutes, got ${diff}`);
});

test("plain note wording is not a reminder", () => {
  const plan = planRules("make a note that says buy milk");
  assert.equal(plan.skill, "create_note");
});

test("plans a WhatsApp message from natural speech", () => {
  const plan = planRules("Send Rahul a WhatsApp message saying I'll be ten minutes late");
  assert.equal(plan.skill, "send_message");
  assert.equal(plan.args.app, "whatsapp");
  assert.equal(plan.args.contact, "Rahul");
  assert.match(plan.args.text, /ten minutes late/);
});

test("plans telling someone something as a chat message", () => {
  const plan = planRules("tell Priya I reached home");
  assert.equal(plan.skill, "send_message");
  assert.equal(plan.args.contact, "Priya");
});

test("plans volume as a percentage", () => {
  const plan = planRules("set volume to 40%");
  assert.equal(plan.skill, "volume");
  assert.equal(plan.args.action, "set");
  assert.equal(plan.args.percent, 40);
});

test("plans window and app switching", () => {
  assert.deepEqual(planRules("minimise this window"), { skill: "window_control", args: { action: "minimize" } });
  assert.deepEqual(planRules("switch to VS Code"), { skill: "focus_app", args: { app: "VS Code" } });
  assert.deepEqual(planRules("close this application"), { skill: "window_control", args: { action: "close" } });
});

test("plans folders and the newest PDF", () => {
  const folder = planRules("open Downloads");
  assert.equal(folder.skill, "open_folder");
  assert.equal(folder.args.name, "downloads");
  const pdf = planRules("find my latest PDF");
  assert.equal(pdf.skill, "latest_file");
  assert.equal(pdf.args.kind, "pdf");
});

test("plans opening a known site and an app", () => {
  assert.deepEqual(planRules("open YouTube"), { skill: "open_website", args: { site: "YouTube" } });
  assert.deepEqual(planRules("open Chrome"), { skill: "open_app", args: { app: "Chrome" } });
});

test("plans Freefall desktop agent commands", () => {
  assert.deepEqual(planRules("freefall status"), { skill: "freefall_status", args: {} });
  assert.deepEqual(planRules("freefall plan scroll down"), { skill: "freefall_plan", args: { task: "scroll down" } });
  assert.deepEqual(planRules("use freefall to open Notepad"), { skill: "freefall_agent", args: { task: "open Notepad" } });
  assert.deepEqual(planRules("desktop agent type hello"), { skill: "freefall_agent", args: { task: "type hello" } });
});

test("keeps dangerous requests closed", () => {
  const plan = planRules("turn off my antivirus");
  assert.equal(plan.skill, "refuse");
});

test("unknown sentences get no plan", () => {
  assert.equal(planRules("what is the weather in Kochi"), null);
});

test("time parser leaves no time words in the reminder text", () => {
  assert.equal(stripWhen("call Mom at 7 PM"), "call Mom");
  assert.equal(stripWhen("buy milk tomorrow at 9 am"), "buy milk");
  const tomorrow = findWhen("tomorrow at 9 am", new Date(2026, 0, 5, 12, 0, 0));
  assert.equal(tomorrow.when.getDate(), 6);
  assert.equal(tomorrow.when.getHours(), 9);
});
