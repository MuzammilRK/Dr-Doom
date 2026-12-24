/**
 * Central input arbitration manager (plain ESM, no DOM).
 *
 * The voice pointer and the hand-gesture pointer both want the Windows mouse.
 * This manager keeps the rules in one place:
 *  - only one controller may hold a mouse button at a time;
 *  - when the user sets priority to "voice" and the voice pointer is on, the
 *    gesture pointer may not move, click or scroll;
 *  - when priority is "gesture" and a hand is actually controlling the
 *    pointer, voice actions wait except release and stop;
 *  - release and stop always pass, so a button can never stay stuck.
 */
export const ARBITER_SOURCES = ["voice", "gesture", "ui"];
export const BUTTON_ACTIONS = ["press", "drag", "right-press"];
export const RELEASE_ACTIONS = ["release", "drop", "right-release"];

export function createInputArbiter(options = {}) {
  let priority = options.priority === "gesture" ? "gesture" : "voice";
  let voiceEnabled = false;
  let gestureActive = false;
  let buttonOwner = null;
  let lastReason = "";
  let lastGranted = "";
  let lastDenied = "";

  function setPriority(next) {
    priority = next === "gesture" ? "gesture" : "voice";
  }

  function setActive(source, on) {
    if (source === "voice") voiceEnabled = !!on;
    else if (source === "gesture") gestureActive = !!on;
    if (!on && buttonOwner === source) {
      // The engine stopped while holding a button. The controller releases it.
      buttonOwner = null;
    }
  }

  function deny(source, action, reason) {
    lastDenied = `${source}:${action}:${reason}`;
    lastReason = reason;
    return { allowed: false, source, action, reason };
  }

  function allow(source, action, reason = "ok") {
    lastGranted = `${source}:${action}`;
    lastReason = reason;
    return { allowed: true, source, action, reason };
  }

  /**
   * Ask to run a pointer action. Returns { allowed, reason }.
   * "stop" and the release actions always pass so nothing can stay pressed.
   */
  function request(source, action) {
    if (!ARBITER_SOURCES.includes(source)) return deny(source, action, "bad-source");
    const kind = String(action || "");
    if (kind === "stop") {
      buttonOwner = null;
      return allow(source, kind, "stop");
    }
    if (RELEASE_ACTIONS.includes(kind) || kind === "release") {
      if (buttonOwner && buttonOwner !== source && source !== "ui") {
        // The other controller owns the button; do not let a stray release fire.
        return deny(source, kind, "not-owner");
      }
      buttonOwner = null;
      return allow(source, kind, "release");
    }

    // Priority rules between the two automatic controllers.
    if (source === "gesture" && priority === "voice" && voiceEnabled) {
      return deny(source, kind, "voice-priority");
    }
    if (source === "voice" && priority === "gesture" && gestureActive) {
      return deny(source, kind, "gesture-priority");
    }

    const isPress = BUTTON_ACTIONS.includes(kind) || kind === "press";
    if (buttonOwner && buttonOwner !== source) {
      return deny(source, kind, "button-owned");
    }
    if (isPress) {
      if (buttonOwner === source) return deny(source, kind, "already-held");
      buttonOwner = source;
      return allow(source, kind, "press");
    }
    return allow(source, kind, "ok");
  }

  function release(source) {
    if (!buttonOwner || source === "ui" || buttonOwner === source) buttonOwner = null;
  }

  function reset() {
    voiceEnabled = false;
    gestureActive = false;
    buttonOwner = null;
    lastReason = "";
    lastGranted = "";
    lastDenied = "";
  }

  return {
    request,
    release,
    reset,
    setPriority,
    setActive,
    get priority() {
      return priority;
    },
    get buttonOwner() {
      return buttonOwner;
    },
    get activeController() {
      if (voiceEnabled && priority === "voice") return "voice";
      if (gestureActive) return "gesture";
      if (voiceEnabled) return "voice";
      return "none";
    },
    snapshot() {
      return {
        priority,
        voiceEnabled,
        gestureActive,
        buttonOwner,
        activeController: voiceEnabled && priority === "voice" ? "voice" : gestureActive ? "gesture" : voiceEnabled ? "voice" : "none",
        lastReason,
        lastGranted,
        lastDenied,
      };
    },
  };
}

/** Shared singleton used by the running app. Tests use createInputArbiter. */
export const pointerArbiter = createInputArbiter();
