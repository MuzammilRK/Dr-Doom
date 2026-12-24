import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const pairing = require("../electron/devices/pairing.cjs");
const { createConnectionManager } = require("../electron/devices/connection-manager.cjs");
const { matchControls, isRiskyLabel } = require("../electron/vision/element-matcher.cjs");
const { createSelectionManager } = require("../electron/vision/selection-manager.cjs");
const contacts = require("../electron/contacts/email-contacts.cjs");
const composer = require("../electron/email/composer.cjs");
const style = require("../electron/email/style-checker.cjs");
const providers = require("../electron/email/provider-manager.cjs");
const { classify } = require("../electron/recovery/failure-classifier.cjs");
const { createDiagnostics, redact } = require("../electron/recovery/diagnostics.cjs");
const { createRecoveryMemory } = require("../electron/recovery/recovery-memory.cjs");
const { createRecoveryExecutor } = require("../electron/recovery/recovery-executor.cjs");
const { createHealthMonitor } = require("../electron/recovery/health-monitor.cjs");

function fakeStore(prefs = {}) {
  return {
    data: {},
    profile: () => ({ prefs: { memory: true, ...prefs } }),
    addUsage() {},
    save() {},
  };
}

/* ---------------- Phase 2: pairing and reconnection ---------------- */

test("a pairing link holds a short-lived invitation, never a permanent secret", () => {
  const exp = Date.now() + 120000;
  const built = pairing.buildPayload({ host: "192.168.1.5", port: 47822, code: "ABCD2345", expiresAt: exp, challenge: "c1", pcDeviceId: "pc-1", pcName: "DESK" });
  assert.equal(built.ok, true);
  assert.match(built.text, /^drdoom:\/\/pair\?v=2&/);
  assert.doesNotMatch(built.text, /private|token|password|secret=/i);
  const parsed = pairing.parsePayload(built.text);
  assert.equal(parsed.ok, true, parsed.error);
  assert.equal(parsed.host, "192.168.1.5");
  assert.equal(parsed.port, 47822);
  assert.equal(parsed.code, "ABCD2345");
  assert.equal(parsed.pcDeviceId, "pc-1");

  const expired = pairing.buildPayload({ host: "10.0.0.2", port: 47822, code: "ABCD2345", expiresAt: Date.now() + 60000 });
  assert.equal(pairing.parsePayload(expired.text, Date.now() + 61000).ok, false);
  assert.equal(pairing.parsePayload("https://example.com").ok, false);
  assert.equal(pairing.parsePayload("drdoom://pair?v=1&host=10.0.0.2&port=1&code=ABCD2345&exp=" + (Date.now() + 60000)).ok, false);
});

test("reconnect waits grow, stop at the cap, and use jitter", () => {
  const cm = createConnectionManager({ random: () => 0.5, baseMs: 1000, maxMs: 8000, jitter: 0.25 });
  const seen = [];
  for (let i = 0; i < 6; i++) {
    cm.beginConnecting("ph");
    seen.push(cm.nextDelay("ph"));
  }
  assert.ok(seen[0] < seen[2], "the wait grows");
  assert.ok(Math.max(...seen) <= 8000, "the wait never passes the cap");
  assert.equal(cm.beginConnecting("ph").state.state, "connecting");
});

test("only routine tasks wait in the offline queue, and never twice", () => {
  const cm = createConnectionManager();
  cm.markOffline("ph", "no route");
  assert.equal(cm.enqueue("ph", { taskId: "t1", capability: "app.open", risk: "routine", idempotencyKey: "k1" }).ok, true);
  assert.equal(cm.enqueue("ph", { taskId: "t1", capability: "app.open", risk: "routine", idempotencyKey: "k1" }).ok, false);
  assert.equal(cm.enqueue("ph", { taskId: "t2", capability: "call.dial", risk: "sensitive" }).ok, false);
  assert.equal(cm.enqueue("ph", { taskId: "t3", capability: "app.open", risk: "routine", expiresAt: new Date(Date.now() - 1000).toISOString() }).ok, false);
  assert.equal(cm.status("ph").queued, 1);
  assert.equal(cm.drain("ph").ok, false, "an offline device runs nothing");
  cm.markOnline("ph", "relay");
  const drained = cm.drain("ph");
  assert.equal(drained.ok, true);
  assert.equal(drained.tasks.length, 1);
});

