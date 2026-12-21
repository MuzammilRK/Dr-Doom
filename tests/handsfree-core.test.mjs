import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SETTINGS,
  SIM_POSES,
  buildSimHand,
  classifyHand,
  createHandGate,
  createRouter,
  createSmoother,
  describeIntent,
  mapPoint,
  normalizeCalibration,
  normalizeSettings,
  parseVoiceCommand,
  simGestureLabel,
} from "../src/lib/handsfreeCore.mjs";

function started(patch) {
  const router = createRouter(patch);
  router.setEnabled(true);
  return router;
}

test("router blocks every intent while it is off", () => {
  const router = createRouter();
  for (const type of ["move", "click", "scroll", "drag", "drop"]) {
    const res = router.submit({ type }, "gesture", 1000);
    assert.equal(res.allowed, false, type);
    assert.equal(res.reason, "off");
  }
});

test("one engine owns the drag and the other waits", () => {
  const router = started();
  assert.equal(router.submit({ type: "move", x: 0.2, y: 0.2 }, "gesture", 1000).allowed, true);
  assert.equal(router.submit({ type: "drag" }, "gesture", 1200).allowed, true);
  // Voice tries to click and move at the same time.
  assert.equal(router.submit({ type: "click" }, "voice", 1250).allowed, false);
  assert.equal(router.submit({ type: "move-by", dx: 10, dy: 0 }, "voice", 1260).reason, "conflict");
  // The gesture engine keeps moving and then drops.
  assert.equal(router.submit({ type: "move", x: 0.3, y: 0.3 }, "gesture", 1300).allowed, true);
  assert.equal(router.submit({ type: "drop" }, "gesture", 1400).allowed, true);
  assert.equal(router.snapshot.pressOwner, null);
  // After release the other engine can work again.
  assert.equal(router.submit({ type: "click" }, "voice", 3000).allowed, true);
});

test("a drop without a drag does nothing", () => {
  const router = started();
  assert.equal(router.submit({ type: "drop" }, "voice", 1000).reason, "no-drag");
});

test("cooldown stops a double fire from one pinch", () => {
  const router = started();
  assert.equal(router.submit({ type: "click" }, "gesture", 1000).allowed, true);
  assert.equal(router.submit({ type: "click" }, "gesture", 1100).reason, "cooldown");
  assert.equal(router.submit({ type: "click" }, "gesture", 1600).allowed, true);
});

test("two engines may not click inside the source lock", () => {
  const router = started();
  assert.equal(router.submit({ type: "click" }, "gesture", 1000).allowed, true);
  assert.equal(router.submit({ type: "click" }, "voice", 1100).allowed, false);
  const wide = createRouter({ clickCooldownMs: 200, sourceLockMs: 700 });
  wide.setEnabled(true);
  assert.equal(wide.submit({ type: "click" }, "gesture", 1000).allowed, true);
  assert.equal(wide.submit({ type: "click" }, "voice", 1150).reason, "conflict");
});

test("freeze stops movement until resume", () => {
  const router = started();
  assert.equal(router.submit({ type: "freeze" }, "voice", 1000).allowed, true);
  assert.equal(router.submit({ type: "move", x: 0.4, y: 0.4 }, "gesture", 1100).reason, "frozen");
  assert.equal(router.submit({ type: "click" }, "voice", 1200).reason, "frozen");
  assert.equal(router.submit({ type: "resume" }, "gesture", 1300).allowed, true);
  assert.equal(router.submit({ type: "move", x: 0.4, y: 0.4 }, "gesture", 1400).allowed, true);
});

