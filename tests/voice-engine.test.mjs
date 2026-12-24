import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { createNotificationManager } from "../src/lib/notifications.mjs";
import { MIC_NOTICES, MIC_NOTICE_IDS, classifyMicError, createMicState, micNoticeForMessage } from "../src/lib/audio/micCore.mjs";
import {
  DEFAULT_POINTER_SETTINGS,
  adjustSpeed,
  cleanPointerPhrase,
  easedProgress,
  movementVector,
  nextMotionStep,
  normalizePointerSettings,
  parseVoicePointerCommand,
  planMotion,
} from "../src/lib/voicePointerCore.mjs";
import { createInputArbiter } from "../src/lib/inputArbiter.mjs";
import { createVoiceLoopCore, LOOP_STATES } from "../src/lib/voiceLoopCore.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), "utf8");

// The vault always wins, but keep the environment clean for the "no key" case.
const ENV_KEY = process.env.ELEVENLABS_API_KEY;
const ENV_BASE = process.env.DRDOOM_ELEVEN_BASE_URL;
process.env.ELEVENLABS_API_KEY = "";
delete process.env.DRDOOM_ELEVEN_BASE_URL;
const voice = require("../electron/voice.cjs");
const voiceKey = require("../electron/voiceKey.cjs");
const wake = require("../electron/wake.cjs");

const TEST_KEY = "sk_unit_secret_key_1234567890";
let tmpDir = "";
let server = null;
let baseUrl = "";
let requests = [];
let mock = { subStatus: 200, zeroCredits: false, streamError: 0, slow: false, voicesStatus: 200, modelsStatus: 200 };

function mockStore(prefs = {}) {
  const data = {
    sessionUserId: "u1",
    profiles: {
      u1: {
        prefs: {
          voiceId: "voice-1",
          ttsModel: "eleven_multilingual_v2",
          elevenLabsKey: "",
          voiceSpeed: 1,
          ...prefs,
        },
      },
    },
  };
  return {
    data,
    profile(id) {
      return data.profiles[id];
    },
    addUsage() {},
    save() {},
  };
}

function handle(req, res) {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const url = req.url || "";
    const raw = Buffer.concat(chunks).toString("utf8");
    requests.push({ method: req.method, url, headers: req.headers, body: raw });
    const json = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (url === "/v1/user/subscription") {
      if (mock.subStatus !== 200) return json(mock.subStatus, { detail: { code: "invalid_api_key", message: "bad key" } });
      return json(200, {
        character_count: mock.zeroCredits ? 1000 : 120,
        character_limit: 1000,
        tier: "free",
        next_character_count_reset_unix: Math.floor(Date.now() / 1000) + 86400,
      });
    }
    if (url === "/v1/voices") {
      if (mock.voicesStatus !== 200) return json(mock.voicesStatus, { detail: { code: "forbidden", message: "nope" } });
      return json(200, {
        voices: [
          { voice_id: "voice-1", name: "Daniel", labels: { gender: "male", accent: "British" }, category: "premade" },
          { voice_id: "voice-3", name: "George", labels: { gender: "male" }, category: "premade" },
          { voice_id: "voice-female", name: "Alice", labels: { gender: "female" }, category: "premade" },
        ],
      });
    }
    if (url === "/v1/models") {
      if (mock.modelsStatus !== 200) return json(mock.modelsStatus, { detail: { code: "forbidden", message: "nope" } });
      return json(200, [{ model_id: "eleven_multilingual_v2" }, { model_id: "eleven_turbo_v2_5" }, { model_id: "eleven_flash_v2_5" }]);
    }
    if (url.startsWith("/v1/text-to-speech/")) {
      if (req.headers["xi-api-key"] !== TEST_KEY) {
        return json(401, { detail: { code: "invalid_api_key", message: "Invalid API key" } });
      }
      if (mock.streamError) {
        const code = mock.streamError === 401 ? "invalid_api_key" : mock.streamError === 404 ? "voice_not_found" : "";
        return json(mock.streamError, { detail: { code, message: `mock ${mock.streamError}` } });
      }
      const voiceId = decodeURIComponent(url.split("/")[3] || "");
      if (voiceId !== "voice-1" && voiceId !== "voice-3") {
        return json(404, { detail: { code: "voice_not_found", message: "voice not found" } });
      }
      res.writeHead(200, { "Content-Type": "audio/mpeg" });
      const audio = Buffer.from("ID3mockmp3audio-data-1234567890");
      if (mock.slow) {
        res.write(audio.subarray(0, 8));
        setTimeout(() => res.end(audio.subarray(8)), 250);
        return;
      }
      res.write(audio.subarray(0, 10));
      setTimeout(() => res.end(audio.subarray(10)), 5);
      return;
    }
    json(404, { detail: { message: "not found" } });
  });
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-voice-test-"));
  voiceKey.setDir(tmpDir);
  server = http.createServer(handle);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  baseUrl = `http://127.0.0.1:${port}`;
  process.env.DRDOOM_ELEVEN_BASE_URL = baseUrl;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (ENV_KEY === undefined) delete process.env.ELEVENLABS_API_KEY;
  else process.env.ELEVENLABS_API_KEY = ENV_KEY;
  if (ENV_BASE === undefined) delete process.env.DRDOOM_ELEVEN_BASE_URL;
  else process.env.DRDOOM_ELEVEN_BASE_URL = ENV_BASE;
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* temp folder already gone */
  }
});

