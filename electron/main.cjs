const { app, BrowserWindow, ipcMain, dialog, shell, protocol, session, net, screen, globalShortcut, Notification, Tray, Menu, nativeImage, safeStorage } = require("electron");
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");

const { Store } = require("./store.cjs");
const auth = require("./auth.cjs");
const { runTask, AGENTS } = require("./engine.cjs");
const voice = require("./voice.cjs");
const brain = require("./brain.cjs");
const web = require("./web.cjs");
const desktop = require("./desktop.cjs");
const ocr = require("./ocr.cjs");
const visionai = require("./visionai.cjs");
const automation = require("./automation.cjs");
const skills = require("./skills.cjs");
const apps = require("./apps.cjs");
const browser = require("./browser.cjs");
const commands = require("./commands.cjs");
const quality = require("./quality.cjs");
const pointer = require("./pointer.cjs");
const { createServer } = require("./server.cjs");
const { LOCAL_API_PORT } = require("./config.cjs");
const wake = require("./wake.cjs");
const wakeServiceCore = require("./audio/wake-service.cjs");
const { createWorkerHost } = require("./audio/wake-worker.cjs");
const audioVad = require("./audio/vad.cjs");
const denoise = require("./audio/denoise.cjs");
const speaker = require("./audio/speaker.cjs");
const llm = require("./llm.cjs");
const memory = require("./memory.cjs");
const conversation = require("./conversation.cjs");
const integrations = require("./integrations.cjs");
const files = require("./files.cjs");
const textEngine = require("./textEngine.cjs");
const comms = require("./comms.cjs");
const state = require("./state.cjs");
const lifecycle = require("./lifecycle.cjs");
const { createGateway } = require("./devices/gateway.cjs");
const contracts = require("../shared/contracts/index.cjs");
const { createLocalExecutor } = require("./devices/local-exec.cjs");
const deviceRoute = require("./devices/route.cjs");
const emailContacts = require("./contacts/email-contacts.cjs");
const emailComposer = require("./email/composer.cjs");
const emailProviders = require("./email/provider-manager.cjs");
const { createHealthMonitor } = require("./recovery/health-monitor.cjs");
const { createDiagnostics } = require("./recovery/diagnostics.cjs");
const { createRecoveryExecutor } = require("./recovery/recovery-executor.cjs");
const { createRecoveryMemory } = require("./recovery/recovery-memory.cjs");

let win = null;
let store = null;
let apiServer = null;
let tray = null;
let quitting = false;
let trayNoticeShown = false;
let wakeService = null;
let gateway = null;
let healthMonitor = null;
let diagnostics = null;
let recoveryMemory = null;
let recoveryExecutor = null;
const speechStreams = new Map();

// One Dr Doom per Windows session. A second launch wakes the first window
// instead of starting a second voice service or a second tray icon.
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
app.on("second-instance", () => showWindow());

const isDev = !!process.env.VITE_DEV_SERVER_URL;

// The renderer is served from app:// so the camera model and wasm can be fetched.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);

function send(event) {
  if (win && !win.isDestroyed()) win.webContents.send("radha:event", event);
}

function userDir() {
  return app.getPath("userData");
}

/**
 * Local voice profile storage. Windows DPAPI (via Electron safeStorage)
 * encrypts the vector when it is available. No voice recording is stored.
 */
function speakerVault() {
  const file = path.join(userDir(), "victor-voice-profile.dat");
  const encrypted = () => {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  };
  return {
    file,
    info: () => ({ file, encrypted: encrypted() }),
    load() {
      try {
        if (!fs.existsSync(file)) return null;
        const buf = fs.readFileSync(file);
        const text = encrypted()
          ? safeStorage.decryptString(buf)
          : Buffer.from(buf.toString("utf8"), "base64").toString("utf8");
        const parsed = JSON.parse(text);
        if (!parsed || !Array.isArray(parsed.embedding)) return null;
        return parsed;
      } catch {
        return null;
      }
    },
    save(profile) {
      const text = JSON.stringify(profile);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const buf = encrypted()
        ? safeStorage.encryptString(text)
        : Buffer.from(Buffer.from(text, "utf8").toString("base64"), "utf8");
      fs.writeFileSync(file, buf);
    },
    remove() {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {
        /* already gone */
      }
    },
  };
}

function makeWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: "#F7F8FA",
    title: "Dr Doom",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  win.once("ready-to-show", () => win.show());

  // Closing the window keeps Dr Doom in the tray so the wake word stays ready.
  win.on("close", (event) => {
    const settings = store?.data?.settings || {};
    if (lifecycle.hideOnClose({ settings, quitting })) {
      event.preventDefault();
      win.hide();
      if (!trayNoticeShown) {
        trayNoticeShown = true;
        try {
          new Notification({
            title: "Dr Doom is still running",
            body: "Victor keeps the wake word ready in the tray. Right-click the tray icon to quit.",
          }).show();
        } catch {
          /* a missing notification service must not stop the app */
        }
      }
    }
  });
  win.on("closed", () => {
    win = null;
  });

  if (isDev) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadURL("app://radha/index.html");
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
}

function showWindow() {
  if (!win || win.isDestroyed()) makeWindow();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

function alwaysListeningOn() {
  try {
    const userId = currentUserId();
    return !!(userId && store.profile(userId).prefs.alwaysListening);
  } catch {
    return false;
  }
}

function backgroundSettings() {
  if (!store.data.settings) store.data.settings = {};
  return lifecycle.backgroundState(store.data.settings, alwaysListeningOn());
}

/** Wake options from the user preferences. */
function wakeOptionsFromPrefs(prefs) {
  const p = prefs || {};
  return {
    sensitivity: p.wakeSensitivity ?? 0.6,
    deviceId: p.audioInputId || "",
    noiseSuppression: p.noiseSuppression !== false,
  };
}

/**
 * Keep the main-process wake service in step with Always Listening.
 * The service runs without the window, so the wake word works in the tray.
 */
function syncWakeService() {
  if (!wakeService) return;
  let prefs = {};
  let on = false;
  try {
    const userId = currentUserId();
    if (userId) {
      prefs = store.profile(userId).prefs || {};
      on = !!prefs.alwaysListening;
    }
  } catch {
    on = false;
  }
  if (!on) {
    void wakeService.stop();
    return;
  }
  const stateName = wakeService.status().state;
  if (stateName === "disabled" || stateName === "error") {
    void wakeService.start(wakeOptionsFromPrefs(prefs));
  } else {
    wakeService.configure({ sensitivity: prefs.wakeSensitivity ?? 0.6 });
  }
}

function applyLoginItem(on) {
  try {
    app.setLoginItemSettings({ openAtLogin: !!on });
    return true;
  } catch {
    return false;
  }
}

function trayImage() {
  try {
    const { createCanvas } = require("@napi-rs/canvas");
    const canvas = createCanvas(32, 32);
    const g = canvas.getContext("2d");
    g.fillStyle = "#EF862F";
    g.beginPath();
    g.roundRect(2, 2, 28, 28, 8);
    g.fill();
    g.fillStyle = "#FFFFFF";
    g.font = "bold 20px Segoe UI, Arial";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("V", 16, 17);
    return nativeImage.createFromBuffer(canvas.toBuffer("image/png"));
  } catch {
    return nativeImage.createEmpty();
  }
}

function makeTray() {
  try {
    if (tray) return;
    tray = new Tray(trayImage());
    tray.setToolTip("Dr Doom — Victor");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open Dr Doom", click: showWindow },
        {
          label: "Mute or unmute microphone",
          click: () => send({ type: "voice:mute-toggle", ts: new Date().toISOString() }),
        },
        {
          label: "Open Victor Voice Center",
          click: () => {
            showWindow();
            send({ type: "voice:open-center", ts: new Date().toISOString() });
          },
        },
        { type: "separator" },
        {
          label: "Quit Dr Doom",
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]),
    );
    tray.on("click", showWindow);
  } catch {
    tray = null;
  }
}

