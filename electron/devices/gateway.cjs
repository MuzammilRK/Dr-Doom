/**
 * Victor Device Gateway.
 *
 * A separate authenticated server for paired Android devices. The local API
 * in electron/server.cjs stays on 127.0.0.1. This gateway listens on the LAN
 * port below and accepts only one narrow protocol:
 *
 *   plain handshake  -> pair / auth (ECDH + HMAC / ECDSA)
 *   sealed messages  -> task, task.result, device.update, ping
 *
 * Every task must match shared/contracts/capabilities.json and the device's
 * own capability registry. No arbitrary command route exists.
 */
const http = require("http");
const os = require("os");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const protocol = require("./protocol.cjs");
const contracts = require("../../shared/contracts/index.cjs");
const { attachWebSocketServer } = require("./ws-server.cjs");
const pairing = require("./pairing.cjs");

const GATEWAY_PORT = 47822;
const INVITE_TTL_MS = 5 * 60 * 1000;
const TASK_TTL_MS = 15000;
// Sensitive and high-risk tasks wait for the user to approve them.
const APPROVAL_TTL_MS = 90000;
const APPROVAL_WAIT_MS = 90000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomCode(length = 8) {
  let out = "";
  const bytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function randomId(prefix) {
  return `${prefix}-${crypto.randomBytes(6).toString("hex")}`;
}

function lanAddresses() {
  const list = [];
  const ifaces = os.networkInterfaces();
  for (const key of Object.keys(ifaces)) {
    for (const row of ifaces[key] || []) {
      if (!row || row.internal) continue;
      if (row.family !== "IPv4" && row.family !== 4) continue;
      if (String(row.address).startsWith("169.254.")) continue;
      list.push({ address: row.address, name: key });
    }
  }
  // Prefer common home and office ranges first.
  const score = (ip) => (ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : ip.startsWith("172.") ? 2 : 3);
  list.sort((a, b) => score(a.address) - score(b.address));
  return list;
}

function createGateway({
  store,
  userDir,
  emit = () => {},
  executeLocal = async () => ({ ok: false, status: "failed", detail: "This PC has no local executor." }),
  syncData = async () => ({ prefs: {}, memory: [] }),
  port = GATEWAY_PORT,
  log = () => {},
}) {
  if (!store.data.devices) store.data.devices = [];
  if (!store.data.deviceTasks) store.data.deviceTasks = [];
  if (!store.data.deviceApprovals) store.data.deviceApprovals = [];

  const identityFile = path.join(userDir, "victor-device-identity.json");
  let identity = loadIdentity();
  const invites = new Map();
  const online = new Map();
  const pending = new Map();
  const seenTasks = new Map();
  let server = null;
  let wsServer = null;
  let running = false;
  let lastError = "";

  function loadIdentity() {
    try {
      const raw = JSON.parse(fs.readFileSync(identityFile, "utf8"));
      if (raw && raw.deviceId && raw.publicKey && raw.privateKey) return raw;
    } catch {
      /* make a new identity below */
    }
    const fresh = protocol.createIdentity(randomId("pc"));
    try {
      fs.mkdirSync(path.dirname(identityFile), { recursive: true });
      fs.writeFileSync(identityFile, JSON.stringify(fresh, null, 2));
    } catch (err) {
      log(`Could not save the PC identity file: ${err.message}`);
    }
    return fresh;
  }

  function deviceRecord(id) {
    return store.data.devices.find((d) => d.id === id && !d.revoked) || null;
  }

  function publicDevice(record) {
    const conn = online.get(record.id);
    return {
      id: record.id,
      name: record.name,
      platform: record.platform || "android",
      osVersion: record.osVersion || "",
      appVersion: record.appVersion || "",
      capabilities: [...(record.capabilities || [])],
      permissions: { ...(record.permissions || {}) },
      battery: record.battery ?? null,
      pairedAt: record.pairedAt || null,
      lastSeenAt: conn ? new Date(conn.connectedAt).toISOString() : record.lastSeenAt || null,
      online: !!conn,
      connectedAt: conn ? new Date(conn.connectedAt).toISOString() : null,
      remoteAddress: conn ? conn.remoteAddress : "",
    };
  }

  function snapshot() {
    const devices = store.data.devices.filter((d) => !d.revoked).map(publicDevice);
    const addresses = lanAddresses();
    return {
      ok: true,
      gateway: {
        running,
        port,
        addresses: addresses.map((a) => a.address),
        host: addresses[0]?.address || "",
        error: lastError,
        pcDeviceId: identity.deviceId,
        pcName: os.hostname(),
      },
      devices,
      onlineCount: devices.filter((d) => d.online).length,
      invites: [...invites.values()]
        .filter((i) => !i.used && i.expiresAt > Date.now())
        .map((i) => ({ code: i.code, expiresAt: new Date(i.expiresAt).toISOString() })),
      tasks: store.data.deviceTasks.slice(0, 40),
      approvals: liveApprovals().map((a) => ({
        approvalId: a.approvalId,
        taskId: a.taskId,
        deviceId: a.deviceId,
        deviceName: a.deviceName || "Android phone",
        capability: a.capability,
        parameters: a.parameters || {},
        expiresAt: a.expiresAt,
        status: a.status,
      })),
      capabilities: contracts.forPlatform("android").map((c) => ({ id: c.id, title: c.title, risk: c.risk })),
    };
  }

  function pingUi(type = "devices:update", extra = {}) {
    try {
      emit({ type, ...extra });
    } catch {
      /* UI closed */
    }
  }

  function audit(action, detail, status = "ok") {
    try {
      store.addAudit({ action, status, detail });
    } catch {
      /* ignore */
    }
  }

  function paramsHash(parameters) {
    return crypto.createHash("sha256").update(JSON.stringify(parameters || {})).digest("hex");
  }

  /** Pending approvals that have not expired. Expired rows are marked. */
  function liveApprovals() {
    const now = Date.now();
    let changed = false;
    for (const row of store.data.deviceApprovals) {
      if (row.status === "pending" && Date.parse(row.expiresAt) <= now) {
        row.status = "expired";
        changed = true;
      }
    }
    if (changed) store.save();
    return store.data.deviceApprovals.filter((row) => row.status === "pending" && Date.parse(row.expiresAt) > now);
  }

  function createInvite() {
    if (!running) return { ok: false, error: lastError || "The device gateway is not running." };
    const now = Date.now();
    for (const [code, invite] of invites) {
      if (invite.used || invite.expiresAt <= now) invites.delete(code);
    }
    const code = randomCode(8);
    const invite = { code, createdAt: now, expiresAt: now + INVITE_TTL_MS, used: false };
    invites.set(code, invite);
    const addresses = lanAddresses();
    const host = addresses[0]?.address || "";
    const challenge = crypto.randomBytes(16).toString("hex");
    const built = pairing.buildPayload({
      host,
      port,
      code,
      expiresAt: invite.expiresAt,
      challenge,
      pcDeviceId: identity.deviceId,
      pcName: os.hostname(),
    });
    return {
      ok: true,
      code,
      port,
      host,
      addresses: addresses.map((a) => a.address),
      expiresAt: new Date(invite.expiresAt).toISOString(),
      challenge,
      pairingText: built.ok ? built.text : `drdoom://pair?v=1&host=${encodeURIComponent(host)}&port=${port}&code=${code}`,
    };
  }

  function cancelInvites() {
    invites.clear();
    return { ok: true };
  }

  function sendSealed(ws, key, deviceId, message) {
    const envelope = protocol.seal(key, message, deviceId);
    return ws.send(JSON.stringify({ t: "msg", ...envelope }));
  }

  function handlePair(ws, ctx, msg) {
    const code = String(msg.code || "").trim().toUpperCase();
    const invite = invites.get(code);
    if (!invite || invite.used || invite.expiresAt <= Date.now()) {
      ws.send(JSON.stringify({ type: "pair.error", error: "The pairing code is not valid or has expired." }));
      return false;
    }
    const device = msg.device || {};
    const id = String(device.id || "").trim();
    const deviceKey = String(msg.deviceKey || "");
    const ephemeralKey = String(msg.ephemeralKey || "");
    const nonce = String(msg.nonce || "");
    if (!id || !deviceKey || !ephemeralKey || !nonce) {
      ws.send(JSON.stringify({ type: "pair.error", error: "Pairing request is incomplete." }));
      return false;
    }
    if (device.platform !== "android") {
      ws.send(JSON.stringify({ type: "pair.error", error: "Only the Android companion can pair with this PC." }));
      return false;
    }
    const caps = Array.isArray(device.capabilities) ? device.capabilities.filter((c) => typeof c === "string") : [];
    const bad = caps.find((c) => !contracts.supports(c, "android"));
    if (bad) {
      ws.send(JSON.stringify({ type: "pair.error", error: `Unknown capability: ${bad}.` }));
      return false;
    }
    const key = protocol.pskKey(code);
    const expected = protocol.hmacB64(key, protocol.pairRequestTranscript({ deviceId: id, deviceKey, ephemeralKey, nonce }));
    if (!protocol.safeEqual(expected, msg.proof)) {
      ws.send(JSON.stringify({ type: "pair.error", error: "Pairing proof is wrong." }));
      return false;
    }

    let session;
    try {
      const shared = protocol.sharedSecret(ctx.ephemeral.privateKey, ephemeralKey);
      session = protocol.sessionKey(shared, nonce, ctx.serverNonce);
    } catch {
      ws.send(JSON.stringify({ type: "pair.error", error: "Could not make a shared key." }));
      return false;
    }

    invite.used = true;
    invites.delete(code);

    // Replace an older record of the same device id (reinstall with a new key).
    store.data.devices = store.data.devices.filter((d) => d.id !== id);
    const record = {
      id,
      name: String(device.name || "Android Phone").slice(0, 60),
      platform: "android",
      osVersion: String(device.osVersion || "").slice(0, 40),
      appVersion: String(device.appVersion || "").slice(0, 40),
      capabilities: caps,
      permissions: device.permissions && typeof device.permissions === "object" ? device.permissions : {},
      publicKey: deviceKey,
      pairedAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      revoked: false,
    };
    store.data.devices.push(record);
    store.save();
    audit("device.paired", `${record.name} (${record.id})`);

    const acceptTranscript = protocol.pairAcceptTranscript({
      deviceId: id,
      serverKey: identity.publicKey,
      serverEphemeral: ctx.ephemeral.publicKey,
      serverNonce: ctx.serverNonce,
      sessionHash: protocol.sha256hex(session),
    });
    ws.send(
      JSON.stringify({
        type: "pair.accept",
        protocol: contracts.PROTOCOL_VERSION,
        server: { deviceId: identity.deviceId, name: os.hostname() },
        serverKey: identity.publicKey,
        serverEphemeral: ctx.ephemeral.publicKey,
        serverNonce: ctx.serverNonce,
        proof: protocol.hmacB64(key, acceptTranscript),
      }),
    );

    ctx.stage = "secure";
    ctx.deviceId = id;
    ctx.sessionKey = session;
    registerOnline(ctx, ws);
    return true;
  }

  function handleAuth(ws, ctx, msg) {
    const id = String(msg.deviceId || "");
    const record = deviceRecord(id);
    if (!record) {
      ws.send(JSON.stringify({ type: "auth.error", error: "This device is not paired with this PC." }));
      return false;
    }
    const ephemeralKey = String(msg.ephemeralKey || "");
    const nonce = String(msg.nonce || "");
    const transcript = protocol.authTranscript({ deviceId: id, ephemeralKey, nonce });
    if (!protocol.verify(record.publicKey, transcript, msg.signature)) {
      ws.send(JSON.stringify({ type: "auth.error", error: "Device signature is not valid." }));
      return false;
    }
    let session;
    try {
      const shared = protocol.sharedSecret(ctx.ephemeral.privateKey, ephemeralKey);
      session = protocol.sessionKey(shared, nonce, ctx.serverNonce);
    } catch {
      ws.send(JSON.stringify({ type: "auth.error", error: "Could not make a shared key." }));
      return false;
    }
    const okTranscript = protocol.authOkTranscript({
      deviceId: id,
      serverEphemeral: ctx.ephemeral.publicKey,
      serverNonce: ctx.serverNonce,
    });
    ws.send(
      JSON.stringify({
        type: "auth.ok",
        protocol: contracts.PROTOCOL_VERSION,
        serverEphemeral: ctx.ephemeral.publicKey,
        serverNonce: ctx.serverNonce,
        proof: protocol.hmacB64(session, okTranscript),
        signature: protocol.sign(identity.privateKey, okTranscript),
      }),
    );
    ctx.stage = "secure";
    ctx.deviceId = id;
    ctx.sessionKey = session;
    registerOnline(ctx, ws);
    return true;
  }

  function registerOnline(ctx, ws) {
    const old = online.get(ctx.deviceId);
    if (old && old.ws !== ws) {
      try {
        old.ws.close(1000, "replaced");
      } catch {
        /* ignore */
      }
    }
    online.set(ctx.deviceId, {
      ws,
      connectedAt: Date.now(),
      remoteAddress: ws.remoteAddress,
    });
    const record = deviceRecord(ctx.deviceId);
    if (record) {
      record.lastSeenAt = new Date().toISOString();
      store.save();
    }
    audit("device.connected", ctx.deviceId);
    pingUi();
    // Send the safe shared profile and approved memory after every connect.
    queueMicrotask(() => {
      pushSync(ctx.deviceId).catch(() => undefined);
    });
  }

  /** Encrypted push of safe preferences and approved memory facts. */
  async function pushSync(deviceId) {
    const conn = online.get(deviceId);
    if (!conn || !conn.ws.sessionKey) return false;
    let data;
    try {
      data = await syncData();
    } catch {
      data = { prefs: {}, memory: [] };
    }
    const sourcePrefs = data && data.prefs && typeof data.prefs === "object" ? data.prefs : {};
    const prefs = {};
    for (const key of ["callMe", "responseStyle", "language", "answerStyle", "format"]) {
      if (typeof sourcePrefs[key] === "string" && sourcePrefs[key]) prefs[key] = String(sourcePrefs[key]).slice(0, 80);
    }
    const memory = Array.isArray(data?.memory)
      ? data.memory.slice(0, 50).map((m) => ({ id: String(m.id || ""), text: String(m.text || "").slice(0, 300), kind: String(m.kind || "") }))
      : [];
    return sendSealed(conn.ws, conn.ws.sessionKey, deviceId, {
      type: "sync.push",
      data: { prefs, memory, at: new Date().toISOString() },
    });
  }

  function taskRow(taskId) {
    return store.data.deviceTasks.find((t) => t.taskId === taskId) || null;
  }

  function finishPending(taskId, result) {
    const waiter = pending.get(taskId);
    if (waiter) {
      clearTimeout(waiter.timer);
      pending.delete(taskId);
      waiter.resolve(result);
    }
  }

  function handleSecure(ctx, ws, message) {
    const device = deviceRecord(ctx.deviceId);
    if (!device) return;
    if (message.type === "device.update") {
      const patch = message.patch || {};
      if (Array.isArray(patch.capabilities)) {
        const caps = patch.capabilities.filter((c) => typeof c === "string" && contracts.supports(c, "android"));
        device.capabilities = caps;
      }
      if (patch.permissions && typeof patch.permissions === "object") device.permissions = patch.permissions;
      if (typeof patch.battery === "number" && patch.battery >= 0 && patch.battery <= 100) device.battery = Math.round(patch.battery);
      if (typeof patch.name === "string" && patch.name.trim()) device.name = patch.name.trim().slice(0, 60);
      if (typeof patch.appVersion === "string") device.appVersion = patch.appVersion.slice(0, 40);
      store.save();
      pingUi();
      return;
    }
    if (message.type === "task.result") {
      const row = taskRow(String(message.taskId || ""));
      if (!row) return;
      const status = ["done", "failed", "denied", "timeout"].includes(message.status) ? message.status : "failed";
      row.status = status;
      row.detail = String(message.detail || "").slice(0, 500);
      row.result = message.data && typeof message.data === "object" ? message.data : null;
      row.updatedAt = new Date().toISOString();
      store.save();
      audit("device.task.result", `${row.capability} -> ${status}`, status === "done" ? "ok" : "error");
      pingUi("device:task", { task: row });
      finishPending(row.taskId, row);
      return;
    }
    if (message.type === "task") {
      handleRemoteTask(device, message.task).catch((err) => {
        log(`remote task failed: ${err.message}`);
      });
      return;
    }
    if (message.type === "sync.request") {
      pushSync(ctx.deviceId).catch(() => undefined);
      return;
    }
    if (message.type === "ping") {
      sendSealed(ws, ctx.sessionKey, ctx.deviceId, { type: "pong", ts: new Date().toISOString() });
    }
  }

  function replyTo(deviceId) {
    return (status, detail, data, taskId) => {
      const conn = online.get(deviceId);
      if (!conn || !conn.ws.sessionKey) return;
      sendSealed(conn.ws, conn.ws.sessionKey, deviceId, {
        type: "task.result",
        taskId: String(taskId || ""),
        status,
        detail,
        data: data || null,
      });
    };
  }

  function denyRemote(row, reply, detail) {
    row.status = "denied";
    row.detail = detail;
    row.updatedAt = new Date().toISOString();
    store.save();
    audit("device.task.denied", row.capability + ": " + detail, "denied");
    reply("denied", detail, null, row.taskId);
    pingUi("device:task", { task: row });
  }

  async function runLocalAndReply(task, deviceId, row, reply) {
    let result;
    try {
      result = await executeLocal(task);
    } catch (err) {
      result = { ok: false, status: "failed", detail: err instanceof Error ? err.message : String(err) };
    }
    row.status = result && result.status ? result.status : result && result.ok ? "done" : "failed";
    row.detail = String((result && result.detail) || "").slice(0, 500);
    row.result = result && result.data ? result.data : null;
    row.updatedAt = new Date().toISOString();
    store.save();
    audit("device.task", row.capability + " -> " + row.status, row.status === "done" ? "ok" : "error");
    reply(row.status, row.detail, result && result.data, row.taskId);
    pingUi("device:task", { task: row });
  }

  async function handleRemoteTask(device, taskIn) {
    const reply = replyTo(device.id);
    const task = taskIn && typeof taskIn === "object" ? taskIn : {};
    const row = {
      taskId: String(task.taskId || randomId("dt")),
      capability: String(task.capability || ""),
      sourceDeviceId: device.id,
      sourceName: device.name,
      targetDeviceId: identity.deviceId,
      targetName: "Windows PC",
      status: "sent",
      parameters: task.parameters && typeof task.parameters === "object" ? task.parameters : {},
      detail: "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.data.deviceTasks.unshift(row);
    store.data.deviceTasks = store.data.deviceTasks.slice(0, 100);
    store.save();
    pingUi("device:task", { task: row });

    const cap = contracts.get(row.capability);
    if (!cap) {
      denyRemote(row, reply, "Unknown capability: " + row.capability + ".");
      return;
    }
    if (!cap.platforms.includes("windows")) {
      denyRemote(row, reply, cap.title + " is not a Windows capability.");
      return;
    }
    const check = contracts.validateTask({ ...task, riskLevel: cap.risk, parameters: row.parameters }, "windows", {
      allowPendingApproval: true,
    });
    if (!check.ok) {
      denyRemote(row, reply, check.error);
      return;
    }
    if (task.targetDeviceId !== identity.deviceId) {
      denyRemote(row, reply, "This task is for a different device.");
      return;
    }
    if (seenTasks.has(task.idempotencyKey)) {
      denyRemote(row, reply, "This task was already received.");
      return;
    }
    seenTasks.set(task.idempotencyKey, row.taskId);
    if (seenTasks.size > 500) seenTasks.delete(seenTasks.keys().next().value);

    const risky = cap.risk === contracts.RISK.SENSITIVE || cap.risk === contracts.RISK.HIGH;
    if (risky) {
      const hash = paramsHash(row.parameters);
      const approved = store.data.deviceApprovals.find(
        (a) =>
          typeof task.approvalId === "string" &&
          a.approvalId === task.approvalId &&
          a.taskId === row.taskId &&
          a.deviceId === device.id &&
          a.capability === row.capability &&
          a.parametersHash === hash &&
          a.status === "approved" &&
          Date.parse(a.expiresAt) > Date.now(),
      );
      if (!approved) {
        const approval = {
          approvalId: randomId("ap"),
          taskId: row.taskId,
          deviceId: device.id,
          deviceName: device.name,
          capability: row.capability,
          parameters: row.parameters,
          parametersHash: hash,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
          status: "pending",
        };
        store.data.deviceApprovals.unshift(approval);
        store.data.deviceApprovals = store.data.deviceApprovals.slice(0, 50);
        row.status = "waiting-approval";
        row.detail = "Waiting for your approval on this PC.";
        row.updatedAt = new Date().toISOString();
        store.save();
        audit("device.task.approval", row.capability + " from " + device.name, "pending");
        pingUi("device:approval", { approval });
        pingUi("device:task", { task: row });
        return;
      }
      approved.status = "used";
      store.save();
    }

    await runLocalAndReply(task, device.id, row, reply);
  }

  async function resolveApproval(approvalId, allow) {
    const approval = store.data.deviceApprovals.find((a) => a.approvalId === approvalId);
    if (!approval) return { ok: false, error: "Approval request not found." };
    if (approval.status !== "pending") return { ok: false, error: "This request is already " + approval.status + "." };
    const row = taskRow(approval.taskId);
    const reply = replyTo(approval.deviceId);
    if (Date.parse(approval.expiresAt) <= Date.now()) {
      approval.status = "expired";
      store.save();
      if (row) {
        row.status = "timeout";
        row.detail = "The approval request expired.";
        row.updatedAt = new Date().toISOString();
        store.save();
        reply("timeout", row.detail, null, row.taskId);
        pingUi("device:task", { task: row });
      }
      return { ok: false, error: "The approval request expired." };
    }
    if (!allow) {
      approval.status = "denied";
      store.save();
      audit("device.task.approval", approval.capability + ": denied", "denied");
      if (row) denyRemote(row, reply, "You denied this action on the PC.");
      return { ok: true, status: "denied" };
    }
    approval.status = "approved";
    store.save();
    audit("device.task.approval", approval.capability + ": approved", "ok");
    if (!row) return { ok: false, error: "The task is gone." };
    const cap = contracts.get(approval.capability);
    const task = {
      taskId: row.taskId,
      sourceDeviceId: approval.deviceId,
      targetDeviceId: identity.deviceId,
      capability: approval.capability,
      parameters: approval.parameters,
      riskLevel: cap ? cap.risk : "sensitive",
      requiredPermissions: cap ? cap.permissions || [] : [],
      approvalId: approval.approvalId,
      expiresAt: new Date(Date.now() + 5000).toISOString(),
      idempotencyKey: row.taskId,
      correlationId: row.taskId,
    };
    await runLocalAndReply(task, approval.deviceId, row, reply);
    return { ok: true, status: row.status, detail: row.detail };
  }

  function onConnection(ws) {
    const ctx = {
      ws,
      stage: "plain",
      ephemeral: protocol.createEphemeral(),
      serverNonce: crypto.randomBytes(16).toString("hex"),
      deviceId: null,
      sessionKey: null,
    };
    ws.sessionKey = null;

    ws.onMessage = (text) => {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (ctx.stage === "plain") {
        if (msg.type === "pair") {
          const ok = handlePair(ws, ctx, msg);
          if (ok) ws.sessionKey = ctx.sessionKey;
          return;
        }
        if (msg.type === "auth") {
          const ok = handleAuth(ws, ctx, msg);
          if (ok) ws.sessionKey = ctx.sessionKey;
          return;
        }
        ws.send(JSON.stringify({ type: "error", error: "Handshake required." }));
        return;
      }
      if (msg.t !== "msg") return;
      try {
        const inner = protocol.open(ctx.sessionKey, msg, ctx.deviceId);
        ws.sessionKey = ctx.sessionKey;
        handleSecure(ctx, ws, inner);
      } catch {
        /* wrong key or changed bytes: drop the message */
      }
    };

    ws.onClose = () => {
      if (ctx.deviceId && online.get(ctx.deviceId)?.ws === ws) {
        online.delete(ctx.deviceId);
        const record = deviceRecord(ctx.deviceId);
        if (record) {
          record.lastSeenAt = new Date().toISOString();
          store.save();
        }
        audit("device.disconnected", ctx.deviceId);
        pingUi();
      }
    };
  }

  function start() {
    return new Promise((resolve) => {
      try {
        server = http.createServer((req, res) => {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Use the WebSocket gateway at /gateway." }));
        });
        wsServer = attachWebSocketServer(server, { path: "/gateway", onConnection, log });
        server.on("error", (err) => {
          running = false;
          lastError = err && err.code === "EADDRINUSE" ? `Port ${port} is already in use.` : String(err.message || err);
          log(`Device gateway failed: ${lastError}`);
          resolve({ ok: false, error: lastError });
        });
        server.listen(port, "0.0.0.0", () => {
          running = true;
          lastError = "";
          log(`Device gateway listens on port ${port}.`);
          resolve({ ok: true, port });
        });
      } catch (err) {
        running = false;
        lastError = String(err.message || err);
        resolve({ ok: false, error: lastError });
      }
    });
  }

  function stop() {
    for (const [, waiter] of pending) clearTimeout(waiter.timer);
    pending.clear();
    try {
      wsServer?.close();
    } catch {
      /* ignore */
    }
    try {
      server?.close();
    } catch {
      /* ignore */
    }
    online.clear();
    running = false;
  }

  function disconnect(deviceId) {
    const conn = online.get(deviceId);
    if (!conn) return { ok: false, error: "This device is not connected." };
    try {
      conn.ws.close(1000, "disconnected by user");
    } catch {
      /* ignore */
    }
    online.delete(deviceId);
    audit("device.disconnected", deviceId);
    pingUi();
    return { ok: true };
  }

  function revoke(deviceId) {
    const record = deviceRecord(deviceId);
    if (!record) return { ok: false, error: "Device not found." };
    disconnect(deviceId);
    store.data.devices = store.data.devices.filter((d) => d.id !== deviceId);
    store.save();
    audit("device.revoked", `${record.name} (${record.id})`);
    pingUi();
    return { ok: true };
  }

  function dispatchTask(deviceId, { capability, parameters, waitMs = TASK_TTL_MS, approvalId = null, approved = false, sourceDeviceId = null }) {
    const record = deviceRecord(deviceId);
    if (!record) return { ok: false, error: "Device not found. Pair the phone again." };
    const conn = online.get(deviceId);
    if (!conn) return { ok: false, error: record.name + " is offline. Connect the phone first." };
    const cap = contracts.get(capability);
    if (!cap) return { ok: false, error: "Unknown capability: " + capability + "." };
    if (!cap.platforms.includes("android")) {
      return { ok: false, error: cap.title + " is not an Android capability." };
    }
    if (!record.capabilities.includes(capability)) {
      return { ok: false, error: record.name + " does not report the " + cap.title + " capability yet." };
    }
    const risky = cap.risk === contracts.RISK.SENSITIVE || cap.risk === contracts.RISK.HIGH;
    let finalApprovalId = approvalId;
    if (risky && !finalApprovalId) {
      if (approved !== true) {
        return { ok: false, needsApproval: true, error: cap.title + " needs your approval before it goes to the phone." };
      }
      finalApprovalId = randomId("ap");
    }
    const ttlMs = risky ? Math.max(waitMs, APPROVAL_WAIT_MS) : waitMs;
    const taskId = randomId("dt");
    const task = contracts.makeTask({
      taskId,
      sourceDeviceId: sourceDeviceId || identity.deviceId,
      targetDeviceId: deviceId,
      capability,
      parameters: parameters || {},
      approvalId: finalApprovalId,
      ttlMs,
    });
    const check = contracts.validateTask(task, "android");
    if (!check.ok) return { ok: false, error: check.error };

    if (risky) {
      const hash = paramsHash(task.parameters);
      store.data.deviceApprovals.unshift({
        approvalId: task.approvalId,
        taskId,
        deviceId,
        deviceName: record.name,
        capability,
        parameters: task.parameters,
        parametersHash: hash,
        createdAt: new Date().toISOString(),
        expiresAt: task.expiresAt,
        status: "approved",
      });
      store.data.deviceApprovals = store.data.deviceApprovals.slice(0, 50);
      audit("device.task.approved", capability + " -> " + record.name, "ok");
    }

    const row = {
      taskId,
      capability,
      sourceDeviceId: task.sourceDeviceId,
      sourceName: "Windows PC",
      targetDeviceId: deviceId,
      targetName: record.name,
      status: "sent",
      parameters: task.parameters,
      detail: risky ? "The phone asks you to allow this action." : "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.data.deviceTasks.unshift(row);
    store.data.deviceTasks = store.data.deviceTasks.slice(0, 100);
    store.save();
    audit("device.task.sent", capability + " -> " + record.name);
    pingUi("device:task", { task: row });

    const sent = sendSealed(conn.ws, conn.ws.sessionKey, deviceId, { type: "task", task });
    if (!sent) {
      row.status = "failed";
      row.detail = "The connection closed before the task was sent.";
      row.updatedAt = new Date().toISOString();
      store.save();
      return { ok: false, error: row.detail, taskId };
    }
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!pending.has(taskId)) return;
        pending.delete(taskId);
        if (row.status === "sent") {
          row.status = "timeout";
          row.detail = "The phone did not answer in time.";
          row.updatedAt = new Date().toISOString();
          store.save();
          pingUi("device:task", { task: row });
        }
        resolve(row);
      }, ttlMs + 3000);
      pending.set(taskId, { resolve, timer });
    });
    return { ok: true, taskId, row, promise };
  }

  /** Sends a task and waits for the real result from the phone. */
  async function runTask(deviceId, options) {
    const out = dispatchTask(deviceId, options);
    if (!out.ok) return { ok: false, status: "failed", detail: out.error };
    const row = await out.promise;
    return { ok: row.status === "done", status: row.status, detail: row.detail || "", taskId: row.taskId };
  }

  return {
    identity: () => ({ deviceId: identity.deviceId, publicKey: identity.publicKey }),
    start,
    stop,
    createInvite,
    cancelInvites,
    snapshot,
    disconnect,
    revoke,
    dispatchTask,
    runTask,
    resolveApproval,
    pushSync,
    deviceRecord,
    isOnline: (id) => online.has(id),
    onlineDevices: () => [...online.keys()],
  };
}

module.exports = { createGateway, lanAddresses, randomCode, GATEWAY_PORT, INVITE_TTL_MS };