test("a task in flight becomes uncertain, not repeated, when the device drops", () => {
  const cm = createConnectionManager();
  cm.markOnline("ph");
  cm.enqueue("ph", { taskId: "t9", capability: "app.open", risk: "routine" });
  cm.drain("ph");
  cm.startTask("ph", "t9");
  const after = cm.markOffline("ph", "wifi lost");
  assert.equal(after.state, "offline");
  assert.equal(after.inFlight, null);
  assert.equal(cm.drain("ph").ok, false);
  cm.markRevoked("ph");
  assert.equal(cm.status("ph").state, "revoked");
  assert.equal(cm.enqueue("ph", { taskId: "t10", risk: "routine" }).ok, false);
});

/* ---------------- Phase 4: screen reading and numbered choice ---------------- */

const SCREEN = [
  { id: "b1", name: "Select", role: "button", context: "Personal Information", bounds: { x: 900, y: 100, width: 80, height: 30 }, source: "accessibility" },
  { id: "b2", name: "Select", role: "button", context: "Account Settings", bounds: { x: 500, y: 400, width: 80, height: 30 }, source: "accessibility" },
  { id: "b3", name: "Select", role: "button", context: "Confirmation dialog", bounds: { x: 400, y: 800, width: 80, height: 30 }, source: "dom" },
  { id: "b4", name: "Cancel", role: "button", context: "Confirmation dialog", bounds: { x: 300, y: 800, width: 80, height: 30 } },
  { id: "b5", name: "Hidden Select", role: "button", context: "Closed menu", visible: false },
];

test("the matcher finds every Select control and ignores hidden ones", () => {
  const hits = matchControls(SCREEN, "click Select");
  assert.equal(hits.length, 3);
  assert.ok(hits.every((h) => h.name === "Select"));
  assert.equal(hits.some((h) => h.id === "b5"), false);
  assert.equal(matchControls(SCREEN, "Select", { includeHidden: true }).length, 4);
  assert.equal(isRiskyLabel("Delete account"), true);
  assert.equal(isRiskyLabel("Select"), false);
});

test("three matches produce numbered choices with context, not a guess", () => {
  const sm = createSelectionManager();
  const snap = sm.open({ query: "click Select", controls: SCREEN });
  assert.equal(snap.ok, true);
  assert.equal(snap.total, 3);
  assert.equal(snap.needsChoice, true);
  assert.deepEqual(snap.candidates.map((c) => c.number), [1, 2, 3]);
  const question = sm.question();
  assert.match(question, /I found three Select controls/);
  assert.match(question, /2\. Select — Account Settings/);
});

test("a spoken number picks the exact candidate from the same set", () => {
  const sm = createSelectionManager();
  sm.open({ query: "Select", controls: SCREEN });
  const two = sm.resolve("two");
  assert.equal(two.ok, true);
  assert.equal(two.candidate.context, "Account Settings");
  const three = sm.resolve("select 3");
  assert.equal(three.candidate.context, "Confirmation dialog");
  const byContext = sm.resolve("the one under Account Settings");
  assert.equal(byContext.candidate.number, 2);
  assert.equal(sm.resolve("nine").ok, false);
});

test("an expired or stale screen is never used for a click", () => {
  let t = 1000;
  const sm = createSelectionManager({ now: () => t, ttlMs: 5000 });
  const snap = sm.open({ query: "Select", controls: SCREEN });
  t = 9000;
  assert.equal(sm.resolve("one").ok, false);
  const again = sm.open({ query: "Select", controls: SCREEN });
  const stale = sm.resolve("one", snap.snapshotId);
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, "stale");
  assert.ok(again.snapshotId);
});