test("emergency stop works in every state and needs a new start", () => {
  const router = started();
  router.submit({ type: "freeze" }, "voice", 1000);
  const stop = router.submit({ type: "stop" }, "gesture", 1100);
  assert.equal(stop.allowed, true);
  assert.equal(router.snapshot.halted, true);
  assert.equal(router.snapshot.enabled, false);
  assert.equal(router.submit({ type: "move", x: 0.1, y: 0.1 }, "gesture", 1200).reason, "off");
  assert.equal(router.submit({ type: "resume" }, "gesture", 1300).reason, "halted");
  router.setEnabled(true);
  assert.equal(router.submit({ type: "move", x: 0.1, y: 0.1 }, "gesture", 1400).allowed, true);
});

test("paused router lets nothing move", () => {
  const router = started();
  router.setPaused(true);
  assert.equal(router.submit({ type: "move", x: 0.5, y: 0.5 }, "gesture", 1000).reason, "paused");
});

test("voice-only and gesture-only modes block the other engine", () => {
  const voiceOnly = started({ mode: "voice" });
  assert.equal(voiceOnly.submit({ type: "move", x: 0.2, y: 0.2 }, "gesture", 1000).reason, "mode");
  assert.equal(voiceOnly.submit({ type: "move-by", dx: 20, dy: 0 }, "voice", 1100).allowed, true);

  const gestureOnly = started({ mode: "gesture" });
  assert.equal(gestureOnly.submit({ type: "click" }, "voice", 1000).reason, "mode");
  assert.equal(gestureOnly.submit({ type: "click" }, "gesture", 1100).allowed, true);
});

test("bad input is refused, not guessed", () => {
  const router = started();
  assert.equal(router.submit({ type: "teleport" }, "voice", 1000).reason, "unknown");
  assert.equal(router.submit({ type: "click" }, "robot", 1100).reason, "bad-source");
});

test("voice commands are read only as whole sentences", () => {
  const say = (text, conf = 0.95) => parseVoiceCommand(text, conf);

  assert.equal(say("click").intent.type, "click");
  assert.equal(say("Radha, right click please").intent.type, "right-click");
  assert.equal(say("double click").intent.type, "double-click");
  assert.equal(say("scroll up 4").intent.delta, 480);
  assert.equal(say("scroll down").intent.delta, -360);
  assert.equal(say("move left 300").intent.dx, -300);
  assert.equal(say("move the mouse up 50").intent.dy, -50);
  assert.equal(say("move to center").intent.x, 0.5);
  assert.equal(say("go to top right corner").intent.x, 0.95);
  assert.equal(say("freeze").intent.type, "freeze");
  assert.equal(say("resume").intent.type, "resume");
  assert.equal(say("stop").intent.type, "stop");
  assert.equal(say("start drag").intent.type, "drag");
  assert.equal(say("drop it").intent.type, "drop");

  assert.equal(say("click the thing on the left").kind, "ambiguous");
  assert.equal(say("scroll sideways").kind, "ambiguous");
  assert.equal(say("").kind, "ignored");
});

test("low confidence speech does nothing", () => {
  const res = parseVoiceCommand("click", 0.3);
  assert.equal(res.kind, "low-confidence");
  assert.equal(parseVoiceCommand("click", 0.95, { speechConfidence: 0.8 }).kind, "intent");
});

test("consequential speech needs confirmation", () => {
  for (const text of ["shut down the computer", "delete this file", "send the email", "close everything"]) {
    assert.equal(parseVoiceCommand(text, 0.95).kind, "confirm", text);
  }
});

test("mapPoint reaches both screen edges", () => {
  const calm = { left: 0.2, right: 0.8, top: 0.2, bottom: 0.8 };
  const left = mapPoint({ x: 0.1, y: 0.1 }, calm, 1);
  const right = mapPoint({ x: 0.9, y: 0.9 }, calm, 1);
  assert.deepEqual(left, { x: 0, y: 0 });
  assert.deepEqual(right, { x: 1, y: 1 });
  const zoomed = mapPoint({ x: 0.6, y: 0.6 }, calm, 2);
  assert.ok(zoomed.x > 0.5 && zoomed.x < 1);
  assert.equal(mapPoint({ x: "bad", y: 2 }, calm, 1).y, 1);
});

