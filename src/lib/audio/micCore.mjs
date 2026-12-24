/**
 * Microphone manager core (plain ESM, no DOM).
 *
 * One status and one notice id per microphone problem. The manager shows a
 * notice once when the state becomes unavailable, keeps it until the device
 * works again, and does not raise it again on every retry.
 */
export const MIC_STATUSES = [
  "idle",
  "starting",
  "ready",
  "unavailable",
  "denied",
  "busy",
  "disconnected",
  "unsupported",
];

export const MIC_NOTICES = {
  unavailable: {
    id: "microphone-device-unavailable",
    tone: "error",
    text: "Microphone: No microphone was found. Plug one in, then try again.",
  },
  denied: {
    id: "microphone-permission-denied",
    tone: "error",
    text: "Microphone: Permission was refused. Allow the microphone in Windows, then try again.",
  },
  busy: {
    id: "microphone-device-busy",
    tone: "error",
    text: "Microphone: The microphone is busy or in use by another app.",
  },
  disconnected: {
    id: "microphone-device-disconnected",
    tone: "error",
    text: "Microphone: The microphone was disconnected. Plug it in again.",
  },
  unsupported: {
    id: "microphone-unsupported",
    tone: "error",
    text: "Microphone: This window cannot use a microphone.",
  },
};

/** Every notice id that belongs to the microphone manager. */
export const MIC_NOTICE_IDS = Object.values(MIC_NOTICES).map((n) => n.id);

/** Turn a getUserMedia or device error into a status and a clear message. */
export function classifyMicError(err) {
  const name = err && typeof err === "object" ? String(err.name || "") : "";
  const message = err instanceof Error ? err.message : String(err || "");
  if (/not available|not supported|cannot use a microphone/i.test(message) && (!name || name === "Error")) {
    return { status: "unsupported", ...MIC_NOTICES.unsupported };
  }
  if (name === "NotAllowedError" || name === "SecurityError" || /permission|not allowed|denied/i.test(message)) {
    return { status: "denied", ...MIC_NOTICES.denied };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || /no microphone|requested device not found|not found/i.test(message)) {
    return { status: "unavailable", ...MIC_NOTICES.unavailable };
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError" || /busy|in use|could not start/i.test(message)) {
    return { status: "busy", ...MIC_NOTICES.busy };
  }
  if (/disconnect|unplug|removed/i.test(message) || name === "DeviceLostError") {
    return { status: "disconnected", ...MIC_NOTICES.disconnected };
  }
  if (name === "OverconstrainedError" || /chosen microphone|over.?constrained/i.test(message)) {
    return {
      status: "unavailable",
      id: "microphone-device-unavailable",
      tone: "error",
      text: "Microphone: The chosen microphone is not connected. Plug it in or pick another microphone.",
    };
  }
  return {
    status: "unavailable",
    id: "microphone-device-unavailable",
    tone: "error",
    text: `Microphone: ${message || "The microphone did not start."}`,
  };
}

/** Map a plain error message from older call sites to the same notice id. */
export function micNoticeForMessage(message) {
  const text = String(message || "");
  if (/no microphone|not found/i.test(text)) return { id: "microphone-device-unavailable", text: MIC_NOTICES.unavailable.text };
  if (/permission|refused|denied|not allowed/i.test(text)) return { id: "microphone-permission-denied", text: MIC_NOTICES.denied.text };
  if (/busy|in use|did not start/i.test(text)) return { id: "microphone-device-busy", text: MIC_NOTICES.busy.text };
  if (/disconnected|unplugged/i.test(text)) return { id: "microphone-device-disconnected", text: MIC_NOTICES.disconnected.text };
  if (/not available/i.test(text)) return { id: "microphone-unsupported", text: MIC_NOTICES.unsupported.text };
  return null;
}

/** Plain state tracker used by the manager and by tests. */
export function createMicState(initial = {}) {
  let status = initial.status || "idle";
  let noticeId = "";
  let detail = "";
  let errorText = "";
  let deviceId = initial.deviceId || "";
  let deviceLabel = initial.deviceLabel || "";
  let sessions = 0;
  let initializations = 0;
  const history = [];

  function set(next, extra = {}) {
    const prev = status;
    if (!MIC_STATUSES.includes(next)) next = "idle";
    status = next;
    if (extra.detail !== undefined) detail = String(extra.detail || "");
    if (extra.error !== undefined) errorText = String(extra.error || "");
    history.push({ from: prev, to: next, at: Date.now() });
    if (history.length > 30) history.shift();
    return prev;
  }

  function beginNotice(kind) {
    const info = MIC_NOTICES[kind] || MIC_NOTICES.unavailable;
    if (noticeId === info.id) return { changed: false, notice: null };
    noticeId = info.id;
    return { changed: true, notice: { ...info, sticky: true } };
  }

  function clearNotice() {
    if (!noticeId) return { changed: false, resolved: "" };
    const old = noticeId;
    noticeId = "";
    return { changed: true, resolved: old };
  }

  return {
    get status() {
      return status;
    },
    get noticeId() {
      return noticeId;
    },
    get deviceId() {
      return deviceId;
    },
    get deviceLabel() {
      return deviceLabel;
    },
    get detail() {
      return detail;
    },
    get error() {
      return errorText;
    },
    get sessions() {
      return sessions;
    },
    get initializations() {
      return initializations;
    },
    get history() {
      return history.map((h) => ({ ...h }));
    },
    set,
    setDevice(id, label) {
      deviceId = String(id || "");
      deviceLabel = String(label || "");
    },
    starting() {
      initializations += 1;
      return set("starting");
    },
    opened(settings) {
      sessions += 1;
      if (settings) {
        deviceId = String(settings.deviceId || deviceId || "");
        deviceLabel = String(settings.label || deviceLabel || "");
      }
      set("ready", { detail: deviceLabel || "Microphone ready", error: "" });
    },
    failed(kind) {
      const n = beginNotice(kind);
      set(kind, { error: (MIC_NOTICES[kind] || MIC_NOTICES.unavailable).text });
      return n;
    },
    closed() {
      return set("idle");
    },
    beginNotice,
    clearNotice,
    noticeFor(kind) {
      const info = MIC_NOTICES[kind] || MIC_NOTICES.unavailable;
      return { id: info.id, text: info.text, tone: info.tone, sticky: true };
    },
    snapshot() {
      return {
        status,
        noticeId,
        deviceId,
        deviceLabel,
        detail,
        error: errorText,
        sessions,
        initializations,
        history: history.slice(-6),
      };
    },
  };
}