function currentUserId() {
  return store.data.sessionUserId;
}

function publicProfile(profile) {
  if (!profile) return profile;
  const prefs = { ...(profile.prefs || {}) };
  const rawKey = String(prefs.elevenLabsKey || "").trim();
  delete prefs.elevenLabsKey;
  let hasKey = false;
  let keyMask = "";
  try {
    const st = voice.keyStatus(store);
    hasKey = !!st.hasKey;
    keyMask = st.mask || "";
  } catch {
    hasKey = !!rawKey;
  }
  prefs.hasElevenLabsKey = hasKey;
  prefs.elevenKeyMask = keyMask;
  return { ...profile, prefs };
}

function bootstrap() {
  const user = store.currentUser();
  const userId = user ? user.id : null;
  const profile = userId ? publicProfile(store.profile(userId)) : null;
  return {
    user: auth.safeUser(user),
    profile,
    tasks: store.data.tasks.filter((t) => !userId || t.userId === userId),
    files: store.data.files.filter((f) => !userId || f.userId === userId),
    audit: store.data.audit.filter((a) => !userId || !a.userId || a.userId === userId),
    lounge: store.data.lounge,
    automation: automation.history(store, userId),
    usage: store.data.usage.filter((u) => !userId || !u.userId || u.userId === userId),
    lessons: store.data.lessons.filter((l) => !userId || l.userId === userId),
    feedback: (store.data.feedback || []).filter((f) => !userId || !f.userId || f.userId === userId),
    agents: AGENTS,
    version: app.getVersion(),
    platform: process.platform,
  };
}