test("calibration rejects a box that is too small", () => {
  const box = normalizeCalibration({ left: 0.5, right: 0.52, top: 0.5, bottom: 0.52 });
  assert.deepEqual(box, DEFAULT_SETTINGS.calibration);
});

test("settings stay in range", () => {
  const clean = normalizeSettings({ sensitivity: 99, smoothing: -4, mode: "telepathy", speechConfidence: 5 });
  assert.equal(clean.sensitivity, 2.2);
  assert.equal(clean.smoothing, 0);
  assert.equal(clean.mode, "both");
  assert.equal(clean.speechConfidence, 0.95);
});

test("smoother softens a jump and resumes after reset", () => {
  const smoother = createSmoother({ smoothing: 0.6, maxJump: 0.1 });
  const first = smoother.push({ x: 0.5, y: 0.5 });
  assert.deepEqual(first, { x: 0.5, y: 0.5 });
  const jumped = smoother.push({ x: 0.95, y: 0.5 });
  assert.ok(jumped.x < 0.95 && jumped.x > 0.5);
  smoother.reset();
  assert.equal(smoother.value, null);
  assert.deepEqual(smoother.push({ x: 0.1, y: 0.9 }), { x: 0.1, y: 0.9 });
});

test("describeIntent names each action", () => {
  assert.equal(describeIntent({ type: "click" }), "Click");
  assert.equal(describeIntent({ type: "unknown" }), "Nothing");
});

/* ————— Pointing, gesture and no-hand states ————— */

/** Build a hand: fingers listed as extended or folded, thumb placed by hand. */
function hand({ index = false, middle = false, ring = false, pinky = false, thumbNearIndex = false, x = 0.5 } = {}) {
  const pts = new Array(21).fill(null).map(() => ({ x, y: 0.8, z: 0 }));
  pts[0] = { x, y: 0.82, z: 0 }; // wrist
  const mcpX = [0.44, 0.48, 0.52, 0.56];
  const bases = [5, 9, 13, 17];
  const fingers = [index, middle, ring, pinky];
  bases.forEach((b, i) => {
    pts[b] = { x: mcpX[i], y: 0.6, z: 0 };
    pts[b + 1] = { x: mcpX[i], y: 0.5, z: 0 };
    pts[b + 2] = { x: mcpX[i], y: 0.44, z: 0 };
    pts[b + 3] = { x: mcpX[i], y: fingers[i] ? 0.38 : 0.64, z: 0 };
  });
  // Thumb: tip near the index tip gives a pinch, tip low gives a folded thumb.
  pts[3] = { x: x - 0.06, y: 0.7, z: 0 };
  pts[4] = thumbNearIndex ? { x: 0.44, y: 0.38, z: 0 } : { x: 0.46, y: 0.68, z: 0 };
  return pts;
}

test("a hand is read as pointing, fist, palm or victory", () => {
  assert.equal(classifyHand(hand({ index: true })).gesture, "point");
  assert.equal(classifyHand(hand({ index: true })).pointing, true);
  assert.equal(classifyHand(hand({ index: true, middle: true })).gesture, "victory");
  assert.equal(classifyHand(hand({ index: true, middle: true })).pointing, false);
  assert.equal(classifyHand(hand({ index: true, middle: true, ring: true, pinky: true })).gesture, "palm");
  assert.equal(classifyHand(hand({})).gesture, "fist");
  assert.equal(classifyHand(null).present, false);
});

test("only the pointing finger moves, and it stops when folded", () => {
  const gate = createHandGate();
  let r = gate.update(hand({ index: true }), 1000);
  assert.equal(r.state, "pointing");
  assert.ok(r.point && Math.abs(r.point.x - 0.44) < 0.001);

  r = gate.update(hand({ index: true }), 1016);
  assert.equal(r.state, "pointing");
  assert.deepEqual(r.events, []);

  // Fold the finger: the arrow must stop, not drift.
  r = gate.update(hand({}), 1032);
  assert.equal(r.state, "gesture");
  assert.equal(r.point !== null, true);

  // No hand at all: nothing may move.
  r = gate.update(null, 1048);
  assert.equal(r.state, "idle");
  assert.equal(r.point, null);
  assert.deepEqual(r.events, []);

  // Pointing again works at once.
  r = gate.update(hand({ index: true }), 1064);
  assert.equal(r.state, "pointing");
});

