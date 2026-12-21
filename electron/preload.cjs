const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("radha", {
  bootstrap: () => ipcRenderer.invoke("app:bootstrap"),

  login: (creds) => ipcRenderer.invoke("auth:login", creds),
  register: (creds) => ipcRenderer.invoke("auth:register", creds),
  guest: () => ipcRenderer.invoke("auth:guest"),
  logout: () => ipcRenderer.invoke("auth:logout"),

  saveSurvey: (survey) => ipcRenderer.invoke("profile:survey", survey),
  savePrefs: (patch) => ipcRenderer.invoke("profile:prefs", patch),

  pickFiles: () => ipcRenderer.invoke("files:pick"),
  startTask: (payload) => ipcRenderer.invoke("task:start", payload),
  cancelTask: (taskId) => ipcRenderer.invoke("task:cancel", taskId),
  reply: (text) => ipcRenderer.invoke("radha:reply", text),
  lookAt: (image) => ipcRenderer.invoke("vision:look", image),

  autoSkills: () => ipcRenderer.invoke("auto:skills"),
  autoCheck: () => ipcRenderer.invoke("auto:check"),
  autoRun: (text) => ipcRenderer.invoke("auto:run", text),
  autoApprove: (payload) => ipcRenderer.invoke("auto:approve", payload),
  autoDeny: (id) => ipcRenderer.invoke("auto:deny", { id }),
  autoHistory: () => ipcRenderer.invoke("auto:history"),
  autoWaiting: () => ipcRenderer.invoke("auto:waiting"),
  autoStop: () => ipcRenderer.invoke("auto:stop"),

  commandPreview: (text) => ipcRenderer.invoke("commands:preview", text),
  commandRun: (text) => ipcRenderer.invoke("commands:run", text),
  commandLibrary: () => ipcRenderer.invoke("commands:library"),
  reminders: () => ipcRenderer.invoke("commands:reminders"),

  feedbackSubmit: (payload) => ipcRenderer.invoke("quality:feedback", payload),
  feedbackConfirm: (payload) => ipcRenderer.invoke("quality:feedback-confirm", payload),
  feedbackDelete: (id) => ipcRenderer.invoke("quality:feedback-delete", id),

  search: (query) => ipcRenderer.invoke("web:search", query),
  speak: (payload) => ipcRenderer.invoke("voice:speak", payload),
  transcribe: (payload) => ipcRenderer.invoke("voice:transcribe", payload),
  speechStatus: () => ipcRenderer.invoke("voice:speech-status"),
  voices: () => ipcRenderer.invoke("voice:voices"),
  systemVoices: () => ipcRenderer.invoke("voice:system-voices"),

  desktopAction: (payload) => ipcRenderer.invoke("desktop:action", payload),
  allowedApps: () => ipcRenderer.invoke("desktop:allowed-apps"),

  // System pointer control (one pointing finger moves the real mouse arrow).
  pointerMove: (point) => ipcRenderer.send("pointer:move", point),
  pointerDown: (button) => ipcRenderer.invoke("pointer:down", button),
  pointerUp: (button) => ipcRenderer.invoke("pointer:up", button),
  pointerReleaseAll: () => ipcRenderer.invoke("pointer:release-all"),
  pointerClick: () => ipcRenderer.invoke("pointer:click"),
  pointerDouble: () => ipcRenderer.invoke("pointer:double"),
  pointerRight: () => ipcRenderer.invoke("pointer:right"),
  pointerWheel: (delta) => ipcRenderer.invoke("pointer:wheel", delta),
  pointerMoveBy: (step) => ipcRenderer.invoke("pointer:move-by", step),
  pointerInfo: () => ipcRenderer.invoke("pointer:info"),
  pointerStop: () => ipcRenderer.invoke("pointer:stop"),

  revealFile: (p) => ipcRenderer.invoke("files:reveal", p),
  openFile: (p) => ipcRenderer.invoke("files:open", p),
  openExternal: (url) => ipcRenderer.invoke("app:open-external", url),

  minimize: () => ipcRenderer.invoke("window:minimize"),
  maximize: () => ipcRenderer.invoke("window:maximize"),
  close: () => ipcRenderer.invoke("window:close"),

  onEvent: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on("radha:event", listener);
    return () => ipcRenderer.removeListener("radha:event", listener);
  },
});