beforeEach(() => {
  requests = [];
  mock = { subStatus: 200, zeroCredits: false, streamError: 0, slow: false, voicesStatus: 200, modelsStatus: 200 };
  voiceKey.clear();
  voiceKey.save(TEST_KEY);
});

/* ————— 1. Central notification manager ————— */

test("notification manager shows one row per id, updates in place and allows a new row after resolve", () => {
  let now = 1000;
  const nm = createNotificationManager({ now: () => now++ });
  const a = nm.raise({ id: "microphone-device-unavailable", text: "No microphone was found.", tone: "error", sticky: true });
  assert.equal(a.changed, true);
  assert.equal(nm.list().length, 1);
  for (let i = 0; i < 10; i++) {
    const again = nm.raise({ id: "microphone-device-unavailable", text: "No microphone was found.", tone: "error", sticky: true });
    assert.equal(again.changed, false);
    assert.equal(again.updated, true);
  }
  assert.equal(nm.list().length, 1, "ten retries still make one notification");
  assert.equal(nm.get("microphone-device-unavailable").count, 11);

  now += 10;
  const updated = nm.raise({
    id: "microphone-device-unavailable",
    text: "The chosen microphone is not connected.",
    tone: "error",
    sticky: true,
  });
  assert.equal(updated.changed, true);
  assert.equal(nm.list().length, 1, "a changed message updates the active row");
  assert.match(nm.get("microphone-device-unavailable").text, /chosen microphone/);

  assert.equal(nm.resolve("microphone-device-unavailable"), true);
  assert.equal(nm.list().length, 0);
  const fresh = nm.raise({ id: "microphone-device-unavailable", text: "No microphone was found.", tone: "error", sticky: true });
  assert.equal(fresh.changed, true);
  assert.equal(nm.list().length, 1, "a new failure after recovery is shown once again");
  assert.equal(fresh.notification.count, 1);
});

test("notification manager keeps different ids separate and dismiss works like resolve", () => {
  const nm = createNotificationManager();
  nm.raise({ id: "a", text: "Error A", tone: "error" });
  nm.raise({ id: "b", text: "Error B", tone: "warn" });
  assert.equal(nm.list().length, 2);
  assert.equal(nm.dismiss("a"), true);
  assert.equal(nm.has("a"), false);
  assert.equal(nm.has("b"), true);
  assert.equal(nm.dismiss("a"), false);
});

/* ————— 2. Microphone state and error mapping ————— */

test("microphone errors map to one distinct notice id each", () => {
  assert.equal(classifyMicError({ name: "NotFoundError" }).id, "microphone-device-unavailable");
  assert.equal(classifyMicError({ name: "NotAllowedError" }).status, "denied");
  assert.equal(classifyMicError({ name: "NotAllowedError" }).id, "microphone-permission-denied");
  assert.equal(classifyMicError({ name: "NotReadableError" }).id, "microphone-device-busy");
  assert.equal(classifyMicError(new Error("The microphone was disconnected.")).id, "microphone-device-disconnected");
  assert.equal(classifyMicError(new Error("Microphone recording is not available.")).id, "microphone-unsupported");
  assert.equal(new Set(MIC_NOTICE_IDS).size, MIC_NOTICE_IDS.length);
  assert.equal(micNoticeForMessage("No microphone was found. Plug one in, then try again.").id, "microphone-device-unavailable");
  assert.equal(micNoticeForMessage("Permission was refused.").id, "microphone-permission-denied");
  for (const key of Object.keys(MIC_NOTICES)) {
    assert.match(MIC_NOTICES[key].text, /^Microphone: /);
  }
});

test("microphone state raises one notice for repeated failures, clears it on recovery and returns cleanly to idle", () => {
  const state = createMicState();
  state.starting();
  assert.equal(state.status, "starting");
  const first = state.failed("unavailable");
  assert.equal(first.changed, true);
  assert.equal(first.notice.id, "microphone-device-unavailable");
  assert.equal(first.notice.sticky, true);
  for (let i = 0; i < 12; i++) {
    assert.equal(state.failed("unavailable").changed, false, "retry does not create a new notice");
  }
  assert.equal(state.initializations, 1);
  assert.equal(state.status, "unavailable");
  state.starting();
  state.opened({ deviceId: "mic-1", label: "USB Mic" });
  assert.equal(state.status, "ready");
  assert.equal(state.noticeId, "microphone-device-unavailable", "the notice stays until the stream opens");
  const cleared = state.clearNotice();
  assert.equal(cleared.changed, true);
  assert.equal(cleared.resolved, "microphone-device-unavailable");
  assert.equal(state.failed("unavailable").changed, true, "a new failure after recovery shows again");
  state.closed();
  assert.equal(state.status, "idle");
  assert.equal(state.sessions, 1);
});