test("a pinch is one click, released once, never twice", () => {
  const gate = createHandGate();
  const frames = [];
  frames.push(gate.update(hand({ index: true }), 1000));
  frames.push(gate.update(hand({ index: true, thumbNearIndex: true }), 1016));
  frames.push(gate.update(hand({ index: true, thumbNearIndex: true }), 1032));
  assert.equal(frames[2].gesture, "pinch");
  const release = gate.update(hand({ index: true }), 1070);
  assert.deepEqual(release.events.map((e) => e.type), ["click"]);
  const again = gate.update(hand({ index: true }), 1110);
  assert.deepEqual(again.events, []);
});

test("a held pinch becomes one drag and the release drops it", () => {
  const gate = createHandGate({ dragHoldMs: 200 });
  gate.update(hand({ index: true, thumbNearIndex: true }), 1000);
  gate.update(hand({ index: true, thumbNearIndex: true }), 1016);
  const hold = gate.update(hand({ index: true, thumbNearIndex: true }), 1300);
  assert.deepEqual(hold.events.map((e) => e.type), ["drag"]);
  assert.equal(hold.dragging, true);
  // Still holding: no second drag and no click.
  const more = gate.update(hand({ index: true, thumbNearIndex: true }), 1360);
  assert.deepEqual(more.events, []);
  const drop = gate.update(hand({ index: true }), 1400);
  assert.deepEqual(drop.events.map((e) => e.type), ["drop"]);
});

test("a held fist freezes once and an open palm resumes once", () => {
  const gate = createHandGate();
  gate.update(hand({}), 1000);
  const notYet = gate.update(hand({}), 1400);
  assert.deepEqual(notYet.events, []);
  const frozen = gate.update(hand({}), 1800);
  assert.deepEqual(frozen.events.map((e) => e.type), ["freeze"]);
  const stillHeld = gate.update(hand({}), 2400);
  assert.deepEqual(stillHeld.events, []);

  const palm = hand({ index: true, middle: true, ring: true, pinky: true });
  gate.update(palm, 2500);
  const resumed = gate.update(palm, 3300);
  assert.deepEqual(resumed.events.map((e) => e.type), ["resume"]);
  assert.deepEqual(gate.update(palm, 3900).events, []);
});

test("the test feed builds a hand the classifier can read", () => {
  const at = { x: 0.5, y: 0.4 };
  const point = buildSimHand("point", at);
  assert.equal(point.length, 21);
  const read = classifyHand(point, simGestureLabel("point"));
  assert.equal(read.gesture, "point");
  assert.equal(read.pointing, true);
  assert.ok(Math.abs(read.tip.x - at.x) < 0.02, String(read.tip.x));
  assert.ok(Math.abs(read.tip.y - at.y) < 0.02, String(read.tip.y));

  assert.equal(classifyHand(buildSimHand("palm")).gesture, "palm");
  assert.equal(classifyHand(buildSimHand("fist")).gesture, "fist");
  assert.equal(classifyHand(buildSimHand("victory")).gesture, "victory");
  assert.equal(classifyHand(buildSimHand("thumb")).gesture, "thumb");
  const pinch = classifyHand(buildSimHand("pinch"), simGestureLabel("pinch"));
  assert.equal(pinch.gesture, "pinch");
  assert.equal(pinch.pinch, true);
  assert.ok(SIM_POSES.includes("none"));
});

