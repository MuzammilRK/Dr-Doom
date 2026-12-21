import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseWakePhrase, createWakeMachine } from "../src/lib/wakeWordCore.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const branding = require("../electron/branding.cjs");
const persona = require("../electron/persona.cjs");
const planner = require("../electron/planner.cjs");
const config = require("../electron/config.cjs");
const { Store, DEFAULT_PREFS } = require("../electron/store.cjs");

test("central branding has the Dr Doom and Victor identity", () => {
  assert.equal(branding.APP_NAME, "Dr Doom");
  assert.equal(branding.ASSISTANT_NAME, "Victor");
  assert.equal(branding.WAKE_WORD, "Victor");
  assert.equal(branding.APP_TAGLINE, "Your Personal AI System");
});

test("Victor persona is consistent across prompts and identity line", () => {
  assert.match(persona.IDENTITY_LINE, /I am Victor, the AI assistant inside Dr Doom\./);
  const prompt = persona.systemPrompt("Extra rule.");
  assert.match(prompt, /Victor/);
  assert.match(prompt, /Dr Doom/);
  assert.match(prompt, /never claim an operation succeeded unless it has been verified/i);
  assert.match(prompt, /Extra rule\./);
  assert.match(persona.identityAnswer(), /I am Victor, the AI assistant inside Dr Doom\./);
});

test("planner accepts Victor and Dr Doom as wake names", () => {
  assert.equal(planner.tidy("Victor, open notepad"), "open notepad");
  assert.equal(planner.tidy("Hey Victor open notepad"), "open notepad");
  assert.equal(planner.tidy("Dr Doom open notepad"), "open notepad");
  const plan = planner.planRules("Victor, open notepad");
  assert.equal(plan.skill, "open_app");
  assert.match(plan.args.app, /notepad/i);
});

test("wake phrase parser matches only the whole name at the start", () => {
  assert.deepEqual(parseWakePhrase("Victor"), { wake: true, rest: "" });
  assert.deepEqual(parseWakePhrase("Victor, open Chrome"), { wake: true, rest: "open Chrome" });
  assert.deepEqual(parseWakePhrase("Hey Victor, what time is it?"), { wake: true, rest: "what time is it" });
  assert.equal(parseWakePhrase("victory is near").wake, false);
  assert.equal(parseWakePhrase("the victor writes history").wake, false);
  assert.equal(parseWakePhrase("").wake, false);
  // A loose sensitivity accepts a short filler before the name.
  assert.equal(parseWakePhrase("ok victor", { sensitivity: 0.9 }).wake, true);
  assert.equal(parseWakePhrase("ok victor", { sensitivity: 0.4 }).wake, false);
});

test("wake state machine goes standby to activated to listening and back", () => {
  const machine = createWakeMachine({ enabled: true });
  assert.equal(machine.state, "standby");
  // Ordinary speech with the name in the middle does not wake it.
  assert.equal(machine.transcript("the victor is a character").action, "none");
  assert.equal(machine.state, "standby");

  const wake = machine.transcript("Victor", 1000);
  assert.equal(wake.action, "activated");
  assert.equal(machine.state, "activated");

  const command = machine.transcript("open Chrome", 2000);
  assert.equal(command.action, "instruction");
  assert.equal(command.text, "open Chrome");
  assert.equal(machine.state, "processing");

  machine.done();
  assert.equal(machine.state, "standby");

  // "Victor open Chrome" in one sentence skips the wait.
  const oneShot = machine.transcript("Victor open Chrome", 3000);
  assert.equal(oneShot.action, "instruction");
  assert.equal(oneShot.text, "open Chrome");

  // An ignored activation returns to standby after the timeout.
  machine.done();
  machine.transcript("Victor", 4000);
  assert.equal(machine.tick(20000), true);
  assert.equal(machine.state, "standby");

  // Mute turns monitoring off; nothing wakes while muted.
  machine.mute();
  assert.equal(machine.state, "offline");
  assert.equal(machine.transcript("Victor", 21000).action, "none");
  machine.unmute();
  assert.equal(machine.state, "standby");
});

test("only male voices are allowed and old female prefs migrate safely", () => {
  const voiceSrc = fs.readFileSync(path.join(root, "electron", "voice.cjs"), "utf8");
  assert.match(voiceSrc, /=== "male"/);
  assert.doesNotMatch(voiceSrc, /=== "female"/);
  assert.notEqual(config.ELEVENLABS_VOICE_ID, "cgSgspJ2msm6clMCkdW9");
  assert.equal(DEFAULT_PREFS.voiceId, config.ELEVENLABS_VOICE_ID);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-brand-"));
  try {
    const file = path.join(dir, "radha-data.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        sessionUserId: "u1",
        users: [{ id: "u1", name: "Alex" }],
        profiles: {
          u1: {
            survey: { callMe: "Alex" },
            prefs: { voiceId: "cgSgspJ2msm6clMCkdW9", elevenLabsKey: "user-key" },
          },
        },
        tasks: [{ id: "t1", instruction: "old task" }],
      }),
    );
    const store = new Store(dir);
    assert.equal(store.data.tasks.length, 1);
    const profile = store.profile("u1");
    assert.equal(profile.prefs.voiceId, DEFAULT_PREFS.voiceId);
    assert.equal(profile.prefs.elevenLabsKey, "user-key");
    assert.equal(profile.survey.callMe, "Alex");

    // A saved female Windows voice also moves to a male one.
    store.data.profiles.u1.prefs.voiceId = "win:Microsoft Zira";
    assert.equal(store.profile("u1").prefs.voiceId, "win:Microsoft David");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("design tokens are white, orange, purple and green as requested", () => {
  const css = fs.readFileSync(path.join(root, "src", "styles", "theme.css"), "utf8").toLowerCase();
  assert.match(css, /--bg: #f7f8fa/);
  assert.match(css, /--card: #ffffff/);
  assert.match(css, /--orange: #ef862f/);
  assert.match(css, /--orange-deep: #db7222/);
  assert.match(css, /--violet: #7957b5/);
  assert.match(css, /--green: #36986b/);
  assert.match(css, /--ink: #242936/);
  assert.match(css, /--line: #e6e8ed/);
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /<title>Dr Doom<\/title>/);
});
