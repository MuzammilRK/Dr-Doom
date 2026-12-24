import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const lifecycle = require("../electron/lifecycle.cjs");
const { createWakeService } = require("../electron/audio/wake-service.cjs");

const root = path.resolve(import.meta.dirname, "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

test("lifecycle: close hides the window only when the tray setting is on", () => {
  assert.equal(lifecycle.hideOnClose({ settings: { closeToTray: true } }), true);
  assert.equal(lifecycle.hideOnClose({ settings: { closeToTray: false } }), false);
  assert.equal(lifecycle.hideOnClose({ settings: { closeToTray: true }, quitting: true }), false);
});

test("lifecycle: last window closes the app only when the tray setting is off", () => {
  assert.equal(lifecycle.quitOnAllClosed({ platform: "win32", settings: { closeToTray: false } }), true);
  assert.equal(lifecycle.quitOnAllClosed({ platform: "win32", settings: { closeToTray: true } }), false);
  assert.equal(lifecycle.quitOnAllClosed({ platform: "darwin", settings: { closeToTray: false } }), false);
});

test("lifecycle: listening and tray are independent", () => {
  const both = lifecycle.backgroundState({ closeToTray: true }, true);
  assert.equal(both.alwaysListening, true);
  assert.equal(both.wakeWordAfterClose, true);
  assert.equal(both.microphoneReleasedOnClose, false);

  const noTray = lifecycle.backgroundState({ closeToTray: false }, true);
  assert.equal(noTray.wakeWordAfterClose, false);
  assert.ok(lifecycle.closeWarning({ settings: { closeToTray: false }, alwaysListening: true }).includes("wake word stops"));

  const noListen = lifecycle.backgroundState({ closeToTray: true }, false);
  assert.equal(noListen.microphoneReleasedOnClose, true);
  assert.equal(lifecycle.closeWarning({ settings: { closeToTray: true }, alwaysListening: false }), "");

  const neither = lifecycle.backgroundState({ closeToTray: false }, false);
  assert.equal(neither.wakeWordAfterClose, false);
  assert.equal(neither.microphoneReleasedOnClose, true);
});

test("main process uses a single instance and the lifecycle rules", () => {
  const main = read("electron", "main.cjs");
  assert.match(main, /requestSingleInstanceLock\(\)/);
  assert.match(main, /app\.on\("second-instance", \(\) => showWindow\(\)\)/);
  assert.match(main, /if \(!primaryInstance\) return;/);
  assert.match(main, /require\("\.\/lifecycle\.cjs"\)/);
  assert.match(main, /lifecycle\.hideOnClose\(/);
  assert.match(main, /lifecycle\.quitOnAllClosed\(/);
  assert.match(main, /lifecycle\.closeWarning\(/);
  assert.match(main, /if \(win\.isMinimized\(\)\) win\.restore\(\);/);
  assert.doesNotMatch(main, /window-all-closed[\s\S]{0,120}app\.quit\(\);\n\}\);/);
});

function fakeEngine({ begin = { ok: true } } = {}) {
  const calls = [];
  const hits = [];
  return {
    calls,
    queueHit(keyword) {
      hits.push(keyword);
    },
    begin(options) {
      calls.push(["begin", options]);
      return begin;
    },
    end() {
      calls.push(["end"]);
    },
    reset() {
      calls.push(["reset"]);
    },
    configure(options) {
      calls.push(["configure", options]);
      return { ok: true };
    },
    feedBase64() {
      return hits.shift() || "";
    },
  };
}

function fakeWorker({ fail = "" } = {}) {
  const calls = [];
  let running = false;
  return {
    calls,
    get running() {
      return running;
    },
    async start(options) {
      calls.push(["start", options]);
      if (fail) throw new Error(fail);
      running = true;
    },
    async stop() {
      calls.push(["stop"]);
      running = false;
    },
  };
}

test("wake service: start holds the worker microphone in standby only", async () => {
  const engine = fakeEngine();
  const worker = fakeWorker();
  const events = [];
  const wakes = [];
  const service = createWakeService({
    engine,
    worker,
    onChange: (s) => events.push(s.state),
    onWake: (k) => wakes.push(k),
  });

  const started = await service.start({ sensitivity: 0.7 });
  assert.equal(started.state, "standby");
  assert.equal(started.micHeld, true);
  assert.equal(worker.running, true);
  assert.deepEqual(engine.calls[0], ["begin", { sensitivity: 0.7 }]);

  assert.equal(service.feed("AAAA"), "");

  const woke = new Promise((resolve) => {
    const prev = service.status();
    assert.equal(prev.state, "standby");
    resolve();
  });
  await woke;

  engine.queueHit("VICTOR");
  assert.equal(service.feed("AAAA"), "VICTOR");
  await new Promise((resolve) => setTimeout(resolve, 5));
  const after = service.status();
  assert.equal(after.state, "paused");
  assert.equal(after.micHeld, false);
  assert.equal(after.keyword, "VICTOR");
  assert.equal(worker.running, false);
  assert.deepEqual(wakes, ["VICTOR"]);
  assert.equal(service.feed("AAAA"), "");

  const resumed = await service.resume({ sensitivity: 0.7 });
  assert.equal(resumed.state, "standby");
  assert.equal(worker.running, true);
  assert.equal(resumed.micHeld, true);

  const off = await service.stop();
  assert.equal(off.state, "disabled");
  assert.equal(off.micHeld, false);
  assert.equal(worker.running, false);
  assert.ok(engine.calls.some(([name]) => name === "end"));
  assert.ok(events.includes("standby"));
  assert.ok(events.includes("paused"));
});

test("wake service: pause releases the microphone and resume arms it again", async () => {
  const engine = fakeEngine();
  const worker = fakeWorker();
  const service = createWakeService({ engine, worker });
  await service.start({});
  const paused = await service.pause();
  assert.equal(paused.state, "paused");
  assert.equal(worker.running, false);
  assert.equal(paused.micHeld, false);
  assert.equal(service.feed("AAAA"), "");
  const resumed = await service.resume({});
  assert.equal(resumed.state, "standby");
  assert.equal(worker.calls.filter(([name]) => name === "start").length, 2);
  await service.stop();
});

test("wake service: a microphone failure reports one clear error and can retry", async () => {
  const engine = fakeEngine();
  const worker = fakeWorker({ fail: "No microphone was found. Plug one in, then try again." });
  const errors = [];
  const service = createWakeService({ engine, worker, onError: (m) => errors.push(m) });
  const res = await service.start({});
  assert.equal(res.state, "error");
  assert.equal(res.micHeld, false);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^Microphone: No microphone was found/);
  assert.ok(engine.calls.some(([name]) => name === "end"));

  const okWorker = fakeWorker();
  const recovered = createWakeService({ engine, worker: okWorker });
  const again = await recovered.start({});
  assert.equal(again.state, "standby");
  await recovered.stop();
});

test("wake service: missing engine stops with a clear error", async () => {
  const engine = fakeEngine({ begin: { ok: false, error: "Local wake word is not ready: the encoder is missing." } });
  const worker = fakeWorker();
  const errors = [];
  const service = createWakeService({ engine, worker, onError: (m) => errors.push(m) });
  const res = await service.start({});
  assert.equal(res.state, "error");
  assert.match(res.error, /not ready/i);
  assert.equal(worker.calls.length, 0);
  assert.equal(errors.length, 1);
});

test("main process owns the persistent wake service and its hidden worker", () => {
  const main = read("electron", "main.cjs");
  assert.match(main, /require\("\.\/audio\/wake-service\.cjs"\)/);
  assert.match(main, /require\("\.\/audio\/wake-worker\.cjs"\)/);
  assert.match(main, /function syncWakeService\(\)/);
  assert.match(main, /syncWakeService\(\);/);
  assert.match(main, /createWakeService\(/);
  assert.match(main, /createWorkerHost\(/);
  assert.match(main, /ipcMain\.handle\("voice:wake-service-status"/);
  assert.match(main, /ipcMain\.handle\("voice:wake-service-start"/);
  assert.match(main, /ipcMain\.handle\("voice:wake-service-resume"/);
  assert.match(main, /ipcMain\.handle\("voice:wake-service-stop"/);
  assert.match(main, /__wake-worker\.html/);
  assert.match(main, /__wake-worker\.js/);
  assert.match(main, /void wakeService\?\.stop\(\)/);

  const host = read("electron", "audio", "wake-worker.cjs");
  assert.match(host, /show: false/);
  assert.match(host, /skipTaskbar: true/);
  assert.match(host, /event\.sender === workerWin\.webContents/);
  assert.match(host, /win\.destroy\(\)/);
  assert.match(host, /backgroundThrottling: false/);

  const worker = read("electron", "audio", "wake-worker.js");
  assert.match(worker, /sampleRate: TARGET_RATE/);
  assert.match(worker, /TARGET_RATE = 16000/);
  assert.match(worker, /CHUNK_SAMPLES = 640/);
  assert.match(worker, /wakeWorkerBridge\.chunk/);
  assert.match(worker, /echoCancellation: true/);
  assert.match(worker, /track\.stop\(\)/);

  const preload = read("electron", "preload.cjs");
  assert.match(preload, /wakeServiceStatus: \(\) => ipcRenderer\.invoke\("voice:wake-service-status"\)/);
  assert.match(preload, /wakeServiceStart:/);
  assert.match(preload, /wakeServiceResume:/);
  assert.match(preload, /wakeServiceStop:/);
});

test("renderer loop uses the main wake service and releases its own microphone", () => {
  const loop = read("src", "lib", "voiceLoop.ts");
  assert.match(loop, /wakeMode = "main"/);
  assert.match(loop, /wakeServiceStatus/);
  assert.match(loop, /wakeServiceResume/);
  assert.match(loop, /wakeServiceStop/);
  assert.match(loop, /voice:wake-service-error/);
  assert.match(loop, /if \(wakeMode === "main"\)/);
  const dock = read("src", "components", "RadhaDock.tsx");
  assert.match(dock, /await bridge\(\)\.wakeServiceStop\?\.\(\)/);
});

test("background settings report the real wake state and warn on a bad pair", () => {
  const settings = read("src", "pages", "Settings.tsx");
  const bridge = read("src", "lib", "bridge.ts");
  const types = read("src", "lib", "types.ts");
  assert.match(settings, /res\.warning \|\| "Background settings saved\."/);
  assert.match(settings, /bg\.wakeWordAfterClose/);
  assert.match(settings, /The wake word stops when you close the window/);
  assert.match(bridge, /warning\?: string/);
  assert.match(types, /wakeWordAfterClose\?: boolean/);
});