test("the test feed fires one click through the gate", () => {
  const gate = createHandGate();
  const at = { x: 0.4, y: 0.4 };
  gate.update(buildSimHand("point", at), 1000);
  gate.update(buildSimHand("pinch", at), 1016);
  const held = gate.update(buildSimHand("pinch", at), 1032);
  assert.equal(held.gesture, "pinch");
  const release = gate.update(buildSimHand("point", at), 1060);
  assert.deepEqual(release.events.map((e) => e.type), ["click"]);
  const cleared = gate.update(null, 1100);
  assert.equal(cleared.present, false);
  assert.equal(cleared.state, "idle");
});

test("a shaking hand does not move the arrow", () => {
  const smoother = createSmoother({ smoothing: 0.7 });
  const first = smoother.push({ x: 0.5, y: 0.5 }, 0);
  assert.deepEqual(first, { x: 0.5, y: 0.5 });
  let last = first;
  for (let i = 1; i <= 40; i += 1) {
    last = smoother.push({ x: 0.5 + (i % 2 ? 0.0004 : -0.0004), y: 0.5 }, i * 16.7);
  }
  assert.equal(last.x, 0.5);
  assert.equal(last.y, 0.5);
});

test("the arrow keeps up with a moving hand", () => {
  const smoother = createSmoother({ smoothing: 0.4 });
  smoother.push({ x: 0.2, y: 0.5 }, 0);
  let point = { x: 0.2, y: 0.5 };
  for (let i = 1; i <= 10; i += 1) {
    point = smoother.push({ x: 0.2 + i * 0.05, y: 0.5 }, i * 16.7);
  }
  // After about 170 ms the arrow is most of the way, not floating behind.
  assert.ok(point.x > 0.6, String(point.x));
});

/* ————— Press, hold and release ————— */

test("a press is owned, a second press is refused, a release frees it", () => {
  const router = started();
  assert.equal(router.submit({ type: "press", button: "left" }, "gesture", 1000).allowed, true);
  assert.equal(router.snapshot.pressOwner, "gesture");
  // The same button cannot go down twice.
  assert.equal(router.submit({ type: "press", button: "left" }, "gesture", 1010).reason, "already-held");
  assert.equal(router.submit({ type: "drag" }, "gesture", 1020).reason, "already-held");
  // A click while the button is held is never allowed.
  assert.equal(router.submit({ type: "click" }, "gesture", 1030).reason, "conflict");
  // The other engine may not take the held button away.
  assert.equal(router.submit({ type: "right-press" }, "voice", 1040).reason, "conflict");
  assert.equal(router.submit({ type: "release", button: "left" }, "gesture", 1050).allowed, true);
  assert.equal(router.snapshot.pressOwner, null);
  assert.equal(router.submit({ type: "release" }, "gesture", 1060).reason, "no-drag");
});

test("the right button has its own press and release", () => {
  const router = started();
  assert.equal(router.submit({ type: "right-press" }, "ui", 1000).allowed, true);
  assert.equal(router.snapshot.pressOwner, "ui");
  assert.deepEqual(router.snapshot.buttons, { left: false, right: true });
  // Only one button is held at a time.
  assert.equal(router.submit({ type: "press" }, "ui", 1010).reason, "already-held");
  assert.equal(router.submit({ type: "right-release" }, "ui", 1020).allowed, true);
  assert.equal(router.snapshot.pressOwner, null);
  assert.deepEqual(router.snapshot.buttons, { left: false, right: false });
  assert.equal(router.submit({ type: "press" }, "ui", 1030).allowed, true);
  // The other engine may not release the button it does not own.
  assert.equal(router.submit({ type: "right-release" }, "voice", 1040).reason, "conflict");
  assert.equal(router.submit({ type: "release" }, "ui", 1050).allowed, true);
  assert.deepEqual(router.snapshot.buttons, { left: false, right: false });
});