function registerIpc() {
  ipcMain.handle("app:bootstrap", () => bootstrap());

  ipcMain.handle("auth:login", (_e, creds) => {
    const res = auth.login(store, creds || {});
    syncWakeService();
    return { ...res, data: bootstrap() };
  });
  ipcMain.handle("auth:register", (_e, creds) => {
    const res = auth.register(store, creds || {});
    syncWakeService();
    return { ...res, data: bootstrap() };
  });
  ipcMain.handle("auth:guest", () => {
    const res = auth.guest(store);
    syncWakeService();
    return { ...res, data: bootstrap() };
  });
  ipcMain.handle("auth:logout", () => {
    auth.logout(store);
    syncWakeService();
    return { ok: true, data: bootstrap() };
  });

  ipcMain.handle("profile:survey", (_e, survey) => {
    const userId = currentUserId();
    if (!userId) return { ok: false };
    const profile = store.profile(userId);
    profile.survey = { ...profile.survey, ...(survey || {}) };
    const s = profile.survey;
    if (s.callMe) profile.prefs.callMe = s.callMe;
    if (s.answerStyle) profile.prefs.responseStyle = s.answerStyle;
    if (s.language) profile.prefs.language = s.language;
    if (s.format) profile.prefs.defaultFormat = s.format;
    if (s.theme) profile.prefs.theme = s.theme;
    if (s.voiceId) profile.prefs.voiceId = s.voiceId;
    if (s.permissionLevel) profile.prefs.permissionLevel = s.permissionLevel;
    if (typeof s.remember === "boolean") profile.prefs.memory = s.remember;
    profile.survey.completedAt = new Date().toISOString();
    store.addAudit({ userId, action: "survey.completed", status: "ok" });
    store.save();
    syncWakeService();
    return { ok: true, data: bootstrap() };
  });

  ipcMain.handle("profile:prefs", (_e, patchIn) => {
    const userId = currentUserId();
    if (!userId) return { ok: false };
    const profile = store.profile(userId);
    const patch = { ...(patchIn || {}) };
    // The ElevenLabs key goes to the encrypted vault, never to radha-data.json
    // and never back to the window.
    if (Object.prototype.hasOwnProperty.call(patch, "elevenLabsKey")) {
      const raw = String(patch.elevenLabsKey || "").trim();
      if (raw) voice.setKey(store, raw);
      else voice.clearKey(store);
      delete patch.elevenLabsKey;
    }
    profile.prefs = { ...profile.prefs, ...patch };
    store.addAudit({ userId, action: "settings.updated", status: "ok", detail: Object.keys(patch).join(", ") });
    store.save();
    // Always Listening changes start or stop the main-process wake service.
    syncWakeService();
    return { ok: true, data: bootstrap() };
  });

  ipcMain.handle("files:pick", async () => {
    const res = await dialog.showOpenDialog(win, {
      title: "Add files for Victor",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "Documents and images", extensions: ["pdf", "docx", "txt", "md", "csv", "json", "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    if (res.canceled) return { ok: false, files: [] };
    const files = res.filePaths.map((p) => {
      let size = 0;
      try {
        size = fs.statSync(p).size;
      } catch {
        /* ignore */
      }
      return { name: path.basename(p), path: p, size };
    });
    return { ok: true, files };
  });

  ipcMain.handle("task:start", async (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const instruction = String(payload?.instruction || "").trim();
    if (!instruction) return { ok: false, error: "Type or say what you want Victor to do." };
    const user = store.currentUser();
    const task = {
      id: `t-${Date.now()}`,
      userId,
      userName: user?.name || "friend",
      instruction,
      files: Array.isArray(payload?.files) ? payload.files : [],
      status: "received",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      plan: null,
      outputs: [],
      verification: null,
      recovery: 0,
      cancelled: false,
    };
    store.data.tasks.unshift(task);
    store.addAudit({ userId, taskId: task.id, agentId: "coordinator", action: "task.created", status: "ok", detail: instruction.slice(0, 140) });
    store.save();
    send({ type: "task:created", task });
    runTask({ store, emit: send, task, userDir: userDir() }).catch((err) => {
      send({ type: "task:error", taskId: task.id, error: err.message });
    });
    return { ok: true, task };
  });

  ipcMain.handle("task:cancel", (_e, taskId) => {
    const task = store.data.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false };
    task.cancelled = true;
    if (["received", "planning", "running"].includes(task.status)) task.status = "cancelled";
    store.addAudit({ userId: currentUserId(), taskId, action: "task.cancelled", status: "ok" });
    store.save();
    send({ type: "task:update", task });
    send({ type: "task:done", task });
    return { ok: true, task };
  });

  ipcMain.handle("radha:reply", async (_e, text) => {
    const userId = currentUserId();
    if (!userId) {
      return {
        reply: "I cannot run that because you are not signed in. Sign in or choose Guest in the app, then ask again.",
        action: { type: "reason", reason: "no signed-in user" },
      };
    }
    // A clear "... on my phone" request goes to the paired Android device.
    const routed = deviceRoute.inferRoute(text);
    if (routed && gateway) {
      const paired = gateway.snapshot().devices.filter((d) => d.platform === "android");
      if (!paired.length) {
        return {
          reply: "No Android phone is paired with this PC yet. Open Devices and add your phone first.",
          action: { type: "device" },
        };
      }
      const target = paired.find((d) => d.online) || null;
      if (!target) {
        return { reply: `${paired[0].name} is offline. Connect the phone first.`, action: { type: "device" } };
      }
      // Sensitive and high-risk phone actions still need the user to allow
      // them on the phone. The PC waits for that decision and for the result.
      const cap = contracts.get(routed.capability);
      const risky = !!cap && (cap.risk === contracts.RISK.SENSITIVE || cap.risk === contracts.RISK.HIGH);
      const result = await gateway.runTask(target.id, {
        capability: routed.capability,
        parameters: routed.parameters,
        approved: risky,
        waitMs: risky ? 90000 : 15000,
      });
      const reply = deviceRoute.resultReply({
        capability: routed.capability,
        parameters: routed.parameters,
        result,
        deviceName: target.name,
      });
      store.addAudit({
        userId,
        action: "device.task.routed",
        status: result.ok ? "ok" : "error",
        detail: `${routed.capability} -> ${target.name}: ${result.status}`,
      });
      store.save();
      return { reply, action: { type: "device", deviceId: target.id, capability: routed.capability } };
    }
    const runId = `chat-${Date.now()}`;
    let sentAny = false;
    let res;
    try {
      res = await brain.reply(store, userId, text, {
        runId,
        onDelta: (delta) => {
          sentAny = true;
          send({ type: "chat:delta", delta, runId });
        },
        onReset: () => {
          sentAny = false;
          send({ type: "chat:reset", runId });
        },
      });
    } catch (err) {
      res = {
        reply: `The request failed in the engine. Reason: ${err instanceof Error ? err.message : String(err)}.`,
        action: { type: "reason", reason: "engine error" },
      };
    }
    if (sentAny) send({ type: "chat:reset", runId });
    store.save();
    return res;
  });

  ipcMain.handle("web:search", async (_e, query) => {
    const prefs = currentUserId() ? store.profile(currentUserId()).prefs : {};
    const res = await web.webSearch(query, 5, { searxngUrl: prefs.webSearxUrl || "" });
    if (res.ok) store.addUsage("search", res.results.length, { kind: "web", query });
    store.save();
    return res;
  });

  ipcMain.handle("web:research", async (_e, payload) => {
    const query = typeof payload === "string" ? payload : payload?.query;
    const prefs = currentUserId() ? store.profile(currentUserId()).prefs : {};
    const res = await web.research(query, { searxngUrl: prefs.webSearxUrl || "", limit: 5, read: 3 });
    if (res.ok) store.addUsage("search", res.sources?.length || 0, { kind: "research", query });
    store.save();
    return res;
  });

  ipcMain.handle("vision:look", async (_e, image) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const res = await visionai.explain(store, userId, { image });
    store.addAudit({ userId, action: "vision.look", status: res.ok ? "ok" : "error", detail: res.ok ? "picture explained" : res.reason });
    store.save();
    return res;
  });

  ipcMain.handle("voice:speak", async (_e, payload) => voice.speak(store, payload || {}));
  // Streaming ElevenLabs speech. Chunks reach the window through radha:event
  // so playback starts as soon as the first bytes arrive. The key stays here.
  ipcMain.handle("voice:speak-stream", async (_e, payload) => {
    const p = payload || {};
    const streamId = String(p.streamId || `sp-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
    return new Promise((resolve) => {
      let settled = false;
      let started = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const run = voice.streamSpeech(store, p, {
        onStart: (info) => {
          started = true;
          finish({ ok: true, streamId, ...info });
        },
        onChunk: (buf) => {
          send({ type: "voice:stream-chunk", streamId, audio: buf.toString("base64") });
        },
        onError: (err) => {
          if (!started) {
            finish({ ok: false, provider: "elevenlabs", streamId, reason: err.reason, error: err.message, status: err.status });
          } else {
            send({ type: "voice:stream-end", streamId, ok: false, reason: err.reason, error: err.message });
          }
        },
        onEnd: (res) => {
          if (!started) return;
          send({
            type: "voice:stream-end",
            streamId,
            ok: !!res.ok,
            reason: res.reason,
            error: res.error || res.message,
            bytes: res.bytes,
          });
        },
      });
      speechStreams.set(streamId, run);
      run.promise
        .finally(() => {
          speechStreams.delete(streamId);
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          if (!started) finish({ ok: false, provider: "elevenlabs", streamId, reason: "network", error: message });
          else send({ type: "voice:stream-end", streamId, ok: false, reason: "network", error: message });
        });
    });
  });
  ipcMain.handle("voice:speak-cancel", (_e, payload) => {
    const id = String(payload?.streamId || "");
    const run = speechStreams.get(id);
    if (!run) return { ok: true, cancelled: false };
    try {
      run.cancel();
    } catch {
      /* already gone */
    }
    speechStreams.delete(id);
    return { ok: true, cancelled: true };
  });
  ipcMain.handle("voice:eleven-status", async (_e, payload) => voice.elevenStatus(store, payload || {}));
  ipcMain.handle("voice:key-status", () => voice.keyStatus(store));
  ipcMain.handle("voice:key-set", (_e, payload) => {
    const userId = currentUserId();
    const res = voice.setKey(store, payload?.key);
    store.addAudit({ userId, action: "voice.key-updated", status: "ok", detail: res.hasKey ? "key saved in secure storage" : "key removed" });
    store.save();
    return res;
  });
  ipcMain.handle("voice:key-clear", () => {
    const userId = currentUserId();
    const res = voice.clearKey(store);
    store.addAudit({ userId, action: "voice.key-updated", status: "ok", detail: "key removed" });
    store.save();
    return res;
  });
  // Local speech-to-text. It returns text only. It never starts a chat reply.
  // An enrolled voice profile adds a speaker check when the user enabled it.
  ipcMain.handle("voice:transcribe", async (_e, payload) => {
    const p = payload || {};
    const res = await voice.transcribe(store, p);
    if (res && res.ok && res.text && p.verifySpeaker !== false) {
      try {
        const userId = currentUserId();
        const prefs = userId ? store.profile(userId).prefs : {};
        if (prefs.speakerRecognition !== false) {
          const profile = speakerVault().load();
          if (profile && Array.isArray(profile.embedding) && profile.embedding.length) {
            const check = speaker.verify(
              profile,
              p.audio,
              p.sampleRate || 16000,
              p.speakerSensitivity ?? prefs.speakerSensitivity ?? 0.5,
            );
            if (check && check.enrolled) {
              res.speaker = check;
              if (check.decision !== "match") {
                store.addAudit({
                  userId,
                  action: "voice.speaker-rejected",
                  status: "denied",
                  detail: `${check.decision} score ${check.score ?? "n/a"}`,
                });
                store.save();
              }
            }
          }
        }
      } catch {
        /* a failed voice check must not break speech recognition */
      }
    }
    return res;
  });
  ipcMain.handle("voice:speech-status", async () => voice.speechStatus());
  ipcMain.handle("voice:voices", async () => voice.listVoices(store));
  ipcMain.handle("voice:system-voices", async () => voice.systemVoices());

  // Audio intelligence: real local engine status, voice profile and checks.
  ipcMain.handle("voice:audio-status", () => {
    let stt = null;
    let wakeInfo = null;
    try {
      stt = voice.speechStatus();
    } catch {
      stt = null;
    }
    try {
      wakeInfo = wake.status();
    } catch {
      wakeInfo = null;
    }
    return {
      ok: true,
      vad: audioVad.status(),
      denoise: denoise.status(),
      speaker: speaker.status(speakerVault()),
      stt,
      wake: wakeInfo,
    };
  });
  ipcMain.handle("voice:speaker-enroll", (_e, payload) => {
    const p = payload || {};
    const samples = Array.isArray(p.samples) ? p.samples.filter((s) => typeof s === "string") : [];
    const result = speaker.enroll(samples, p.sampleRate || 16000);
    if (!result.ok) return result;
    try {
      const vault = speakerVault();
      vault.save({
        version: 1,
        engine: speaker.ENGINE,
        model: speaker.MODEL_ID,
        dim: result.dim,
        embedding: result.embedding,
        consistency: result.consistency,
        samples: result.samples,
        createdAt: new Date().toISOString(),
      });
      const userId = currentUserId();
      store.addAudit({ userId, action: "voice.profile-created", status: "ok", detail: `samples ${result.samples} consistency ${result.consistency}` });
      store.save();
      return { ok: true, status: speaker.status(vault), consistency: result.consistency, samples: result.samples };
    } catch (err) {
      return { ok: false, error: `The voice profile could not be saved: ${err instanceof Error ? err.message : String(err)}` };
    }
  });
  ipcMain.handle("voice:speaker-verify", (_e, payload) => {
    const p = payload || {};
    try {
      const profile = speakerVault().load();
      if (!profile || !Array.isArray(profile.embedding) || !profile.embedding.length) {
        return { ok: true, enrolled: false, decision: "skipped", score: null };
      }
      const userId = currentUserId();
      const prefs = userId ? store.profile(userId).prefs : {};
      return speaker.verify(profile, p.audio, p.sampleRate || 16000, p.speakerSensitivity ?? prefs.speakerSensitivity ?? 0.5);
    } catch (err) {
      return { ok: false, enrolled: false, decision: "skipped", error: `Voice check failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  });
  ipcMain.handle("voice:speaker-delete", () => {
    try {
      speakerVault().remove();
      const userId = currentUserId();
      store.addAudit({ userId, action: "voice.profile-deleted", status: "ok" });
      store.save();
      return { ok: true, status: speaker.status(speakerVault()) };
    } catch (err) {
      return { ok: false, error: `The voice profile could not be deleted: ${err instanceof Error ? err.message : String(err)}` };
    }
  });
  ipcMain.handle("voice:audio-analyze", (_e, payload) => {
    const p = payload || {};
    return audioVad.analyzeBase64(p.audio, p.sampleRate || 16000);
  });

  ipcMain.handle("desktop:action", async (_e, payload) => {
    const userId = currentUserId();
    const action = payload?.action;
    if (!payload?.approved) {
      store.addAudit({ userId, action: "permission.denied", status: "denied", detail: action?.type || "unknown" });
      store.save();
      return { ok: false, error: "Approval is needed for this action." };
    }
    const result = desktop.run(shell, action);
    store.addAudit({
      userId,
      action: `desktop.${action?.type}`,
      status: result.ok ? "ok" : "error",
      detail: result.ok ? result.detail : result.error,
    });
    store.save();
    return result;
  });

  ipcMain.handle("desktop:allowed-apps", () => desktop.ALLOWED_APPS);

  // A pointing finger moves the real Windows arrow. These calls are short and
  // run many times a second, so moves are fire-and-forget.
  ipcMain.on("pointer:move", (_e, point) => {
    pointer.move(point?.x, point?.y);
  });
  ipcMain.handle("pointer:down", (_e, button) => pointer.down(button));
  ipcMain.handle("pointer:up", (_e, button) => pointer.up(button));
  // A stuck button is worse than a lost click: this one always works.
  ipcMain.handle("pointer:release-all", () => pointer.releaseAll());
  ipcMain.handle("pointer:click", () => pointer.click());
  ipcMain.handle("pointer:double", () => pointer.doubleClick());
  ipcMain.handle("pointer:right", () => pointer.rightClick());
  ipcMain.handle("pointer:wheel", (_e, delta) => pointer.wheel(delta));
  ipcMain.handle("pointer:move-by", (_e, step) => pointer.moveBy(step?.dx, step?.dy));
  ipcMain.handle("pointer:info", () => ({ ...pointer.info(), cursor: screen.getCursorScreenPoint(), displays: screen.getAllDisplays().length }));
  ipcMain.handle("pointer:stop", () => {
    pointer.stop();
    return { ok: true };
  });

  ipcMain.handle("auto:skills", () => ({ ok: true, skills: skills.list() }));
  ipcMain.handle("auto:check", async () => ({ ok: true, system: await skills.checkSystem() }));
  ipcMain.handle("auto:history", () => ({ ok: true, rows: automation.history(store, currentUserId()) }));
  ipcMain.handle("auto:waiting", () => ({ ok: true, rows: automation.waiting() }));

  ipcMain.handle("auto:run", async (_e, text) => {
    const userId = currentUserId();
    if (!userId) {
      return { ok: false, status: "failed", reply: "I cannot run that because you are not signed in. Sign in or choose Guest in the app, then ask again." };
    }
    const clean = String(text || "").trim();
    if (!clean) return { ok: false, status: "failed", reply: "Say what you want me to do." };
    const result = await automation.handle(store, userId, clean);
    automation.logLine(store, userId, `${clean} -> ${result.status} ${result.skill || ""}`);
    store.save();
    return { ok: result.status === "done", ...result };
  });

  ipcMain.handle("auto:approve", async (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, status: "failed", reply: "Please sign in first." };
    const result = await automation.approve(store, userId, payload?.id, payload?.word);
    store.save();
    return { ok: result.status === "done", ...result };
  });

  ipcMain.handle("auto:deny", (_e, payload) => {
    const result = automation.deny(payload?.id);
    store.addAudit({ userId: currentUserId(), action: "skill.denied", status: "denied", detail: payload?.id || "" });
    store.save();
    return { ok: true, ...result };
  });

  ipcMain.handle("auto:stop", () => {
    automation.stopAll();
    return { ok: true };
  });

  // Universal command engine: the window asks what a sentence means before it runs.
  ipcMain.handle("commands:preview", (_e, text) => commands.preview(text));
  ipcMain.handle("commands:run", async (_e, text) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, status: "failed", reply: "Please sign in first." };
    const result = await commands.run(store, userId, String(text || ""));
    automation.logLine(store, userId, `${String(text || "").slice(0, 120)} -> ${result.status}`);
    store.save();
    return { ok: result.status === "done", ...result };
  });
  ipcMain.handle("commands:library", async () => commands.library());
  ipcMain.handle("commands:reminders", () => ({ ok: true, rows: commands.reminders(store, currentUserId()) }));
  ipcMain.handle("commands:reminders-today", () => ({ ok: true, rows: commands.dueReminders(store) }));

  // Learning from user corrections. A suggestion is saved only after the user confirms it.
  ipcMain.handle("quality:feedback", (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const text = String(payload?.text || "").trim();
    if (!text) return { ok: false, error: "Say what was wrong or what you prefer." };
    const taskId = payload?.taskId ? String(payload.taskId) : "";
    const proposal = quality.proposePreference(text, taskId ? `task ${taskId}` : "user correction");
    const item = {
      id: `fb-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      userId,
      taskId,
      text,
      ...proposal,
      createdAt: new Date().toISOString(),
    };
    store.data.feedback = [item, ...(store.data.feedback || [])].slice(0, 300);
    store.addAudit({ userId, taskId: taskId || undefined, action: "feedback.received", status: "ok", detail: item.proposal.slice(0, 120) });
    store.save();
    return { ok: true, item };
  });

  ipcMain.handle("quality:feedback-confirm", (_e, payload) => {
    const userId = currentUserId();
    const rows = store.data.feedback || [];
    const row = rows.find((r) => r.id === payload?.id && (!r.userId || r.userId === userId));
    if (!row) return { ok: false, error: "That suggestion was not found." };
    row.status = payload?.accept ? (payload?.remember === false ? "task-only" : "confirmed") : "dismissed";
    row.decidedAt = new Date().toISOString();
    store.addAudit({ userId, taskId: row.taskId || undefined, action: `feedback.${row.status}`, status: "ok", detail: row.proposal.slice(0, 120) });
    store.save();
    return { ok: true, item: row };
  });

  ipcMain.handle("quality:feedback-delete", (_e, id) => {
    const userId = currentUserId();
    const before = store.data.feedback || [];
    store.data.feedback = before.filter((r) => !(r.id === id && (!r.userId || r.userId === userId)));
    if (store.data.feedback.length !== before.length) {
      store.addAudit({ userId, action: "feedback.deleted", status: "ok" });
      store.save();
    }
    return { ok: true };
  });

  ipcMain.handle("files:reveal", (_e, filePath) => {
    const file = store.data.files.find((f) => f.path === filePath);
    if (!file) return { ok: false };
    if (fs.existsSync(file.path)) shell.showItemInFolder(file.path);
    return { ok: true };
  });

  ipcMain.handle("files:open", async (_e, filePath) => {
    const file = store.data.files.find((f) => f.path === filePath);
    if (!file || !fs.existsSync(file.path)) return { ok: false, error: "File not found." };
    const err = await shell.openPath(file.path);
    return err ? { ok: false, error: err } : { ok: true };
  });

  // Wake word: local keyword spotting on streamed 16 kHz PCM.
  ipcMain.handle("voice:wake-status", () => wake.status());
  ipcMain.handle("voice:wake-start", (_e, payload) => wake.begin(payload || {}));
  ipcMain.handle("voice:wake-stop", () => wake.end());
  ipcMain.handle("voice:wake-reset", () => {
    wake.reset();
    return { ok: true };
  });
  ipcMain.on("voice:wake-chunk", (_e, audio) => {
    if (!audio) return;
    try {
      const hit = wake.feedBase64(audio);
      if (hit) send({ type: "voice:wake", keyword: hit });
    } catch {
      /* one bad audio chunk must not stop the app */
    }
  });

  // Persistent wake service owned by the main process. The window only asks
  // for status and hands microphone standby back after each conversation turn.
  const idleWakeService = () => ({ owned: true, state: "disabled", enabled: false, micHeld: false, keyword: "", error: "" });
  ipcMain.handle("voice:wake-service-status", () => (wakeService ? wakeService.status() : idleWakeService()));
  ipcMain.handle("voice:wake-service-start", async (_e, payload) => {
    if (!wakeService) return idleWakeService();
    const prefs = currentUserId() ? store.profile(currentUserId()).prefs || {} : {};
    return wakeService.start({ ...wakeOptionsFromPrefs(prefs), ...(payload || {}) });
  });
  ipcMain.handle("voice:wake-service-resume", async (_e, payload) => {
    if (!wakeService) return idleWakeService();
    const prefs = currentUserId() ? store.profile(currentUserId()).prefs || {} : {};
    return wakeService.resume({ ...wakeOptionsFromPrefs(prefs), ...(payload || {}) });
  });
  ipcMain.handle("voice:wake-service-pause", async () => (wakeService ? wakeService.pause() : idleWakeService()));
  ipcMain.handle("voice:wake-service-stop", async () => (wakeService ? wakeService.stop() : idleWakeService()));

  // Conversation models: local Ollama or llama.cpp, and any OpenAI-compatible API.
  ipcMain.handle("llm:status", async () => llm.status(store, currentUserId()));
  ipcMain.handle("llm:models", async () => llm.detect(true));
  ipcMain.handle("llm:health", async () => llm.health(store, currentUserId()));
  ipcMain.handle("llm:warmup", async (_e, payload) => {
    const res = await llm.warmupModel(store, currentUserId(), payload || {});
    store.addAudit({ userId: currentUserId(), action: "llm.warmup", status: res.ok ? "ok" : "error", detail: res.ok ? `${res.model}: ${res.ms} ms` : String(res.error || "").slice(0, 140) });
    store.save();
    return res;
  });
  ipcMain.handle("llm:cancel", () => {
    const res = llm.cancel();
    send({ type: "chat:reset" });
    return res;
  });

  // Authorised contacts for WhatsApp drafts and chat opening.
  ipcMain.handle("contacts:list", () => ({ ok: true, contacts: currentUserId() ? comms.getContacts(store, currentUserId()) : [] }));
  ipcMain.handle("contacts:add", (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const res = comms.addContact(store, userId, payload || {});
    if (res.ok) store.addAudit({ userId, action: "contacts.added", status: "ok", detail: `${res.contact.name} (+${res.contact.phone})` });
    store.save();
    return res;
  });
  ipcMain.handle("contacts:remove", (_e, id) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const res = comms.removeContact(store, userId, String(id || ""));
    if (res.removed) store.addAudit({ userId, action: "contacts.removed", status: "ok" });
    store.save();
    return res;
  });

  // File Intelligence: approved folders, drives, index, search and read.
  ipcMain.handle("files:status", () => (currentUserId() ? files.indexStatus(store, currentUserId()) : { ok: false, error: "Please sign in first." }));
  ipcMain.handle("files:drives", async () => {
    const list = await files.listDrives();
    const approved = currentUserId() ? files.approvedRoots(store, currentUserId()).map((r) => r.path.toLowerCase()) : [];
    return { ok: true, drives: list.map((d) => ({ ...d, approved: approved.includes(String(d.path).toLowerCase()) })) };
  });
  ipcMain.handle("files:pick-folder", async () => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const res = await dialog.showOpenDialog(win, {
      title: "Approve a folder for Victor",
      properties: ["openDirectory"],
    });
    if (res.canceled || !res.filePaths?.length) return { ok: false, canceled: true };
    const out = files.approveFolder(store, userId, res.filePaths[0]);
    if (out.ok) {
      store.addAudit({ userId, action: "files.folder-approved", status: "ok", detail: res.filePaths[0] });
      store.save();
      setTimeout(() => { files.rebuildIndex(store, userId, { content: true }).catch(() => {}); }, 100);
    }
    return out;
  });
  ipcMain.handle("files:approve", (_e, folderPath) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const out = files.approveFolder(store, userId, folderPath);
    if (out.ok) {
      store.addAudit({ userId, action: "files.folder-approved", status: "ok", detail: String(folderPath) });
      store.save();
      setTimeout(() => { files.rebuildIndex(store, userId, { content: true }).catch(() => {}); }, 100);
    }
    return out;
  });
  ipcMain.handle("files:remove-approved", (_e, folderPath) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const out = files.removeApproved(store, userId, String(folderPath || ""));
    store.addAudit({ userId, action: "files.folder-removed", status: "ok", detail: String(folderPath || "") });
    store.save();
    return out;
  });
  ipcMain.handle("files:rebuild-index", async (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const index = await files.rebuildIndex(store, userId, { content: payload?.content !== false });
    return files.indexStatus(store, userId);
  });
  ipcMain.handle("files:search", async (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const res = await files.search(store, userId, payload?.query || "", payload || {});
    if (res.files?.length) state.setFiles(userId, res.files, payload?.query || "");
    return res;
  });
  ipcMain.handle("files:read", async (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const res = await files.readFile(store, userId, payload?.path || "", { maxChars: payload?.maxChars });
    if (res.ok) state.setDoc(userId, res);
    store.save();
    return res;
  });
  ipcMain.handle("files:open-path", async (_e, filePath) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const checked = files.checkPath(store, userId, filePath);
    if (!checked.ok) return checked;
    const err = await shell.openPath(checked.path);
    if (!err) state.setFiles(userId, [{ path: checked.path, name: path.basename(checked.path) }], "open");
    return err ? { ok: false, error: err } : { ok: true, path: checked.path };
  });
  ipcMain.handle("text:active-window", () => textEngine.activeWindow());

  // Approved memory, writing samples and conversation history.
  ipcMain.handle("memory:get", () => memory.list(store, currentUserId()));
  ipcMain.handle("memory:add", (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const item = memory.add(store, userId, payload || {});
    if (item && item.ok === false) return item;
    store.addAudit({ userId, action: "memory.added", status: "ok", detail: String(item.text || "").slice(0, 120) });
    store.save();
    return { ok: true, item, memory: memory.list(store, userId) };
  });
  ipcMain.handle("memory:remove", (_e, id) => {
    const userId = currentUserId();
    if (!userId) return { ok: false };
    const removed = memory.remove(store, userId, String(id || ""));
    if (removed) store.addAudit({ userId, action: "memory.removed", status: "ok" });
    return { ok: removed, memory: memory.list(store, userId) };
  });
  ipcMain.handle("memory:clear", () => {
    const userId = currentUserId();
    if (!userId) return { ok: false };
    memory.clear(store, userId);
    store.addAudit({ userId, action: "memory.cleared", status: "ok" });
    return { ok: true, memory: memory.list(store, userId) };
  });
  ipcMain.handle("memory:add-sample", (_e, text) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const res = memory.addSample(store, userId, text);
    if (!res.ok) return res;
    store.addAudit({ userId, action: "memory.sample-added", status: "ok" });
    return { ok: true, memory: memory.list(store, userId) };
  });
  ipcMain.handle("conversation:clear", () => {
    const userId = currentUserId();
    if (!userId) return { ok: false };
    conversation.clear(store, userId);
    store.addAudit({ userId, action: "conversation.cleared", status: "ok" });
    return { ok: true };
  });

  ipcMain.handle("integrations:list", () => integrations.list());

  // Windows background lifecycle: startup and tray.
  ipcMain.handle("background:get", () => ({ ok: true, settings: backgroundSettings() }));
  ipcMain.handle("background:set", (_e, patch) => {
    const next = { ...backgroundSettings(), ...(patch || {}) };
    if (!store.data.settings) store.data.settings = {};
    store.data.settings.startWithWindows = !!next.startWithWindows;
    store.data.settings.closeToTray = next.closeToTray !== false;
    const startupApplied = applyLoginItem(store.data.settings.startWithWindows);
    const warning = lifecycle.closeWarning({
      settings: store.data.settings,
      alwaysListening: alwaysListeningOn(),
    });
    store.addAudit({
      userId: currentUserId(),
      action: "background.updated",
      status: "ok",
      detail: `startup=${store.data.settings.startWithWindows}; tray=${store.data.settings.closeToTray}`,
    });
    store.save();
    return { ok: true, settings: backgroundSettings(), startupApplied, warning };
  });

  // Paired Android devices and the encrypted Device Gateway.
  ipcMain.handle("devices:status", () =>
    gateway
      ? gateway.snapshot()
      : { ok: false, error: "The device gateway is not ready.", devices: [], tasks: [], invites: [], onlineCount: 0, gateway: { running: false, port: 0, addresses: [], host: "", error: "" } },
  );
  ipcMain.handle("devices:invite", () => (gateway ? gateway.createInvite() : { ok: false, error: "The device gateway is not ready." }));
  ipcMain.handle("devices:cancel-invite", () => (gateway ? gateway.cancelInvites() : { ok: true }));
  ipcMain.handle("devices:disconnect", (_e, id) => (gateway ? gateway.disconnect(String(id || "")) : { ok: false }));
  ipcMain.handle("devices:revoke", (_e, id) => {
    if (!gateway) return { ok: false };
    const res = gateway.revoke(String(id || ""));
    store.save();
    return res;
  });
  ipcMain.handle("devices:send-task", async (_e, payload) => {
    if (!gateway) return { ok: false, status: "failed", detail: "The device gateway is not ready." };
    const p = payload || {};
    const waitMs = Math.min(30000, Math.max(3000, Number(p.waitMs) || 15000));
    return gateway.runTask(String(p.deviceId || ""), {
      capability: String(p.capability || ""),
      parameters: p.parameters || {},
      waitMs,
      approved: p.approved === true,
    });
  });
  ipcMain.handle("devices:approve", async (_e, payload) => {
    if (!gateway) return { ok: false, error: "The device gateway is not ready." };
    const p = payload || {};
    const res = await gateway.resolveApproval(String(p.approvalId || ""), p.allow === true);
    store.save();
    return res;
  });

  // Email contacts and composer (Victor 4.1).
  ipcMain.handle("email:contacts", () => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    return { ok: true, contacts: emailContacts.list(store, userId).map(emailContacts.publicContact) };
  });
  ipcMain.handle("email:contact-add", (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const res = emailContacts.add(store, userId, payload || {});
    if (res.ok) store.save();
    return res;
  });
  ipcMain.handle("email:compose", async (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    return emailComposer.compose(store, userId, payload || {});
  });
  ipcMain.handle("email:send", async (_e, payload) => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    const res = await emailProviders.send(store, userId, payload?.draft, { approved: payload?.approved === true });
    store.save();
    return res;
  });
  ipcMain.handle("email:status", () => {
    const userId = currentUserId();
    if (!userId) return { ok: false, error: "Please sign in first." };
    return emailProviders.status(store, userId);
  });

  // Self-recovery and health (Victor 4.1).
  ipcMain.handle("recovery:health", async () => (healthMonitor ? healthMonitor.snapshot() : { ok: false, state: "not-registered", components: [] }));
  ipcMain.handle("recovery:diagnostics", () => (diagnostics ? { ok: true, rows: diagnostics.list(), summary: diagnostics.summary() } : { ok: false, rows: [], summary: null }));
  ipcMain.handle("recovery:run", async (_e, payload) => {
    if (!recoveryExecutor) return { ok: false, error: "Recovery is not ready." };
    const res = await recoveryExecutor.recover(String(payload?.error || ""), { verify: payload?.verify });
    store.save();
    return res;
  });

  ipcMain.handle("window:minimize", () => win?.minimize());
  ipcMain.handle("window:maximize", () => (win?.isMaximized() ? win.unmaximize() : win?.maximize()));
  ipcMain.handle("window:close", () => win?.close());
  ipcMain.handle("app:open-external", (_e, url) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
}

function taskFor(userId, payload) {
  const instruction = String(payload?.instruction || "").trim();
  if (!instruction) return { ok: false, error: "Type or say what you want Victor to do." };
  const user = store.data.users.find((u) => u.id === userId) || null;
  const task = {
    id: `t-${Date.now()}`,
    userId,
    userName: user?.name || "friend",
    instruction,
    files: Array.isArray(payload?.files) ? payload.files : [],
    status: "received",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    plan: null,
    outputs: [],
    verification: null,
    recovery: 0,
    cancelled: false,
  };
  store.data.tasks.unshift(task);
  store.addAudit({ userId, taskId: task.id, agentId: "coordinator", action: "task.created", status: "ok", detail: instruction.slice(0, 140) });
  store.save();
  send({ type: "task:created", task });
  runTask({ store, emit: send, task, userDir: userDir() }).catch((err) => {
    send({ type: "task:error", taskId: task.id, error: err.message });
  });
  return { ok: true, task };
}

function startLocalServer() {
  try {
    apiServer = createServer(
      {
        version: () => app.getVersion(),
        state: () => bootstrap(),
        userId: () => currentUserId(),
        chat: (userId, text) => brain.reply(store, userId, text),
        startTask: (userId, payload) => taskFor(userId, payload),
        speak: (text, voiceId) => voice.speak(store, { text, voiceId }),
        gesture: (event) => send({ type: "vision:gesture", ...event }),
        skills: () => skills.list(),
        check: () => skills.checkSystem(),
        command: async (userId, text) => {
          const result = await automation.handle(store, userId, text);
          automation.logLine(store, userId, `${text} -> ${result.status} ${result.skill || ""}`);
          store.save();
          return result;
        },
      },
      LOCAL_API_PORT,
    );
  } catch {
    apiServer = null;
  }
}

app.whenReady().then(() => {
  // A second instance must not start the store, the tray or a voice worker.
  if (!primaryInstance) return;
  store = new Store(userDir());
  // Encrypt the ElevenLabs key with Windows and move any old saved key out of the data file.
  try {
    voice.voiceKey.setDir(userDir());
    voice.migrateLegacyKey(store);
  } catch {
    /* a key problem must not stop the app */
  }
  automation.setEmitter(send);
  automation.restore(store);
  if (!store.data.settings) store.data.settings = {};
  if (store.data.settings.startWithWindows) applyLoginItem(true);
  // Secure gateway for the paired Android companion. It is separate from the
  // loopback-only local API and accepts only the signed device protocol.
  gateway = createGateway({
    store,
    userDir: userDir(),
    emit: send,
    log: (line) => console.log(`[devices] ${line}`),
    executeLocal: createLocalExecutor({ apps, brain, files, store, userId: currentUserId, version: app.getVersion() }),
    // Only safe preferences and approved memory facts go to the phone.
    syncData: () => {
      const uid = currentUserId();
      if (!uid) return { prefs: {}, memory: [] };
      const prefs = store.profile(uid).prefs || {};
      const facts = memory.list(store, uid)?.facts || [];
      return {
        prefs: { callMe: prefs.callMe || "", responseStyle: prefs.responseStyle || "", language: prefs.language || "" },
        memory: facts.map((f) => ({ id: f.id, text: f.text, kind: f.kind })),
      };
    },
  });
  gateway.start().catch(() => undefined);

  // Self-recovery and health monitoring for the Victor services.
  try {
    diagnostics = createDiagnostics();
    recoveryMemory = createRecoveryMemory({ file: path.join(userDir(), "victor-recovery-recipes.json") });
    healthMonitor = createHealthMonitor();
    healthMonitor.register("wake", { title: "Wake word", critical: true, probe: () => ({ ok: wake.status().ok !== false, detail: wake.status().state || wake.status().reason || "ready" }) });
    healthMonitor.register("gateway", { title: "Device gateway", probe: () => ({ ok: !!gateway, detail: gateway ? "ready" : "not ready" }) });
    healthMonitor.register("microphone", { title: "Microphone", critical: true, probe: () => ({ ok: !!wakeWorker, detail: wakeWorker ? "worker ready" : "worker missing" }) });
    healthMonitor.register("pointer", { title: "Screen pointer", probe: () => ({ ok: !!pointer, detail: pointer ? "ready" : "not ready" }) });
    healthMonitor.register("llm", { title: "Language model", probe: async () => ({ ok: true, detail: "checked on demand" }) });
    healthMonitor.register("email", { title: "Email provider", probe: () => ({ ok: true, detail: "checked on demand" }) });
    healthMonitor.register("screen-reading", { title: "Screen reading", probe: () => ({ ok: true, detail: "ready" }) });
    recoveryExecutor = createRecoveryExecutor({
      diagnostics,
      memory: recoveryMemory,
      handlers: {
        "check-model-files": () => ({ ok: wake.diagnostics().ok, detail: wake.diagnostics().error || "model files present" }),
        "restart-wake": () => wake.begin({}),
        "verify-wake": () => ({ ok: wake.status().ok !== false, detail: wake.status().state || wake.status().reason || "ready" }),
        "reconnect-device": () => ({ ok: !!gateway, detail: gateway ? "gateway ready" : "gateway missing" }),
        "verify-device": () => ({ ok: !!gateway, detail: gateway ? "gateway ready" : "gateway missing" }),
        "restart-microphone": () => ({ ok: !!wakeWorker, detail: wakeWorker ? "worker ready" : "worker missing" }),
      },
    });
  } catch {
    /* recovery must not stop the app */
  }

  // Emergency stop from anywhere on Windows: release the mouse at once, then
  // tell the window to halt both engines. The pointer acts on other apps, so
  // this key must work while Victor is not the front window.
  const stopKey = "Control+Alt+X";
  try {
    const ok = globalShortcut.register(stopKey, () => {
      pointer.releaseAll();
      send({ type: "handsfree:stop", reason: "keyboard", ts: new Date().toISOString() });
    });
    if (!ok) console.warn(`Emergency stop key ${stopKey} is used by another app.`);
  } catch {
    /* A missing shortcut must not stop the app. */
  }

  // Emergency mute from anywhere on Windows: the window stops the microphone
  // and Victor stops speaking. The window shows the real state.
  const muteKey = "Control+Alt+M";
  try {
    const ok = globalShortcut.register(muteKey, () => {
      send({ type: "voice:mute-toggle", ts: new Date().toISOString() });
    });
    if (!ok) console.warn(`Mute key ${muteKey} is used by another app.`);
  } catch {
    /* A missing shortcut must not stop the app. */
  }

  // Serve the built UI from app:// so fetch works for the camera model files.
  // The security policy is set here, in one place, so the camera model can
  // always compile its WebAssembly in the packaged app.
  const CSP = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' data: blob: http://127.0.0.1:* ws://127.0.0.1:* https://api.elevenlabs.io https://*.elevenlabs.io",
    "frame-src 'self'",
  ].join("; ");

  protocol.handle("app", async (request) => {
    const url = new URL(request.url);
    const root = path.join(__dirname, "..", "dist");
    // The hidden wake worker page and its script live in electron/audio.
    const workerName = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const workerFiles = {
      "__wake-worker.html": [path.join(__dirname, "audio", "wake-worker.html"), "text/html"],
      "__wake-worker.js": [path.join(__dirname, "audio", "wake-worker.js"), "text/javascript"],
    };
    if (workerFiles[workerName]) {
      const [workerPath, workerType] = workerFiles[workerName];
      const res = await net.fetch(pathToFileURL(workerPath).toString());
      const headers = new Headers(res.headers);
      headers.set("Content-Security-Policy", CSP);
      headers.set("Content-Type", workerType);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
    const rel = workerName || "index.html";
    const target = path.normalize(path.join(root, rel));
    if (!target.startsWith(root)) return new Response("Not found", { status: 404 });
    const res = await net.fetch(pathToFileURL(target).toString());
    const headers = new Headers(res.headers);
    headers.set("Content-Security-Policy", CSP);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  });

  // The camera is allowed only after Electron asks the user.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === "media" || permission === "clipboard-sanitized-write");
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "media");

  // A task cannot keep running after the app closed. Mark it clearly and keep its finished steps.
  let interrupted = false;
  store.data.tasks.forEach((task) => {
    if (["received", "planning", "running"].includes(task.status)) {
      task.status = "failed";
      task.error = "Victor closed before this task finished. Finished steps and files are saved.";
      task.completedAt = new Date().toISOString();
      interrupted = true;
    }
  });
  if (interrupted) store.save();
  // Persistent wake-word service: the main process owns the microphone worker,
  // so the wake word keeps working when the window is hidden in the tray.
  const wakeWorker = createWorkerHost({
    onChunk: (audio) => wakeService?.feed(audio),
    onError: (message) => wakeService?.workerFailed(message),
  });
  wakeService = wakeServiceCore.createWakeService({
    engine: wake,
    worker: wakeWorker,
    onChange: (status) => send({ type: "voice:wake-service", ...status }),
    onWake: (keyword) => send({ type: "voice:wake", keyword }),
    onError: (message) => send({ type: "voice:wake-service-error", error: message }),
  });
  registerIpc();
  startLocalServer();
  makeWindow();
  makeTray();
  // Start listening when Always Listening was left on and a user is signed in.
  syncWakeService();
  // Warm the Start-menu list in the background, so the first "open X" is fast.
  setTimeout(() => {
    apps.installed().catch(() => undefined);
  }, 1500);
  // Refresh the file index in the background after start, never blocking the UI.
  setTimeout(() => {
    const userId = currentUserId();
    if (userId) files.rebuildIndex(store, userId, { content: true }).catch(() => undefined);
  }, 4000);

  // Reminders are saved on disk. This tick announces the ones that are due
  // while the app is open, and writes the announced flag.
  setInterval(() => {
    try {
      const due = commands.dueReminders(store);
      if (!due.length) return;
      store.save();
      due.forEach((row) => {
        send({ type: "reminder:due", reminder: row });
        try {
          new Notification({ title: "Victor reminder", body: row.text }).show();
        } catch {
          /* A missing notification service must not stop the app. */
        }
      });
    } catch {
      /* ignore a broken reminder */
    }
  }, 30000);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) makeWindow();
  });
});

app.on("window-all-closed", () => {
  const settings = store?.data?.settings || {};
  if (lifecycle.quitOnAllClosed({ platform: process.platform, settings })) app.quit();
});

app.on("before-quit", () => {
  quitting = true;
  try {
    globalShortcut.unregisterAll();
  } catch {
    /* ignore */
  }
  try {
    store?.save();
  } catch {
    /* ignore */
  }
  // Stop the OCR worker, the automation queue and helper windows.
  ocr.stopWorker();
  automation.stopAll();
  browser.close();
  pointer.stop();
  wake.end();
  try {
    void wakeService?.stop();
  } catch {
    /* ignore */
  }
  wakeService = null;
  for (const run of speechStreams.values()) {
    try {
      run.cancel();
    } catch {
      /* already finished */
    }
  }
  speechStreams.clear();
  try {
    tray?.destroy();
    tray = null;
  } catch {
    /* ignore */
  }
  try {
    apiServer?.close();
  } catch {
    /* ignore */
  }
  try {
    gateway?.stop();
    gateway = null;
  } catch {
    /* ignore */
  }
});