test("the chosen control is checked again before the click", () => {
  const sm = createSelectionManager();
  const snap = sm.open({ query: "Select", controls: SCREEN });
  const chosen = sm.resolve("two").candidate;
  const same = sm.revalidate(chosen, SCREEN);
  assert.equal(same.ok, true);
  const gone = sm.revalidate(chosen, SCREEN.filter((c) => c.id !== "b2"));
  assert.equal(gone.ok, false);
  assert.match(gone.error, /gone from this screen/);
  const doubled = sm.revalidate(chosen, [...SCREEN, { id: "b2b", name: "Select", context: "Account Settings" }]);
  assert.equal(doubled.ok, false);
  assert.ok(snap.total === 3);
});

/* ---------------- Phase 5: contacts and email ---------------- */

test("a contact keeps several emails, an organisation and a relationship", () => {
  const store = fakeStore();
  const added = contacts.add(store, "u1", { name: "Iman", email: "iman@example.com", org: "ABC College", relationship: "Professor" });
  assert.equal(added.ok, true, added.error);
  const second = contacts.updateEmail(store, "u1", { id: added.contact.id, email: "iman.work@example.com" });
  assert.equal(second.ok, true);
  assert.equal(second.contact.emails.length, 2);
  assert.equal(contacts.toneFor(second.contact), "academic");
  const found = contacts.find(store, "u1", "ABC College");
  assert.equal(found.contacts.length, 1);
});

test("an existing address is not replaced without confirmation", () => {
  const store = fakeStore();
  const added = contacts.add(store, "u1", { name: "Ravi", email: "ravi@old.com" });
  const refused = contacts.updateEmail(store, "u1", { id: added.contact.id, email: "ravi@new.com", replace: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "needs-confirm");
  const done = contacts.updateEmail(store, "u1", { id: added.contact.id, email: "ravi@new.com", replace: true, confirm: true });
  assert.equal(done.ok, true);
  assert.equal(done.contact.emails[0].address, "ravi@new.com");
});

test("duplicate names are reported with the matching contacts", () => {
  const store = fakeStore();
  contacts.add(store, "u1", { name: "Sara", email: "sara1@example.com" });
  const dup = contacts.add(store, "u1", { name: "Sara", email: "sara2@example.com" });
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, "duplicate-name");
  assert.equal(dup.options.length, 1);
  const forced = contacts.add(store, "u1", { name: "Sara", email: "sara2@example.com", confirmDuplicate: true });
  assert.equal(forced.ok, true);
  const resolved = contacts.resolveRecipient(store, "u1", "Sara");
  assert.equal(resolved.ok, false);
  assert.equal(resolved.reason, "ambiguous");
  assert.equal(resolved.options.length, 2);
});

test("an email to a professor uses academic style and needs approval", async () => {
  const store = fakeStore({ callMe: "Muzammil" });
  contacts.add(store, "u1", { name: "Sharma", email: "sharma@college.edu", relationship: "Professor", org: "ABC College" });
  const draft = await composer.compose(store, "u1", {
    to: "Professor Sharma",
    intent: "I will be absent tomorrow because I have a doctor appointment",
  });
  assert.equal(draft.ok, true, draft.error);
  assert.equal(draft.tone, "academic");
  assert.equal(draft.to.address, "sharma@college.edu");
  assert.equal(draft.state, "draft");
  assert.equal(draft.sent, false);
  assert.equal(draft.approval, "required");
  assert.match(draft.body, /^Dear/);
  assert.match(draft.body, /absent tomorrow/);
  const check = style.check({ subject: draft.subject, body: draft.body, tone: "academic", intent: "absent tomorrow doctor appointment" });
  assert.equal(typeof check.passed, "boolean");
});

test("an unknown recipient stops the draft instead of inventing an address", async () => {
  const draft = await composer.compose(fakeStore(), "u1", { to: "Nobody", intent: "say hello" });
  assert.equal(draft.ok, false);
  assert.match(draft.error, /no email address/i);
});

