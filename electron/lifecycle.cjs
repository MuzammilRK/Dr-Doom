"use strict";

/**
 * Windows background lifecycle rules.
 *
 * Always Listening and Keep running in the tray are separate settings.
 * This module holds the decisions only, so Node tests can check them
 * without starting Electron.
 */

function normalizeSettings(settings) {
  const s = settings || {};
  return {
    startWithWindows: !!s.startWithWindows,
    closeToTray: s.closeToTray !== false,
  };
}

/**
 * Show the real background state, not only the two stored switches.
 * The wake word needs the app process and an active listening session.
 */
function backgroundState(settings, alwaysListening) {
  const s = normalizeSettings(settings);
  const listening = !!alwaysListening;
  return {
    ...s,
    alwaysListening: listening,
    wakeWordAfterClose: s.closeToTray && listening,
    microphoneReleasedOnClose: !s.closeToTray || !listening,
  };
}

/** True when the close button hides the window instead of quitting. */
function hideOnClose({ settings, quitting } = {}) {
  if (quitting) return false;
  return normalizeSettings(settings).closeToTray;
}

/** True when the last window closed must end the process. */
function quitOnAllClosed({ platform, settings } = {}) {
  if (platform === "darwin") return false;
  return !normalizeSettings(settings).closeToTray;
}

/** A short warning for a pair of settings that cannot both hold. */
function closeWarning({ settings, alwaysListening } = {}) {
  const s = normalizeSettings(settings);
  if (s.closeToTray || !alwaysListening) return "";
  return "Always Listening is on, but Keep running in the tray is off. The wake word stops when you close the window.";
}

module.exports = {
  normalizeSettings,
  backgroundState,
  hideOnClose,
  quitOnAllClosed,
  closeWarning,
};
