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
  research: (query) => ipcRenderer.invoke("web:research", query),
  speak: (payload) => ipcRenderer.invoke("voice:speak", payload),
  speakStream: (payload) => ipcRenderer.invoke("voice:speak-stream", payload),
  speakCancel: (streamId) => ipcRenderer.invoke("voice:speak-cancel", { streamId }),
  elevenStatus: (payload) => ipcRenderer.invoke("voice:eleven-status", payload || {}),
  keyStatus: () => ipcRenderer.invoke("voice:key-status"),
  keySet: (key) => ipcRenderer.invoke("voice:key-set", { key }),
  keyClear: () => ipcRenderer.invoke("voice:key-clear"),
  transcribe: (payload) => ipcRenderer.invoke("voice:transcribe", payload),
  speechStatus: () => ipcRenderer.invoke("voice:speech-status"),
  voices: () => ipcRenderer.invoke("voice:voices"),
  systemVoices: () => ipcRenderer.invoke("voice:system-voices"),

  // Local wake word and continuous conversation.
  wakeStatus: () => ipcRenderer.invoke("voice:wake-status"),
  wakeStart: (payload) => ipcRenderer.invoke("voice:wake-start", payload || {}),
  wakeStop: () => ipcRenderer.invoke("voice:wake-stop"),
  wakeReset: () => ipcRenderer.invoke("voice:wake-reset"),
  wakeChunk: (audio) => ipcRenderer.send("voice:wake-chunk", audio),
  wakeServiceStatus: () => ipcRenderer.invoke("voice:wake-service-status"),
  wakeServiceStart: (payload) => ipcRenderer.invoke("voice:wake-service-start", payload || {}),
  wakeServiceResume: (payload) => ipcRenderer.invoke("voice:wake-service-resume", payload || {}),
  wakeServiceStop: () => ipcRenderer.invoke("voice:wake-service-stop"),

  // Audio intelligence: engine status, voice profile and speech analysis.
  audioStatus: () => ipcRenderer.invoke("voice:audio-status"),
  speakerEnroll: (payload) => ipcRenderer.invoke("voice:speaker-enroll", payload),
  speakerVerify: (payload) => ipcRenderer.invoke("voice:speaker-verify", payload),
  speakerDelete: () => ipcRenderer.invoke("voice:speaker-delete"),
  audioAnalyze: (payload) => ipcRenderer.invoke("voice:audio-analyze", payload),

  // Conversation model, approved memory and third-party sources.
  llmStatus: () => ipcRenderer.invoke("llm:status"),
  llmModels: () => ipcRenderer.invoke("llm:models"),
  llmHealth: () => ipcRenderer.invoke("llm:health"),
  llmWarmup: (payload) => ipcRenderer.invoke("llm:warmup", payload || {}),
  llmCancel: () => ipcRenderer.invoke("llm:cancel"),
  memoryGet: () => ipcRenderer.invoke("memory:get"),
  memoryAdd: (payload) => ipcRenderer.invoke("memory:add", payload),
  memoryRemove: (id) => ipcRenderer.invoke("memory:remove", id),
  memoryClear: () => ipcRenderer.invoke("memory:clear"),
  memoryAddSample: (text) => ipcRenderer.invoke("memory:add-sample", text),
  conversationClear: () => ipcRenderer.invoke("conversation:clear"),
  integrationsList: () => ipcRenderer.invoke("integrations:list"),

  // Contacts for WhatsApp drafts and chat opening.
  contactsList: () => ipcRenderer.invoke("contacts:list"),
  contactsAdd: (payload) => ipcRenderer.invoke("contacts:add", payload),
  contactsRemove: (id) => ipcRenderer.invoke("contacts:remove", id),

  // File Intelligence: approved folders, drives, index, search and read.
  filesStatus: () => ipcRenderer.invoke("files:status"),
  filesDrives: () => ipcRenderer.invoke("files:drives"),
  filesPickFolder: () => ipcRenderer.invoke("files:pick-folder"),
  filesApprove: (folderPath) => ipcRenderer.invoke("files:approve", folderPath),
  filesRemoveApproved: (folderPath) => ipcRenderer.invoke("files:remove-approved", folderPath),
  filesRebuildIndex: (payload) => ipcRenderer.invoke("files:rebuild-index", payload || {}),
  filesSearch: (payload) => ipcRenderer.invoke("files:search", payload),
  filesRead: (payload) => ipcRenderer.invoke("files:read", payload),
  filesOpenPath: (filePath) => ipcRenderer.invoke("files:open-path", filePath),
  textActiveWindow: () => ipcRenderer.invoke("text:active-window"),
  backgroundGet: () => ipcRenderer.invoke("background:get"),
  backgroundSet: (patch) => ipcRenderer.invoke("background:set", patch),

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

  // Paired Android devices through the secure device gateway.
  devicesStatus: () => ipcRenderer.invoke("devices:status"),
  devicesInvite: () => ipcRenderer.invoke("devices:invite"),
  devicesCancelInvite: () => ipcRenderer.invoke("devices:cancel-invite"),
  devicesDisconnect: (id) => ipcRenderer.invoke("devices:disconnect", id),
  devicesRevoke: (id) => ipcRenderer.invoke("devices:revoke", id),
  devicesSendTask: (payload) => ipcRenderer.invoke("devices:send-task", payload),
  devicesApprove: (payload) => ipcRenderer.invoke("devices:approve", payload),

  // Email contacts and composer (Victor 4.1).
  emailContacts: () => ipcRenderer.invoke("email:contacts"),
  emailContactAdd: (payload) => ipcRenderer.invoke("email:contact-add", payload),
  emailCompose: (payload) => ipcRenderer.invoke("email:compose", payload),
  emailSend: (payload) => ipcRenderer.invoke("email:send", payload),
  emailStatus: () => ipcRenderer.invoke("email:status"),

  // Self-recovery and health (Victor 4.1).
  recoveryHealth: () => ipcRenderer.invoke("recovery:health"),
  recoveryDiagnostics: () => ipcRenderer.invoke("recovery:diagnostics"),
  recoveryRun: (payload) => ipcRenderer.invoke("recovery:run", payload),

  minimize: () => ipcRenderer.invoke("window:minimize"),
  maximize: () => ipcRenderer.invoke("window:maximize"),
  close: () => ipcRenderer.invoke("window:close"),

  onEvent: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on("radha:event", listener);
    return () => ipcRenderer.removeListener("radha:event", listener);
  },
});