test("email states stay apart: draft, submitted, delivered", async () => {
  const store = fakeStore();
  const draft = { ok: true, to: { address: "x@example.com", name: "X" }, subject: "Hi", body: "Hello" };
  const notConnected = await providers.send(store, "u1", draft, { approved: true });
  assert.equal(notConnected.ok, false);
  assert.equal(notConnected.state, "not-connected");

  const withAccount = fakeStore({ emailAccounts: [{ id: "a1", provider: "gmail", address: "me@example.com", accessToken: "tok" }] });
  const needApproval = await providers.send(withAccount, "u1", draft, { approved: false });
  assert.equal(needApproval.ok, false);
  assert.equal(needApproval.state, "draft-created");

  let called = null;
  const fakeFetch = async (url, init) => {
    called = { url, init };
    return { ok: true, json: async () => ({ id: "msg-1" }), headers: { get: () => "" } };
  };
  const sent = await providers.send(withAccount, "u1", draft, { approved: true, fetchImpl: fakeFetch });
  assert.equal(sent.ok, true, sent.error);
  assert.equal(sent.state, "submitted");
  assert.equal(sent.delivered, false);
  assert.match(called.url, /gmail\.googleapis\.com/);
  assert.match(String(called.init.headers.Authorization), /^Bearer /);
});

/* ---------------- Phase 7: self-recovery ---------------- */

test("errors are classified into one component and one recipe", () => {
  assert.equal(classify("Wake-word engine failed to start: Failed to create keyword spotter").category, "wake-model");
  assert.equal(classify("Microphone: NotAllowedError").category, "microphone");
  assert.equal(classify("Ollama is not running on this PC").component, "llm");
  assert.equal(classify("The device is offline").category, "device-offline");
  assert.equal(classify("something strange").category, "unknown");
});

test("the diagnostics log hides secrets and audio", () => {
  const hidden = redact({ apiKey: "sk-abcdefghijklmnop", note: "bearer abc.def.ghi", audio: "AAAA", message: "model not running" });
  assert.equal(hidden.apiKey, "[hidden]");
  assert.equal(hidden.audio, "[hidden]");
  assert.equal(hidden.note, "[hidden]");
  assert.equal(hidden.message, "model not running");
  const dg = createDiagnostics();
  dg.record({ component: "wake", category: "wake-model", message: "sk-1234567890abcdef leaked" });
  assert.doesNotMatch(dg.exportText(), /sk-1234567890abcdef/);
});

test("recovery runs a bounded repair and remembers the verified recipe", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "victor-recovery-"));
  const memory = createRecoveryMemory({ file: path.join(dir, "recipes.json") });
  const diagnostics = createDiagnostics();
  const ran = [];
  const executor = createRecoveryExecutor({
    diagnostics,
    memory,
    budget: 2,
    handlers: {
      "check-model-files": () => {
        ran.push("check-model-files");
        return { ok: true, detail: "model files found" };
      },
      "restart-wake": () => {
        ran.push("restart-wake");
        return { ok: true };
      },
      "verify-wake": () => {
        ran.push("verify-wake");
        return { ok: true };
      },
    },
  });
  const first = await executor.recover("Wake-word engine failed to start: Failed to create keyword spotter", { verify: () => true });
  assert.equal(first.recovered, true);
  assert.deepEqual(ran, ["check-model-files", "restart-wake", "verify-wake"]);

  const saved = createRecoveryMemory({ file: path.join(dir, "recipes.json") }).list();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].verified, true);

  // The same failure again uses the verified recipe first.
  const again = await executor.recover("Wake-word engine failed to start: Failed to create keyword spotter", { verify: () => true });
  assert.equal(again.recovered, true);
  // Cooldown or budget stops endless retries.
  const third = await executor.recover("Wake-word engine failed to start: Failed to create keyword spotter", { verify: () => true });
  assert.equal(third.ok, false);
  assert.ok(third.error);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("health checks show degraded services instead of guessing", async () => {
  const hm = createHealthMonitor({ ttlMs: 0 });
  hm.register("wake", { title: "Wake word", critical: true, probe: () => ({ ok: false, detail: "model missing" }) });
  hm.register("llm", { title: "Model", probe: () => ({ ok: true }) });
  const snap = await hm.snapshot();
  assert.equal(snap.ok, false);
  assert.equal(snap.state, "reduced");
  assert.equal(snap.healthy, 1);
  assert.equal(snap.degraded[0].id, "wake");
  const missing = await hm.check("email");
  assert.equal(missing.state, "not-registered");
});