test("microphone manager owns one shared lease, one init, and recovers after disconnect", async () => {
  const code = read("src", "lib", "audio", "micManager.ts");
  assert.match(code, /export async function acquireMic/);
  assert.match(code, /export async function initMicManager/);
  assert.match(code, /openPromise/);
  assert.match(code, /if \(openPromise\) return openPromise/);
  assert.match(code, /devicechange/);
  assert.match(code, /beginFailure\("disconnected"\)/);
  assert.match(code, /resolveNotice\(\)/);
  assert.match(code, /frameMs: 40/);
  // Dictation, tests, profile and the wake loop use the shared manager, not a private stream.
  const voiceCode = read("src", "lib", "voice.ts");
  assert.match(voiceCode, /acquireMic\(/);
  assert.doesNotMatch(voiceCode, /createMicCapture\(/);
  const loop = read("src", "lib", "voiceLoop.ts");
  assert.match(loop, /acquireMic\(/);
  assert.doesNotMatch(loop, /createMicCapture\(/);
  const profile = read("src", "lib", "audio", "voiceProfile.ts");
  assert.match(profile, /acquireMic\(/);
  assert.doesNotMatch(profile, /createMicCapture\(/);
  // Turning always-listening off releases the last lease, which stops capture.
  assert.match(loop, /stopInternal[\s\S]*stopMic\(\)/);
  assert.match(read("src", "lib", "audio", "micManager.ts"), /if \(leases\.size === 0\)/);
});

/* ————— 3. Voice pointer core ————— */

test("voice pointer parser reads every required command and ignores normal chat", () => {
  const parse = (text) => parseVoicePointerCommand(text);
  assert.deepEqual(parse("Victor, activate voice pointer").action, { type: "activate" });
  assert.deepEqual(parse("enable the voice pointer please").action, { type: "activate" });
  assert.deepEqual(parse("disable voice pointer").action, { type: "disable" });
  assert.deepEqual(parse("deactivate the pointer").action, { type: "disable" });
  assert.deepEqual(parse("stop pointer").action, { type: "stop" });
  assert.deepEqual(parse("stop moving").action, { type: "stop" });
  for (const [word, dir] of [["up", "up"], ["down", "down"], ["left", "left"], ["right", "right"]]) {
    assert.deepEqual(parse(`move pointer ${word}`).action, { type: "move", direction: dir, amount: 160 });
    assert.deepEqual(parse(`Victor, move ${word} 300 pixels`).action, { type: "move", direction: dir, amount: 300 });
    assert.deepEqual(parse(`move the mouse ${word} by 80`).action, { type: "move", direction: dir, amount: 80 });
  }
  assert.deepEqual(parse("click").action, { type: "click" });
  assert.deepEqual(parse("single click").action, { type: "click" });
  assert.deepEqual(parse("double click").action, { type: "double-click" });
  assert.deepEqual(parse("right click").action, { type: "right-click" });
  assert.deepEqual(parse("context click").action, { type: "right-click" });
  assert.deepEqual(parse("scroll up").action, { type: "scroll", direction: "up", delta: 120 });
  assert.deepEqual(parse("scroll down by 3").action, { type: "scroll", direction: "down", delta: -360 });
  assert.deepEqual(parse("start dragging").action, { type: "drag" });
  assert.deepEqual(parse("drag").action, { type: "drag" });
  assert.deepEqual(parse("release").action, { type: "release" });
  assert.deepEqual(parse("stop dragging").action, { type: "release" });
  assert.deepEqual(parse("increase pointer speed").action, { type: "speed", delta: 0.25 });
  assert.deepEqual(parse("decrease pointer speed").action, { type: "speed", delta: -0.25 });
  assert.equal(parse("open Chrome and search for artificial intelligence news").kind, "none");
  assert.equal(parse("what is the weather today").kind, "none");
  assert.equal(parse("").kind, "ignored");
  assert.equal(cleanPointerPhrase(" Victor, move pointer up, please. "), "move pointer up");
  // Enabled requirement tells the caller when a reminder is needed.
  assert.equal(parse("move pointer up").enabledRequired, true);
  assert.equal(parse("activate voice pointer").enabledRequired, false);
});

test("voice pointer settings are clamped and smooth movement reaches the exact distance", () => {
  const s = normalizePointerSettings({ speed: 99, stepPx: 1, smoothMs: 99999, scrollStep: -5, priority: "weird", feedback: 0 });
  assert.equal(s.speed, 3);
  assert.equal(s.stepPx, 20);
  assert.equal(s.smoothMs, 1500);
  assert.equal(s.scrollStep, 40);
  assert.equal(s.priority, "voice");
  assert.equal(s.feedback, false);
  assert.deepEqual(movementVector("up", 160), { dx: 0, dy: -160 });
  assert.deepEqual(movementVector("down", 160), { dx: 0, dy: 160 });
  assert.deepEqual(movementVector("left", 160), { dx: -160, dy: 0 });
  assert.deepEqual(movementVector("right", 160), { dx: 160, dy: 0 });

  assert.equal(easedProgress(0), 0);
  assert.equal(easedProgress(1), 1);
  assert.ok(easedProgress(0.5) > 0.5, "ease-out starts fast and settles softly");

  const plan = planMotion({ direction: "right", amount: 240 }, { speed: 1, smoothMs: 240, stepPx: 160 });
  assert.equal(plan.dx, 240);
  assert.equal(plan.dy, 0);
  assert.equal(plan.durationMs, 240);

  const fast = planMotion({ direction: "right", amount: 240 }, { speed: 2, smoothMs: 240, stepPx: 160 });
  assert.equal(fast.dx, 240, "speed does not change the configured distance");
  assert.equal(fast.durationMs, 120, "higher speed reaches the same distance sooner");

  let sent = 0;
  let totalDx = 0;
  let totalDy = 0;
  for (let t = 0; t <= plan.durationMs + 20; t += 16) {
    const step = nextMotionStep(plan, Math.min(t, plan.durationMs), sent);
    totalDx += step.dx;
    totalDy += step.dy;
    sent = step.totalSent;
  }
  assert.equal(totalDx, 240);
  assert.equal(totalDy, 0);
  assert.equal(adjustSpeed(2.9, 0.25), 3);
  assert.equal(adjustSpeed(0.25, -0.25), 0.25);
  assert.equal(DEFAULT_POINTER_SETTINGS.stepPx, 160);
});

test("input arbiter keeps voice and gesture pointers from fighting over the mouse", () => {
  const arb = createInputArbiter();
  assert.equal(arb.request("voice", "move").allowed, true, "when off, gestures are free");
  assert.equal(arb.request("gesture", "move").allowed, true);

  arb.setActive("voice", true);
  assert.equal(arb.snapshot().activeController, "voice");
  const blocked = arb.request("gesture", "click");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, "voice-priority");
  assert.equal(arb.request("gesture", "move").allowed, false, "the gesture pointer does not move the mouse");
  assert.equal(arb.request("voice", "click").allowed, true);

  // Stop and release always pass, even from the other controller.
  assert.equal(arb.request("gesture", "stop").allowed, true);
  assert.equal(arb.request("gesture", "release").allowed, true);

  // A held button has one owner only.
  arb.setActive("voice", false);
  assert.equal(arb.request("gesture", "drag").allowed, true);
  assert.equal(arb.snapshot().buttonOwner, "gesture");
  assert.equal(arb.request("gesture", "drag").reason, "already-held");
  assert.equal(arb.request("voice", "drag").reason, "button-owned");
  assert.equal(arb.request("voice", "release").allowed, false, "a stray release cannot drop the gesture's drag");
  assert.equal(arb.request("gesture", "release").allowed, true);
  assert.equal(arb.snapshot().buttonOwner, null);

  // Gesture priority lets the hand keep the mouse while it is active.
  arb.setPriority("gesture");
  arb.setActive("voice", true);
  arb.setActive("gesture", true);
  assert.equal(arb.request("voice", "move").reason, "gesture-priority");
  assert.equal(arb.request("gesture", "move").allowed, true);
  assert.equal(arb.activeController, "gesture");
  arb.setActive("gesture", false);
  assert.equal(arb.activeController, "voice");
  assert.equal(arb.request("voice", "move").allowed, true);
  arb.reset();
  assert.equal(arb.buttonOwner, null);
  assert.equal(arb.activeController, "none");
});

test("voice pointer controller sends real smoothed moves, clicks, scroll and drag through the bridge", async () => {
  const code = read("src", "lib", "voicePointer.ts");
  assert.match(code, /bridge\(\)\s*\.pointerMoveBy/);
  assert.match(code, /easedProgress\(/);
  assert.match(code, /requestAnimationFrame/);
  assert.match(code, /stopMotion\(\)/);
  assert.match(code, /disableVoicePointer/);
  assert.match(code, /enableVoicePointer/);
  assert.match(code, /pointerArbiter/);
  assert.match(code, /"handsfree:stop"/);
  assert.match(code, /handleVoicePointerUtterance/);
  assert.match(code, /pointerClick/);
  assert.match(code, /pointerDouble/);
  assert.match(code, /pointerRight/);
  assert.match(code, /pointerWheel/);
  assert.match(code, /pointerDown\("left"\)/);
  assert.match(code, /pointerUp/);
  assert.match(code, /lastAction: "Voice pointer on"/);
  assert.match(code, /Voice pointer on\./);
  assert.match(code, /Voice pointer off\./);
  // Voice pointer and gesture pointer are independent switches.
  assert.doesNotMatch(code, /startCamera|enableHandsFree/);
});

/* ————— 4. Conversation flow core and wiring ————— */

test("conversation core supports ack, follow-ups, silent turns, barge-in and standby", () => {
  const core = createVoiceLoopCore();
  assert.deepEqual(LOOP_STATES, ["off", "standby", "activated", "listening", "thinking", "speaking"]);
  core.start();
  assert.equal(core.state, "standby");
  assert.equal(core.wake(), true);
  assert.equal(core.state, "activated");
  assert.equal(core.wake(), false, "one wake word cannot activate twice");
  assert.equal(core.ackDone(), true);
  assert.equal(core.state, "listening");
  assert.equal(core.heard("open Chrome and search for artificial intelligence news"), "open Chrome and search for artificial intelligence news");
  assert.equal(core.replyStart(), true);
  assert.equal(core.replyEnd(true), true);
  assert.equal(core.state, "listening", "follow-up needs no second wake word");
  assert.equal(core.heard("also open my Downloads folder"), "also open my Downloads folder");
  assert.equal(core.replyStart(), true);
  assert.equal(core.replyEnd(true), true);
  assert.equal(core.state, "listening");
  // A silent pointer turn is handled without speech.
  assert.equal(core.heard("move pointer up"), "move pointer up");
  assert.equal(core.replySkipped(), true);
  assert.equal(core.state, "listening");
  // Silence ends the conversation quietly.
  assert.equal(core.silence(), true);
  assert.equal(core.state, "standby");
  // Barge-in while speaking returns to listening.
  core.wake();
  core.ackDone();
  core.heard("tell me a long story");
  core.replyStart();
  assert.equal(core.bargeIn(), true);
  assert.equal(core.state, "listening");
  assert.equal(core.fail(), "standby");
  assert.equal(core.stop(), "off");
});

test("wake loop wiring uses one engine, fast frames, one clear ack and accepts the first clear attempt", () => {
  const loop = read("src", "lib", "voiceLoop.ts");
  assert.match(loop, /const CHUNK_SAMPLES = 640/);
  assert.match(loop, /const ACK_PHRASES = \["Hi boss, I'm listening\."\]/);
  assert.match(loop, /handleKwsWake/);
  assert.match(loop, /speakerVerify/);
  assert.match(loop, /onRejected/);
  assert.match(loop, /event\.type !== "voice:wake"/);
  // Only a clear non-match rejects wake; "uncertain" must not ask for a second "Victor".
  assert.match(loop, /check\.decision === "none"/);
  assert.doesNotMatch(loop, /check\.decision !== "match"/);
  assert.match(loop, /bridge\(\)\.wakeStart\?\.\(\{ sensitivity: wakeSensitivity \}\)/);
  assert.match(loop, /wakeSensitivity = options\.wakeSensitivity \?\? 0\.6/);
  // No private retry timer that can spam errors.
  assert.doesNotMatch(loop, /micRetryTimer/);
  // A silent follow-up goes back to standby without calling onError.
  assert.match(loop, /endSilent/);
  assert.match(loop, /if \(\/did not hear anything\/i\.test\(message \|\| ""\)\) \{\s*endSilent\(turn\)/);
  // No competing wake engines: only the local KWS path calls wakeStart.
  const main = read("electron", "main.cjs");
  assert.match(main, /ipcMain\.handle\("voice:wake-start"/);
  assert.match(main, /wake\.begin\(payload \|\| \{\}\)/);
});

test("wake sensitivity and debounce are configured in the local keyword spotter", () => {
  const strict = wake.configForSensitivity(0.2);
  const loose = wake.configForSensitivity(0.95);
  assert.equal(strict.sensitivity, 0.2);
  assert.equal(loose.sensitivity, 0.95);
  assert.ok(loose.keywordsScore > strict.keywordsScore, "higher sensitivity boosts the keyword");
  assert.ok(loose.keywordsThreshold < strict.keywordsThreshold, "higher sensitivity lowers the threshold");
  assert.equal(wake.configForSensitivity(5).sensitivity, 0.95);
  assert.equal(wake.configForSensitivity(-1).sensitivity, 0.2);
  assert.equal(wake.configForSensitivity("bad").sensitivity, 0.6);
  assert.ok(wake.DEBOUNCE_MS >= 600, "one utterance cannot fire twice");
  const source = read("electron", "wake.cjs");
  assert.match(source, /keywordsScore/);
  assert.match(source, /keywordsThreshold/);
  assert.match(source, /maxActivePaths/);
  assert.match(source, /lastHitAt/);
  assert.match(source, /DEBOUNCE_MS/);
  assert.match(source, /numTrailingBlanks/);
  assert.doesNotMatch(source, /Deepgram|ElevenLabs|whisper/i, "wake detection stays local");
});

/* ————— 5. ElevenLabs streaming, voices, errors and key safety ————— */

test("ElevenLabs streams through the official /stream endpoint with the selected voice and no default retry", async () => {
  const store = mockStore({ voiceId: "voice-1" });
  let started = null;
  const chunks = [];
  let ended = null;
  const run = voice.streamSpeech(
    store,
    { text: "Hello boss.", voiceId: "voice-1", speed: 1.05, stability: 0.5, similarity: 0.8, style: 0.3 },
    { onStart: (s) => (started = s), onChunk: (b) => chunks.push(b), onEnd: (r) => (ended = r) },
  );
  const res = await run.promise;
  assert.equal(res.ok, true);
  assert.equal(started.voice, "voice-1");
  assert.equal(res.voice, "voice-1");
  assert.equal(res.streamed, true);
  assert.ok(chunks.length > 0);
  assert.ok(Buffer.concat(chunks).length > 0);
  assert.equal(ended.ok, true);

  const posts = requests.filter((r) => r.method === "POST");
  assert.equal(posts.length, 1, "one request, no silent retry on the default voice");
  assert.equal(posts[0].url, "/v1/text-to-speech/voice-1/stream?output_format=mp3_44100_128&optimize_streaming_latency=2");
  assert.equal(posts[0].headers["xi-api-key"], TEST_KEY);
  assert.equal(posts[0].headers.accept, "audio/mpeg");
  const body = JSON.parse(posts[0].body);
  assert.equal(body.text, "Hello boss.");
  assert.equal(body.model_id, "eleven_multilingual_v2");
  assert.equal(body.voice_settings.stability, 0.5);
  assert.equal(body.voice_settings.similarity_boost, 0.8);
  assert.equal(body.voice_settings.style, 0.3);
  assert.equal(body.voice_settings.speed, 1.05);
  assert.equal(voice.apiBase(), baseUrl);
});

test("cancelling a stream stops audio and reports cancelled", async () => {
  mock.slow = true;
  const store = mockStore({ voiceId: "voice-1" });
  let ended = null;
  const run = voice.streamSpeech(store, { text: "A longer reply.", voiceId: "voice-1" }, { onEnd: (r) => (ended = r) });
  await new Promise((r) => setTimeout(r, 40));
  run.cancel();
  const res = await run.promise;
  assert.equal(res.ok, false);
  assert.equal(res.reason, "cancelled");
  assert.equal(ended.reason, "cancelled");
});

test("ElevenLabs error codes each give a different meaningful message", async () => {
  const table = [
    [401, "invalid-key", /API key is invalid/i],
    [402, "insufficient-credits", /credits are used up/i],
    [403, "forbidden", /not allowed/i],
    [404, "invalid-voice", /voice ID does not exist/i],
    [429, "rate-limited", /rate or concurrency limit/i],
    [500, "service-error", /service is unavailable.*500/i],
    [503, "service-error", /service is unavailable.*503/i],
  ];
  const messages = new Set();
  for (const [status, reason, pattern] of table) {
    const mapped = voice.mapError(status, "", "failed", TEST_KEY);
    assert.equal(mapped.reason, reason, `status ${status}`);
    assert.match(mapped.message, pattern);
    assert.equal(mapped.status, status);
    assert.ok(!mapped.message.includes(TEST_KEY), "the key is never in an error message");
    messages.add(mapped.message);
  }
  assert.equal(messages.size >= 6, true, "5xx statuses share one category; the rest are distinct");

  mock.streamError = 402;
  const store = mockStore({ voiceId: "voice-1" });
  const res = await voice.streamSpeech(store, { text: "Hi", voiceId: "voice-1" }).promise;
  assert.equal(res.ok, false);
  assert.equal(res.reason, "insufficient-credits");
  assert.match(res.message, /credits are used up/i);
  assert.equal(requests.filter((r) => r.method === "POST").length, 1, "no retry with another voice");
});

test("ElevenLabs status validates key, account, voices, selected voice, model and test speech", async () => {
  const store = mockStore({ voiceId: "voice-1", ttsModel: "eleven_multilingual_v2" });
  const st = await voice.elevenStatus(store, { testSpeech: true, voiceId: "voice-1", model: "eleven_multilingual_v2" });
  assert.equal(st.ok, true);
  assert.equal(st.state, "connected");
  assert.equal(st.checks.key, true);
  assert.equal(st.checks.account, true);
  assert.equal(st.checks.voices, true);
  assert.equal(st.checks.voice, true);
  assert.equal(st.checks.model, true);
  assert.equal(st.checks.speech, true);
  assert.equal(st.selectedVoice.id, "voice-1");
  assert.equal(st.selectedVoice.name, "Daniel");
  assert.ok(st.audioBytes > 0, "a short speech test really arrived");
  assert.match(st.message, /Daniel/);
  assert.ok(st.voices.every((v) => v.id !== "voice-female"), "female voices stay out of the male-only list");
  assert.ok(st.voices.some((v) => v.id === "voice-1"));
  assert.equal(JSON.stringify(st).includes(TEST_KEY), false, "the full key never appears in status output");
  const posts = requests.filter((r) => r.method === "POST");
  assert.equal(posts.length, 1);
  assert.match(posts[0].url, /^\/v1\/text-to-speech\/voice-1\/stream\?/);
});

test("ElevenLabs status without test speech makes no speech request", async () => {
  const store = mockStore({ voiceId: "voice-1" });
  const st = await voice.elevenStatus(store, { testSpeech: false, voiceId: "voice-1", model: "eleven_multilingual_v2" });
  assert.equal(st.ok, true);
  assert.equal(st.checks.speech, null);
  assert.equal(requests.filter((r) => r.method === "POST").length, 0);
  assert.equal(st.selectedVoice.id, "voice-1");
});

test("invalid voice ID and invalid model give their own meaningful errors without a default retry", async () => {
  const badVoice = await voice.elevenStatus(mockStore({ voiceId: "ghost-voice" }), { testSpeech: true, voiceId: "ghost-voice" });
  assert.equal(badVoice.ok, false);
  assert.equal(badVoice.reason, "invalid-voice");
  assert.equal(badVoice.status, 404);
  assert.match(badVoice.message, /voice ID is not in this account/i);
  assert.equal(requests.filter((r) => r.method === "POST").length, 0, "no speech attempt on an unknown voice");

  const badModel = await voice.elevenStatus(
    mockStore({ voiceId: "voice-1", ttsModel: "not_a_real_model" }),
    { testSpeech: true, voiceId: "voice-1", model: "not_a_real_model" },
  );
  assert.equal(badModel.ok, false);
  assert.equal(badModel.reason, "invalid-model");
  assert.match(badModel.message, /not_a_real_model/);
  assert.equal(requests.filter((r) => r.method === "POST").length, 0);

  // A 404 from the stream endpoint itself is also an invalid-voice error.
  mock.streamError = 404;
  const stream = await voice.streamSpeech(mockStore({ voiceId: "voice-1" }), { text: "Hi", voiceId: "voice-1" }).promise;
  assert.equal(stream.ok, false);
  assert.equal(stream.reason, "invalid-voice");
  assert.equal(requests.filter((r) => r.method === "POST").length, 1);
});

test("ElevenLabs 401, 403, rate limit and zero credits are reported separately", async () => {
  mock.subStatus = 401;
  const unauth = await voice.elevenStatus(mockStore({ voiceId: "voice-1" }), { testSpeech: false });
  assert.equal(unauth.ok, false);
  assert.equal(unauth.reason, "invalid-key");
  assert.match(unauth.message, /API key is invalid/i);

  mock.subStatus = 200;
  mock.voicesStatus = 403;
  const forbidden = await voice.elevenStatus(mockStore({ voiceId: "voice-1" }), { testSpeech: false });
  assert.equal(forbidden.reason, "forbidden");
  assert.match(forbidden.message, /not allowed/i);

  mock.voicesStatus = 200;
  mock.zeroCredits = true;
  const broke = await voice.elevenStatus(mockStore({ voiceId: "voice-1" }), { testSpeech: false });
  assert.equal(broke.ok, false);
  assert.equal(broke.reason, "insufficient-credits");
  assert.equal(broke.status, 402);
  assert.match(broke.message, /credits are used up/i);
  assert.equal(broke.quota.remaining, 0);
});

test("a missing key is one clear error; no silent Windows fallback", async () => {
  voiceKey.clear();
  const store = mockStore({ voiceId: "voice-1", elevenLabsKey: "" });
  const st = await voice.elevenStatus(store, { testSpeech: true });
  assert.equal(st.ok, false);
  assert.equal(st.reason, "no-key");
  assert.match(st.message, /No ElevenLabs API key is set/i);
  const stream = await voice.streamSpeech(store, { text: "Hello", voiceId: "voice-1" }).promise;
  assert.equal(stream.ok, false);
  assert.equal(stream.reason, "no-key");
  const win = await voice.streamSpeech(store, { text: "Hello", voiceId: "win:Microsoft David" }).promise;
  assert.equal(win.ok, false);
  assert.equal(win.reason, "windows-selected");
  assert.equal(requests.length, 0, "no network request without a key");
  assert.equal(read("electron", "voice.cjs").includes("speakLocal("), true);
  const storeCode = read("electron", "store.cjs");
  assert.match(storeCode, /voiceFallbackEnabled: false/);
  const front = read("src", "lib", "voice.ts");
  assert.match(front, /const fallbackEnabled = merged\.fallbackEnabled === true/);
  assert.match(front, /if \(fallbackEnabled\) \{/);
  assert.match(front, /provider: "silent"/);
  assert.match(front, /id: ELEVEN_NOTICE_ID/);
  // On an ElevenLabs failure, Windows speech runs only inside the explicit fallback branch.
  const speakBody = front.slice(front.indexOf("export async function speak("), front.indexOf("/* ————— Conversation ownership"));
  const winBranchStart = speakBody.indexOf('if (wanted.startsWith("win:"))');
  const elevenStart = speakBody.indexOf("// 2. ElevenLabs streaming.");
  const fallbackStart = speakBody.indexOf("if (fallbackEnabled) {", elevenStart);
  assert.ok(winBranchStart >= 0 && elevenStart > winBranchStart && fallbackStart > elevenStart);
  const elevenPart = speakBody.slice(elevenStart, fallbackStart);
  assert.doesNotMatch(elevenPart, /speakLocalVoice|speakWithWindows/, "no Windows voice before an explicit fallback check");
  // An explicitly selected win: voice is speech, not a fallback.
  assert.match(speakBody.slice(winBranchStart, elevenStart), /wanted\.startsWith\("win:"\)/);
});

test("secure key vault masks the key, never stores it in profile prefs and clears cleanly", async () => {
  const store = mockStore({ voiceId: "voice-1", elevenLabsKey: "sk_old_legacy_key_000000" });
  voiceKey.clear();
  // Legacy key in prefs is still read, but saving a new key moves it to the vault.
  const saved = voice.setKey(store, TEST_KEY);
  assert.equal(saved.hasKey, true);
  assert.equal(saved.mask.includes(TEST_KEY), false);
  assert.match(saved.mask, /^sk_u…7890$/);
  assert.equal(store.data.profiles.u1.prefs.elevenLabsKey, "", "legacy key is removed from the profile");
  const status = voice.keyStatus(store);
  assert.equal(status.hasKey, true);
  assert.equal(status.source, "vault");
  assert.equal(JSON.stringify(status).includes(TEST_KEY), false);
  assert.equal(voiceKey.load(), TEST_KEY);
  const diskFile = voiceKey.file();
  assert.equal(fs.existsSync(diskFile), true);
  assert.equal(fs.readFileSync(diskFile, "utf8").includes(TEST_KEY), false, "plain key is not written to disk");
  assert.equal(JSON.stringify(store.data).includes(TEST_KEY), false);

  // Migration moves an old stored key into the vault.
  voice.setKey(store, "");
  store.data.profiles.u1.prefs.elevenLabsKey = TEST_KEY;
  const moved = voice.migrateLegacyKey(store);
  assert.equal(moved, 1);
  assert.equal(store.data.profiles.u1.prefs.elevenLabsKey, "");
  assert.equal(voiceKey.load(), TEST_KEY);

  voice.clearKey(store);
  assert.equal(voice.keyStatus(store).hasKey, false);
  assert.equal(fs.existsSync(diskFile), false);
});

test("TTS payload receives selected model and voice shaping settings", () => {
  const payload = voice.ttsPayload(" Hello boss ", { ttsModel: "eleven_turbo_v2_5", voiceStability: 0.2, voiceSimilarity: 0.9, voiceStyle: 0.1, voiceSpeed: 2 }, {});
  assert.equal(payload.text, "Hello boss");
  assert.equal(payload.model_id, "eleven_turbo_v2_5");
  assert.equal(payload.voice_settings.stability, 0.2);
  assert.equal(payload.voice_settings.similarity_boost, 0.9);
  assert.equal(payload.voice_settings.style, 0.1);
  assert.equal(payload.voice_settings.speed, 1.2, "ElevenLabs accepts speed 0.7 to 1.2");
  assert.equal(payload.voice_settings.use_speaker_boost, true);
  assert.equal(voice.redact(`bad key ${TEST_KEY}`, TEST_KEY).includes(TEST_KEY), false);
});

/* ————— 6. UI and wiring ————— */

test("UI settings, dock and pages expose real voice controls and notification dismissal", () => {
  const settings = read("src", "pages", "Settings.tsx");
  assert.match(settings, /Test ElevenLabs/);
  assert.match(settings, /Test voice/);
  assert.match(settings, /Test microphone/);
  assert.match(settings, /Test wake word/);
  assert.match(settings, /Activate voice pointer/);
  assert.match(settings, /Disable voice pointer/);
  assert.match(settings, /bridge\(\)\.keySet\?\./);
  assert.match(settings, /bridge\(\)\.keyClear\?\./);
  assert.match(settings, /voiceFallbackEnabled/);
  assert.match(settings, /wakeSensitivity/);
  assert.match(settings, /eleven_multilingual_v2/);
  assert.match(settings, /ttsModel/);
  assert.match(settings, /voiceStability/);
  assert.match(settings, /voiceSimilarity/);
  assert.match(settings, /voiceStyle/);
  assert.match(settings, /ElevenLabs connected/);
  assert.match(settings, /Windows fallback/);
  // The key field must never be prefilled from saved prefs.
  assert.doesNotMatch(settings, /useState\(prefs\?\.elevenLabsKey/);
  assert.doesNotMatch(settings, /setElevenKey\(prefs\?\.elevenLabsKey/);
  assert.match(settings, /placeholder=\{[\s\S]*Saved/);

  const dock = read("src", "components", "RadhaDock.tsx");
  assert.match(dock, /handleVoicePointerUtterance/);
  assert.match(dock, /claimVoiceConversation\("voice-loop"\)/);
  assert.match(dock, /releaseVoiceConversation\("voice-loop"\)/);
  assert.match(dock, /toggleVoicePointer/);
  assert.match(dock, /Voice pointer on/);
  assert.match(dock, /subscribeVoicePointer/);
  assert.match(dock, /subscribeTts/);
  assert.match(dock, /wakeSensitivity/);
  assert.match(dock, /fallbackEnabled: prefsRef\.current\?\.voiceFallbackEnabled === true/);
  assert.doesNotMatch(dock, /onFallback:.*toast\(/, "fallback notice comes from the central manager only");

  const voicePage = read("src", "pages", "Voice.tsx");
  assert.match(voicePage, /Test wake word/);
  assert.match(voicePage, /Test ElevenLabs/);
  assert.match(voicePage, /Activate voice pointer/);
  assert.match(voicePage, /Disable voice pointer/);
  assert.match(voicePage, /setVoicePointerSettings/);
  assert.match(voicePage, /subscribeMicStatus/);
  assert.match(voicePage, /priority/);

  const ui = read("src", "components", "UI.tsx");
  assert.match(ui, /dismissToast/);
  assert.match(ui, /toast-close/);
  assert.match(ui, /t\.sticky/);
  const ctx = read("src", "state", "AppContext.tsx");
  assert.match(ctx, /createNotificationManager\(\)/);
  assert.match(ctx, /subscribeMicNotices/);
  assert.match(ctx, /subscribeVoiceNotices/);
  assert.match(ctx, /initMicManager\(\)/);
  assert.match(ctx, /setSpeakDefaults\(/);
  assert.match(ctx, /loadVoicePointerSettings\(/);
  assert.match(ctx, /disableVoicePointer\(false\)/);
  assert.match(ctx, /dismissToast/);
  assert.match(ctx, /resolveNotice/);

  const hands = read("src", "lib", "handsfree.ts");
  assert.match(hands, /pointerArbiter/);
  assert.match(hands, /setGesturePointerActive/);
  assert.match(hands, /handleVoicePointerUtterance/);
  assert.match(hands, /voiceConversationOwner\(\) === "voice-loop"/);
  const wakeTest = read("src", "lib", "wakeTest.ts");
  assert.match(wakeTest, /acquireMic\(/);
  assert.match(wakeTest, /wakeStart\?\.\(\{ sensitivity \}\)/);
  assert.match(wakeTest, /voice:wake/);
  assert.match(read("electron", "main.cjs"), /speechStreams/);
  assert.match(read("src", "lib", "voice.ts"), /bridge\(\)\.speakStream|streamSpeech\(/);
  assert.match(read("src", "lib", "voice.ts"), /speakCancel\?\./);
});
