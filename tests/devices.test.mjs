import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const contracts = require("../shared/contracts/index.cjs");
const protocol = require("../electron/devices/protocol.cjs");
const route = require("../electron/devices/route.cjs");
const { createGateway } = require("../electron/devices/gateway.cjs");
const { createLocalExecutor } = require("../electron/devices/local-exec.cjs");

const root = path.resolve(import.meta.dirname, "..");
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(root, ...parts), "utf8"));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(fn, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for condition.");
}

function fakeStore() {
  return {
    data: { devices: [], deviceTasks: [], deviceApprovals: [], audit: [] },
    saved: 0,
    addAudit(entry) {
      this.data.audit.unshift({ ts: new Date().toISOString(), ...entry });
    },
    save() {
      this.saved += 1;
    },
  };
}

/** A small client that speaks the same protocol as the Android app. */
class PhoneClient {
  constructor(url) {
    this.url = url;
    this.ws = new WebSocket(url);
    this.identity = protocol.createIdentity("android-test");
    this.ephemeral = protocol.createEphemeral();
    this.nonce = "client-nonce-1";
    this.sessionKey = null;
    this.pinnedServerKey = null;
    this.queue = [];
    this.waiters = [];
    this.events = [];
    this.ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      this.events.push(msg);
      const waiter = this.waiters.find((w) => w.match(msg));
      if (waiter) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(msg);
      } else {
        this.queue.push(msg);
      }
    });
  }

  opened() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (err) => reject(new Error(err.message || "socket error")));
    });
  }

  waitFor(match, timeoutMs = 5000) {
    const found = this.queue.find(match);
    if (found) {
      this.queue.splice(this.queue.indexOf(found), 1);
      return Promise.resolve(found);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        match,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      };
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error("Timed out waiting for a message."));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  deviceDescriptor(extra = {}) {
    return {
      id: this.identity.deviceId,
      name: "Test Phone",
      platform: "android",
      osVersion: "Android test",
      appVersion: "1.1.0",
      capabilities: ["device.status", "app.open", "app.list", "call.dial", "file.search"],
      permissions: { RECORD_AUDIO: false },
      ...extra,
    };
  }

  async pair(code) {
    await this.opened();
    const psk = protocol.pskKey(code);
    const transcript = protocol.pairRequestTranscript({
      deviceId: this.identity.deviceId,
      deviceKey: this.identity.publicKey,
      ephemeralKey: this.ephemeral.publicKey,
      nonce: this.nonce,
    });
    this.ws.send(
      JSON.stringify({
        type: "pair",
        protocol: contracts.PROTOCOL_VERSION,
        code,
        device: this.deviceDescriptor(),
        deviceKey: this.identity.publicKey,
        ephemeralKey: this.ephemeral.publicKey,
        nonce: this.nonce,
        proof: protocol.hmacB64(psk, transcript),
      }),
    );
    const reply = await this.waitFor((m) => m.type === "pair.accept" || m.type === "pair.error");
    if (reply.type === "pair.error") return reply;
    const shared = protocol.sharedSecret(this.ephemeral.privateKey, reply.serverEphemeral);
    this.sessionKey = protocol.sessionKey(shared, this.nonce, reply.serverNonce);
    this.pinnedServerKey = reply.serverKey;
    const expected = protocol.hmacB64(
      psk,
      protocol.pairAcceptTranscript({
        deviceId: this.identity.deviceId,
        serverKey: reply.serverKey,
        serverEphemeral: reply.serverEphemeral,
        serverNonce: reply.serverNonce,
        sessionHash: protocol.sha256hex(this.sessionKey),
      }),
    );
    assert.equal(reply.proof, expected, "phone must verify the PC pairing proof");
    return reply;
  }

  async reconnect() {
    this.ephemeral = protocol.createEphemeral();
    this.nonce = "client-nonce-2";
    await this.opened();
    const transcript = protocol.authTranscript({
      deviceId: this.identity.deviceId,
      ephemeralKey: this.ephemeral.publicKey,
      nonce: this.nonce,
    });
    this.ws.send(
      JSON.stringify({
        type: "auth",
        protocol: contracts.PROTOCOL_VERSION,
        deviceId: this.identity.deviceId,
        ephemeralKey: this.ephemeral.publicKey,
        nonce: this.nonce,
        signature: protocol.sign(this.identity.privateKey, transcript),
      }),
    );
    const reply = await this.waitFor((m) => m.type === "auth.ok" || m.type === "auth.error");
    if (reply.type === "auth.error") return reply;
    const shared = protocol.sharedSecret(this.ephemeral.privateKey, reply.serverEphemeral);
    this.sessionKey = protocol.sessionKey(shared, this.nonce, reply.serverNonce);
    const okText = protocol.authOkTranscript({
      deviceId: this.identity.deviceId,
      serverEphemeral: reply.serverEphemeral,
      serverNonce: reply.serverNonce,
    });
    assert.equal(reply.proof, protocol.hmacB64(this.sessionKey, okText), "session proof must match");
    assert.equal(protocol.verify(this.pinnedServerKey, okText, reply.signature), true, "PC identity signature must verify");
    return reply;
  }

  sendSealed(message) {
    const envelope = protocol.seal(this.sessionKey, message, this.identity.deviceId);
    this.ws.send(JSON.stringify({ t: "msg", ...envelope }));
  }

  openSealed(msg) {
    assert.equal(msg.t, "msg");
    return protocol.open(this.sessionKey, msg, this.identity.deviceId);
  }

  async nextSealed(match = () => true) {
    const msg = await this.waitFor((m) => m.t === "msg");
    const inner = this.openSealed(msg);
    if (!match(inner)) return this.nextSealed(match);
    return inner;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

test("contracts: capabilities are well formed and match the Android asset copy", () => {
  const shared = readJson("shared", "contracts", "capabilities.json");
  const android = readJson("android", "app", "src", "main", "assets", "contracts", "capabilities.json");
  assert.deepEqual(android, shared, "copy capabilities.json to the Android assets after a change");
  assert.equal(contracts.PROTOCOL_VERSION, 2);
  for (const cap of contracts.CAPABILITIES) {
    assert.ok(cap.id && cap.title);
    assert.ok(contracts.RISK[cap.risk.toUpperCase()], `bad risk for ${cap.id}`);
    assert.ok(Array.isArray(cap.platforms) && cap.platforms.length);
    assert.ok(cap.platforms.every((p) => p === "windows" || p === "android"));
  }
  // Release 2 capabilities.
  assert.equal(contracts.supports("file.search", "windows"), true);
  assert.equal(contracts.supports("file.search", "android"), true);
  assert.equal(contracts.supports("chat.ask", "windows"), true);
  assert.equal(contracts.supports("chat.ask", "android"), false);
  assert.equal(contracts.supports("notification.post", "android"), true);
  assert.equal(contracts.supports("notification.post", "windows"), false);
  // Phone-to-PC remote controls are Windows-only; sensitive controls require PC approval.
  assert.equal(contracts.supports("pc.url.open", "windows"), true);
  assert.equal(contracts.supports("pc.url.open", "android"), false);
  assert.equal(contracts.supports("pc.media.control", "windows"), true);
  assert.equal(contracts.supports("pc.keyboard.shortcut", "windows"), true);
  assert.equal(contracts.get("pc.keyboard.shortcut").risk, contracts.RISK.SENSITIVE);
  assert.ok(fs.existsSync(path.join(root, "shared", "schemas", "task.schema.json")));
  assert.ok(fs.existsSync(path.join(root, "shared", "schemas", "device.schema.json")));
  assert.ok(fs.existsSync(path.join(root, "shared", "schemas", "approval.schema.json")));
});

test("contracts: task validation enforces capability, risk, approval and expiry", () => {
  const base = contracts.makeTask({
    taskId: "t1",
    sourceDeviceId: "pc-1",
    targetDeviceId: "android-1",
    capability: "app.open",
    parameters: { app: "WhatsApp" },
  });
  assert.deepEqual(contracts.validateTask(base, "android"), { ok: true });

  // Unknown capability.
  assert.equal(contracts.validateTask({ ...base, capability: "system.shell" }, "android").ok, false);
  // Wrong platform: app.list is an Android-only capability.
  const listTask = contracts.makeTask({
    taskId: "t0",
    sourceDeviceId: "pc-1",
    targetDeviceId: "android-1",
    capability: "app.list",
    parameters: {},
  });
  assert.equal(contracts.validateTask(listTask, "android").ok, true);
  assert.equal(contracts.validateTask(listTask, "windows").ok, false);
  // Wrong risk level.
  assert.equal(contracts.validateTask({ ...base, riskLevel: "sensitive" }, "android").ok, false);
  // Expired.
  assert.equal(contracts.validateTask({ ...base, expiresAt: new Date(Date.now() - 1000).toISOString() }, "android").ok, false);
  // Unknown parameter.
  assert.equal(contracts.validateTask({ ...base, parameters: { app: "WhatsApp", path: "C:/" } }, "android").ok, false);
  // Missing parameter.
  assert.equal(contracts.validateTask({ ...base, parameters: {} }, "android").ok, false);

  // Sensitive and high risk need approval, unless the caller allows a pending approval.
  const contact = contracts.makeTask({
    taskId: "t2",
    sourceDeviceId: "pc-1",
    targetDeviceId: "android-1",
    capability: "contact.find",
    parameters: { name: "Rahul" },
  });
  assert.equal(contracts.validateTask(contact, "android").ok, false);
  assert.equal(contracts.validateTask(contact, "android", { allowPendingApproval: true }).ok, true);
  assert.equal(contracts.validateTask({ ...contact, approvalId: "ap-1" }, "android").ok, true);
});

test("route: only a clear phone mention routes to Android", () => {
  assert.deepEqual(route.inferRoute("Victor, open WhatsApp on my phone."), {
    capability: "app.open",
    parameters: { app: "WhatsApp" },
  });
  assert.deepEqual(route.inferRoute("launch chrome on my android"), {
    capability: "app.open",
    parameters: { app: "chrome" },
  });
  assert.deepEqual(route.inferRoute("call Rahul using my phone"), {
    capability: "call.dial",
    parameters: { contact: "Rahul" },
  });
  assert.deepEqual(route.inferRoute("find the report on my phone"), {
    capability: "file.search",
    parameters: { query: "report" },
  });
  assert.equal(route.inferRoute("open WhatsApp"), null);
  assert.equal(route.inferRoute("open chrome on my PC"), null);
  assert.equal(route.inferRoute("What is the time?"), null);
  assert.match(route.resultReply({ capability: "app.open", parameters: { app: "WhatsApp" }, result: { ok: true }, deviceName: "Phone" }), /Opened WhatsApp on Phone/);
  assert.match(
    route.resultReply({ capability: "file.search", parameters: { query: "report" }, result: { ok: true, detail: "1 file matches report on the phone." }, deviceName: "Phone" }),
    /1 file matches report/,
  );
});

test("gateway: pairing, encrypted task round trip, approvals, sync, reconnect, revoke", async (t) => {
  const store = fakeStore();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "drdoom-gw-"));
  const events = [];
  const executed = [];
  const port = await freePort();
  const gateway = createGateway({
    store,
    userDir: tmp,
    port,
    emit: (event) => events.push(event),
    executeLocal: async (task) => {
      executed.push(task);
      if (task.capability === "file.search") {
        return { ok: true, status: "done", detail: `File search on the PC for ${task.parameters.query} finished.`, data: { files: [{ name: "budget.xlsx" }] } };
      }
      if (task.capability === "device.status") {
        return { ok: true, status: "done", detail: "Windows PC is online.", data: { platform: "win32" } };
      }
      return { ok: true, status: "done", detail: `PC opened ${task.parameters.app}.`, data: { app: task.parameters.app } };
    },
    syncData: async () => ({
      prefs: { callMe: "Boss", responseStyle: "short", language: "en" },
      memory: [{ id: "f1", text: "Prefers evening meetings", kind: "fact" }],
    }),
  });
  t.after(() => {
    gateway.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const started = await gateway.start();
  assert.equal(started.ok, true);

  // Invite is short-lived and one-use.
  const invite = gateway.createInvite();
  assert.equal(invite.ok, true);
  assert.equal(invite.code.length, 8);
  assert.ok(Date.parse(invite.expiresAt) > Date.now());
  assert.ok(!invite.pairingText.includes("secret"));

  const url = `ws://127.0.0.1:${port}/gateway`;

  // Wrong code is refused.
  const bad = new PhoneClient(url);
  const rejected = await bad.pair("WRONGCODE");
  assert.equal(rejected.type, "pair.error");
  bad.close();

  // Real pairing.
  const phone = new PhoneClient(url);
  const accept = await phone.pair(invite.code);
  assert.equal(accept.type, "pair.accept");
  assert.equal(accept.protocol, 2);
  assert.equal(store.data.devices.length, 1);
  assert.equal(store.data.devices[0].id, phone.identity.deviceId);

  let snap = gateway.snapshot();
  assert.equal(snap.onlineCount, 1);
  assert.equal(snap.devices[0].online, true);
  assert.deepEqual(snap.devices[0].capabilities, ["device.status", "app.open", "app.list", "call.dial", "file.search"]);
  assert.equal(store.data.audit.some((a) => a.action === "device.paired"), true);

  // Safe preferences and approved memory facts arrive after pairing.
  const syncPush = await phone.nextSealed((m) => m.type === "sync.push");
  assert.equal(syncPush.data.prefs.callMe, "Boss");
  assert.equal(syncPush.data.prefs.responseStyle, "short");
  assert.equal(syncPush.data.memory.length, 1);
  assert.equal(syncPush.data.memory[0].text, "Prefers evening meetings");
  assert.ok(!JSON.stringify(syncPush.data).includes("privateKey"));

  // The phone can ask for a fresh sync over the encrypted channel.
  phone.sendSealed({ type: "sync.request" });
  const secondSync = await phone.nextSealed((m) => m.type === "sync.push");
  assert.equal(secondSync.data.prefs.callMe, "Boss");

  // The same invitation cannot pair a second phone.
  const second = new PhoneClient(url);
  assert.equal((await second.pair(invite.code)).type, "pair.error");
  second.close();

  // Phone reports a permission change over the encrypted channel.
  phone.sendSealed({ type: "device.update", patch: { battery: 64, permissions: { RECORD_AUDIO: true } } });
  await waitFor(() => gateway.snapshot().devices[0].battery === 64);
  assert.equal(gateway.snapshot().devices[0].permissions.RECORD_AUDIO, true);

  // Windows -> phone task: the phone executes and reports the real result.
  const dispatched = gateway.dispatchTask(phone.identity.deviceId, {
    capability: "app.open",
    parameters: { app: "WhatsApp" },
    waitMs: 4000,
  });
  assert.equal(dispatched.ok, true);
  const inbound = await phone.nextSealed((m) => m.type === "task");
  assert.equal(inbound.type, "task");
  assert.equal(inbound.task.capability, "app.open");
  assert.equal(inbound.task.parameters.app, "WhatsApp");
  assert.equal(inbound.task.riskLevel, "routine");
  assert.equal(inbound.task.targetDeviceId, phone.identity.deviceId);
  assert.equal(inbound.task.sourceDeviceId, gateway.identity().deviceId);
  assert.ok(inbound.task.taskId && inbound.task.idempotencyKey && inbound.task.correlationId && inbound.task.expiresAt);
  phone.sendSealed({ type: "task.result", taskId: inbound.task.taskId, status: "done", detail: "Opened WhatsApp." });

  const result = await dispatched.promise;
  assert.equal(result.status, "done");
  assert.equal(result.detail, "Opened WhatsApp.");
  const row = store.data.deviceTasks.find((t) => t.taskId === inbound.task.taskId);
  assert.equal(row.status, "done");
  assert.equal(row.detail, "Opened WhatsApp.");
  assert.equal(events.some((e) => e.type === "device:task"), true);

  // A capability the phone does not report is refused before sending anything.
  const missing = gateway.dispatchTask(phone.identity.deviceId, {
    capability: "notification.post",
    parameters: { title: "Hi", text: "Test" },
  });
  assert.equal(missing.ok, false);

  // Sensitive capability without approval is refused with a clear message.
  const noApproval = gateway.dispatchTask(phone.identity.deviceId, {
    capability: "file.search",
    parameters: { query: "report" },
  });
  assert.equal(noApproval.ok, false);
  assert.equal(noApproval.needsApproval, true);

  // Sensitive capability with approval reaches the phone with a bound approval id;
  // the phone still asks its own user before it runs the action.
  const approvedSend = gateway.dispatchTask(phone.identity.deviceId, {
    capability: "file.search",
    parameters: { query: "report" },
    approved: true,
    waitMs: 4000,
  });
  assert.equal(approvedSend.ok, true);
  const riskyInbound = await phone.nextSealed((m) => m.type === "task" && m.task.capability === "file.search");
  assert.equal(riskyInbound.task.riskLevel, "sensitive");
  assert.ok(typeof riskyInbound.task.approvalId === "string" && riskyInbound.task.approvalId.startsWith("ap-"));
  phone.sendSealed({
    type: "task.result",
    taskId: riskyInbound.task.taskId,
    status: "done",
    detail: "1 file matches report on the phone: report.pdf.",
    data: { files: [{ name: "report.pdf" }] },
  });
  const riskyResult = await approvedSend.promise;
  assert.equal(riskyResult.status, "done");
  assert.equal(riskyResult.result.files[0].name, "report.pdf");
  assert.equal(
    store.data.deviceApprovals.some((a) => a.approvalId === riskyInbound.task.approvalId && a.status === "approved"),
    true,
  );

  // Phone -> PC task.
  const localTask = contracts.makeTask({
    taskId: "mt-1",
    sourceDeviceId: phone.identity.deviceId,
    targetDeviceId: gateway.identity().deviceId,
    capability: "app.open",
    parameters: { app: "Chrome" },
  });
  phone.sendSealed({ type: "task", task: localTask });
  const localResult = await phone.nextSealed((m) => m.type === "task.result" && m.taskId === "mt-1");
  assert.equal(localResult.status, "done");
  assert.match(localResult.detail, /PC opened Chrome/);
  assert.equal(executed.filter((x) => x.capability === "app.open").length, 1);

  // Phone -> PC sensitive task: the PC asks its user first.
  const findTask = contracts.makeTask({
    taskId: "mt-3",
    sourceDeviceId: phone.identity.deviceId,
    targetDeviceId: gateway.identity().deviceId,
    capability: "file.search",
    parameters: { query: "budget" },
  });
  phone.sendSealed({ type: "task", task: findTask });
  const pendingOne = await waitFor(() => gateway.snapshot().approvals.find((a) => a.taskId === "mt-3"));
  assert.equal(pendingOne.capability, "file.search");
  assert.equal(pendingOne.deviceId, phone.identity.deviceId);
  assert.equal(store.data.deviceTasks.find((x) => x.taskId === "mt-3").status, "waiting-approval");
  assert.equal(executed.some((x) => x.capability === "file.search"), false, "no PC file search before approval");
  assert.equal(events.some((e) => e.type === "device:approval"), true);
  const deniedApproval = await gateway.resolveApproval(pendingOne.approvalId, false);
  assert.equal(deniedApproval.ok, true);
  const deniedResult = await phone.nextSealed((m) => m.type === "task.result" && m.taskId === "mt-3");
  assert.equal(deniedResult.status, "denied");
  assert.match(deniedResult.detail, /denied/i);
  assert.equal(executed.some((x) => x.capability === "file.search"), false);

  // The same task with a new id: the user allows it and the PC runs it.
  phone.sendSealed({ type: "task", task: { ...findTask, taskId: "mt-4", idempotencyKey: "mt-4", correlationId: "mt-4" } });
  const pendingTwo = await waitFor(() => gateway.snapshot().approvals.find((a) => a.taskId === "mt-4"));
  const allowed = await gateway.resolveApproval(pendingTwo.approvalId, true);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.status, "done");
  const allowedResult = await phone.nextSealed((m) => m.type === "task.result" && m.taskId === "mt-4");
  assert.equal(allowedResult.status, "done");
  assert.match(allowedResult.detail, /budget/);
  assert.equal(allowedResult.data.files[0].name, "budget.xlsx");
  assert.equal(executed.filter((x) => x.capability === "file.search").length, 1);
  assert.equal(store.data.audit.some((a) => a.action === "device.task.approval" && a.status === "ok"), true);

  // An approval cannot be used twice.
  const reused = await gateway.resolveApproval(pendingTwo.approvalId, true);
  assert.equal(reused.ok, false);

  // Duplicate idempotency key is refused.
  phone.sendSealed({ type: "task", task: { ...localTask, taskId: "mt-1-dup", correlationId: "mt-1-dup" } });
  const dup = await phone.nextSealed((m) => m.type === "task.result" && m.taskId === "mt-1-dup");
  assert.equal(dup.status, "denied");

  // Unknown capability from the phone is refused.
  const badTask = { ...localTask, taskId: "mt-2", idempotencyKey: "mt-2", correlationId: "mt-2", capability: "system.shell", parameters: { command: "whoami" } };
  phone.sendSealed({ type: "task", task: badTask });
  const badResult = await phone.nextSealed((m) => m.type === "task.result" && m.taskId === "mt-2");
  assert.equal(badResult.status, "denied");

  // Reconnect with the device key, no pairing code.
  phone.close();
  await waitFor(() => gateway.snapshot().onlineCount === 0);
  snap = gateway.snapshot();
  assert.equal(snap.devices[0].online, false, "offline as soon as the socket closes");

  // Offline task is refused with the real state.
  const offline = gateway.dispatchTask(phone.identity.deviceId, { capability: "app.open", parameters: { app: "WhatsApp" } });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /offline/i);

  const again = new PhoneClient(url);
  again.identity = phone.identity;
  again.pinnedServerKey = phone.pinnedServerKey;
  const authOk = await again.reconnect();
  assert.equal(authOk.type, "auth.ok");
  assert.equal(gateway.snapshot().onlineCount, 1);
  again.close();

  // The same device id with a different private key cannot reconnect.
  const impostorKey = protocol.createIdentity(phone.identity.deviceId);
  const tamper = new PhoneClient(url);
  tamper.identity = {
    deviceId: phone.identity.deviceId,
    publicKey: impostorKey.publicKey,
    privateKey: impostorKey.privateKey,
  };
  tamper.pinnedServerKey = phone.pinnedServerKey;
  const auth = await tamper.reconnect();
  assert.equal(auth.type, "auth.error");
  tamper.close();

  // Revoke removes the device and its key.
  const revoked = gateway.revoke(phone.identity.deviceId);
  assert.equal(revoked.ok, true);
  assert.equal(gateway.snapshot().devices.length, 0);
  const afterRevoke = new PhoneClient(url);
  afterRevoke.identity = phone.identity;
  assert.equal((await afterRevoke.reconnect()).type, "auth.error");
  afterRevoke.close();

  gateway.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("local executor: opens apps, searches files, asks the brain and refuses the rest", async () => {
  const launched = [];
  const fakeApps = {
    async resolve(name) {
      if (name === "Chrome") return { ok: true, app: { name: "Google Chrome", appId: "chrome.exe", title: "Google Chrome" } };
      return { ok: false, reason: "not-found", options: [] };
    },
    async launch(app) {
      launched.push(app.appId);
      return { ok: true, detail: `Opened ${app.title}` };
    },
  };
  const exec = createLocalExecutor({
    apps: fakeApps,
    brain: { async reply() { return { reply: "Virat Kohli is an Indian cricketer." }; } },
    files: {
      async search(_store, _userId, query) {
        return { ok: true, files: [{ name: `${query}.xlsx`, dir: "Documents", ext: "xlsx" }] };
      },
    },
    store: fakeStore(),
    userId: () => "u1",
    version: "1.1.0",
  });
  const ok = await exec({ capability: "app.open", parameters: { app: "Chrome" } });
  assert.equal(ok.status, "done");
  assert.deepEqual(launched, ["chrome.exe"]);
  const missing = await exec({ capability: "app.open", parameters: { app: "Nope" } });
  assert.equal(missing.status, "failed");
  const refused = await exec({ capability: "system.shell", parameters: {} });
  assert.equal(refused.status, "failed");
  const status = await exec({ capability: "device.status", parameters: {} });
  assert.equal(status.status, "done");
  const found = await exec({ capability: "file.search", parameters: { query: "budget" } });
  assert.equal(found.status, "done");
  assert.match(found.detail, /budget\.xlsx/);
  assert.equal(found.data.files[0].name, "budget.xlsx");
  const asked = await exec({ capability: "chat.ask", parameters: { text: "Who is Virat Kohli?" } });
  assert.equal(asked.status, "done");
  assert.match(asked.detail, /Virat Kohli/);
});

test("windows app wires the gateway into devices IPC and the conversation route", () => {
  const main = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
  assert.match(main, /require\("\.\/devices\/gateway\.cjs"\)/);
  assert.match(main, /createGateway\(\{/);
  assert.match(main, /ipcMain\.handle\("devices:status"/);
  assert.match(main, /ipcMain\.handle\("devices:invite"/);
  assert.match(main, /ipcMain\.handle\("devices:send-task"/);
  assert.match(main, /ipcMain\.handle\("devices:approve"/);
  assert.match(main, /deviceRoute\.inferRoute\(text\)/);
  assert.match(main, /gateway\?\.stop\(\)/);
  const preload = fs.readFileSync(path.join(root, "electron", "preload.cjs"), "utf8");
  for (const name of ["devicesStatus", "devicesInvite", "devicesCancelInvite", "devicesDisconnect", "devicesRevoke", "devicesSendTask", "devicesApprove"]) {
    assert.match(preload, new RegExp(`${name}:`));
  }
  const bridge = fs.readFileSync(path.join(root, "src", "lib", "bridge.ts"), "utf8");
  assert.match(bridge, /devicesApprove/);
  const server = fs.readFileSync(path.join(root, "electron", "server.cjs"), "utf8");
  assert.match(server, /server\.listen\(port, "127\.0\.0\.1"\)/, "the local API must stay on loopback");
  assert.doesNotMatch(server, /0\.0\.0\.0/);
});


test("local executor: phone-to-PC controls validate URLs and use fixed action allow-lists", async () => {
  const opened = [];
  const exec = createLocalExecutor({
    apps: { async resolve() { return { ok: false }; }, async launch() { return { ok: false }; } },
    brain: { async reply() { return { reply: "" }; } },
    files: { async search() { return { ok: true, files: [] }; } },
    store: fakeStore(),
    userId: "u1",
    shell: { async openExternal(url) { opened.push(url); } },
  });

  const open = await exec({ capability: "pc.url.open", parameters: { url: "https://example.com/docs" } });
  assert.equal(open.status, "done");
  assert.deepEqual(opened, ["https://example.com/docs"]);

  const rejectScheme = await exec({ capability: "pc.url.open", parameters: { url: "file:///C:/Windows/win.ini" } });
  assert.equal(rejectScheme.status, "failed");

  const rejectCredentials = await exec({ capability: "pc.url.open", parameters: { url: "https://user:pass@example.com/" } });
  assert.equal(rejectCredentials.status, "failed");

  const rejectAction = await exec({ capability: "pc.media.control", parameters: { action: "run-shell" } });
  assert.equal(rejectAction.status, "failed");

  const rejectShortcut = await exec({ capability: "pc.keyboard.shortcut", parameters: { action: "run-powershell" } });
  assert.equal(rejectShortcut.status, "failed");
});
