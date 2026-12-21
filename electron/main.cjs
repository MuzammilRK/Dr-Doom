const { app, BrowserWindow, ipcMain, dialog, shell, protocol, session, net, screen, globalShortcut, Notification } = require("electron");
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
const browser = require("./browser.cjs");
const commands = require("./commands.cjs");
const quality = require("./quality.cjs");
const pointer = require("./pointer.cjs");
const { createServer } = require("./server.cjs");
const { LOCAL_API_PORT } = require("./config.cjs");

let win = null;
let store = null;
let apiServer = null;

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

function currentUserId() {
  return store.data.sessionUserId;
}

function bootstrap() {
  const user = store.currentUser();
  const userId = user ? user.id : null;
  const profile = userId ? store.profile(userId) : null;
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

  ipcMain.handle("auth:login", (_e, creds) => ({ ...auth.login(store, creds || {}), data: bootstrap() }));
  ipcMain.handle("auth:register", (_e, creds) => ({ ...auth.register(store, creds || {}), data: bootstrap() }));
  ipcMain.handle("auth:guest", () => ({ ...auth.guest(store), data: bootstrap() }));
  ipcMain.handle("auth:logout", () => {
    auth.logout(store);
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
    return { ok: true, data: bootstrap() };
  });

  ipcMain.handle("profile:prefs", (_e, patch) => {
    const userId = currentUserId();
    if (!userId) return { ok: false };
    const profile = store.profile(userId);
    profile.prefs = { ...profile.prefs, ...(patch || {}) };
    store.addAudit({ userId, action: "settings.updated", status: "ok", detail: Object.keys(patch || {}).join(", ") });
    store.save();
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
    if (!userId) return { reply: "Please sign in first." };
    const res = await brain.reply(store, userId, text);
    store.save();
    return res;
  });

  ipcMain.handle("web:search", async (_e, query) => {
    const res = await web.webSearch(query);
    if (res.ok) store.addUsage("search", res.results.length, { kind: "web", query });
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
  // Local speech-to-text. It returns text only. It never starts a chat reply.
  ipcMain.handle("voice:transcribe", async (_e, payload) => voice.transcribe(store, payload || {}));
  ipcMain.handle("voice:speech-status", async () => voice.speechStatus());
  ipcMain.handle("voice:voices", async () => voice.listVoices(store));
  ipcMain.handle("voice:system-voices", async () => voice.systemVoices());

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
    if (!userId) return { ok: false, status: "failed", reply: "Please sign in first." };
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
  store = new Store(userDir());
  automation.setEmitter(send);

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
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "") || "index.html";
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
  registerIpc();
  startLocalServer();
  makeWindow();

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
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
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
  try {
    apiServer?.close();
  } catch {
    /* ignore */
  }
});