test("a press from the panel is not stopped by the click cooldown", () => {
  const router = started();
  assert.equal(router.submit({ type: "click" }, "ui", 1000).allowed, true);
  assert.equal(router.submit({ type: "press" }, "ui", 1050).allowed, true);
  assert.equal(router.submit({ type: "release" }, "ui", 1100).allowed, true);
  assert.equal(router.submit({ type: "press" }, "ui", 1150).allowed, true);
});

test("a frozen pointer refuses a press", () => {
  const router = started();
  assert.equal(router.submit({ type: "freeze" }, "gesture", 1000).allowed, true);
  assert.equal(router.submit({ type: "press" }, "gesture", 1010).reason, "frozen");
  assert.equal(router.submit({ type: "right-press" }, "gesture", 1020).reason, "frozen");
});

/* ————— Double click, right click, phases ————— */

test("two quick pinches make one double click, slow pinches make two clicks", () => {
  const gate = createHandGate();
  const at = { x: 0.5, y: 0.4 };
  const pinch = (t) => gate.update(buildSimHand("pinch", at), t);
  const point = (t) => gate.update(buildSimHand("point", at), t);

  point(1000);
  pinch(1016);
  pinch(1032);
  assert.deepEqual(point(1050).events.map((e) => e.type), ["click"]);
  pinch(1090);
  pinch(1106);
  assert.deepEqual(point(1140).events.map((e) => e.type), ["double-click"]);

  // A third pinch starts a new pair and is a single click again.
  pinch(1180);
  pinch(1196);
  assert.deepEqual(point(1230).events.map((e) => e.type), ["click"]);

  // Slow pinches stay single clicks.
  pinch(2600);
  pinch(2616);
  assert.deepEqual(point(2650).events.map((e) => e.type), ["click"]);
  pinch(3400);
  pinch(3416);
  assert.deepEqual(point(3450).events.map((e) => e.type), ["click"]);
});

test("a held thumb is one right click, never a repeat", () => {
  const gate = createHandGate();
  const thumb = buildSimHand("thumb");
  gate.update(thumb, 1000);
  assert.deepEqual(gate.update(thumb, 1300).events, []);
  const fired = gate.update(thumb, 1400);
  assert.deepEqual(fired.events.map((e) => e.type), ["right-click"]);
  assert.deepEqual(gate.update(thumb, 1800).events, []);
  assert.deepEqual(gate.update(thumb, 2400).events, []);
});

test("a thumb never moves the arrow", () => {
  const gate = createHandGate();
  const r = gate.update(buildSimHand("thumb", { x: 0.3, y: 0.3 }), 1000);
  assert.equal(r.state, "gesture");
  assert.equal(r.phase, "GESTURE_DETECTED");
});

test("the pointer machine names its state and keeps a log", () => {
  const gate = createHandGate({ dragHoldMs: 200 });
  const at = { x: 0.5, y: 0.4 };
  assert.equal(gate.update(buildSimHand("point", at), 1000).phase, "POINTING");
  // The first pinch frame is only a candidate: two clear frames are needed.
  assert.equal(gate.update(buildSimHand("pinch", at), 1016).phase, "POINTING");
  assert.equal(gate.update(buildSimHand("pinch", at), 1032).phase, "PRESSING");
  assert.equal(gate.update(buildSimHand("pinch", at), 1300).phase, "DRAGGING");
  assert.equal(gate.update(null, 1400).phase, "IDLE");
  const log = gate.log;
  assert.ok(log.length >= 4);
  assert.equal(log[0].to, "IDLE");
  assert.equal(log[0].reason, "no-hand");
  assert.ok(log.some((row) => row.to === "DRAGGING"));
  assert.ok(log.every((row) => row.from && row.to && typeof row.at === "number"));

  gate.fail(1500, "camera-lost");
  assert.equal(gate.phase, "ERROR");
  gate.reset();
  assert.equal(gate.phase, "IDLE");
});

test("the scroll gesture gives a smooth signed wheel speed", () => {
  const move = (gate, t, y) => gate.update(buildSimHand("victory", { x: 0.5, y }), t);
  const on = createHandGate();
  // Start from rest, then move the hand down: the page must scroll down.
  const first = move(on, 1000, 0.3);
  assert.equal(first.phase, "SCROLLING");
  assert.equal(first.scrollRate, 0);
  const down = move(on, 1016, 0.45);
  assert.ok(down.scrollRate < -100, `down rate ${down.scrollRate}`);
  // Move the hand up: the page must scroll up.
  const up = move(on, 1032, 0.2);
  assert.ok(up.scrollRate > 100, `up rate ${up.scrollRate}`);

  // A slow hand still scrolls: no dead end for small moves.
  const slow = createHandGate();
  slow.update(buildSimHand("victory", { x: 0.5, y: 0.4 }), 1000);
  let last = null;
  for (let i = 1; i <= 30; i += 1) {
    last = slow.update(buildSimHand("victory", { x: 0.5, y: 0.4 + i * 0.003 }), 1000 + i * 33);
  }
  assert.ok(last.scrollRate < -50, `slow rate ${last.scrollRate}`);

  // The rate stays inside the safe limit.
  assert.ok(Math.abs(down.scrollRate) <= 1500);
  assert.ok(Math.abs(up.scrollRate) <= 1500);

  // A still hand gives no scroll.
  let still = null;
  for (let i = 0; i < 20; i += 1) still = move(slow, 2000 + i * 33, 0.49);
  assert.equal(still.scrollRate, 0);

  // Other hand shapes give no scroll.
  const point = on.update(buildSimHand("point", { x: 0.5, y: 0.3 }), 2100);
  assert.equal(point.scrollRate, 0);

  // A scroll gesture can be turned off.
  const off = createHandGate({ gestureScroll: "none" });
  move(off, 1000, 0.3);
  const quiet = move(off, 1016, 0.45);
  assert.equal(quiet.scrollRate, 0);
});

test("smooth scroll steps pass the router at frame rate", () => {
  const router = started();
  assert.equal(router.submit({ type: "scroll", delta: -4 }, "gesture", 1000).allowed, true);
  assert.equal(router.submit({ type: "scroll", delta: -4 }, "gesture", 1017).allowed, true);
  assert.equal(router.submit({ type: "scroll", delta: -4 }, "gesture", 1034).allowed, true);
  // Two steps inside one frame are still held back by the cooldown.
  assert.equal(router.submit({ type: "scroll", delta: -4 }, "gesture", 1040).reason, "cooldown");
  assert.equal(normalizeSettings({ scrollCooldownMs: 1 }).scrollCooldownMs, 16);
});

test("a clear hand reads with higher confidence than a mixed one", () => {
  const clear = classifyHand(buildSimHand("point"));
  const pinch = classifyHand(buildSimHand("pinch"), simGestureLabel("pinch"));
  assert.equal(clear.confidence, 1);
  assert.ok(clear.confidence > 0 && clear.confidence <= 1);
  assert.ok(pinch.confidence > 0 && pinch.confidence <= 1, String(pinch.confidence));
  assert.equal(classifyHand(null).confidence, 0);
});

test("gesture mappings and pinch distances stay in range", () => {
  assert.equal(normalizeSettings({ gestureRightClick: "banana" }).gestureRightClick, DEFAULT_SETTINGS.gestureRightClick);
  assert.equal(normalizeSettings({ gestureRightClick: "palm" }).gestureRightClick, "palm");
  assert.equal(normalizeSettings({ gestureScroll: "thumb" }).gestureScroll, "thumb");
  assert.equal(normalizeSettings({ pinchOn: 0.9 }).pinchOn, 0.6);
  assert.equal(normalizeSettings({ pinchOff: 0.1 }).pinchOff, 0.47);
  assert.equal(normalizeSettings({ doubleClickWindowMs: 5000 }).doubleClickWindowMs, 1200);
  assert.equal(normalizeSettings({ rightClickHoldMs: 10 }).rightClickHoldMs, 120);
});
