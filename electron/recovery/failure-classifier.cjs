"use strict";

/**
 * Turn an error into a category and a stable fingerprint.
 *
 * The fingerprint is used as the key for a recovery recipe, so the same
 * failure uses the previously verified repair first.
 */

const RULES = [
  {
    category: "wake-model",
    test: /keyword spotter|wake-word model|kws|tokens\.txt|encoder|decoder|joiner/i,
    component: "wake",
    steps: ["check-model-files", "restart-wake", "verify-wake"],
  },
  {
    category: "microphone",
    test: /microphone|mic |getusermedia|notfounderror|notallowederror|device in use/i,
    component: "microphone",
    steps: ["release-microphone", "reopen-microphone", "verify-microphone"],
  },
  {
    category: "model-offline",
    test: /ollama is not running|econnrefused|no api key|model .* is not installed/i,
    component: "llm",
    steps: ["check-model-service", "retry-once", "verify-model"],
  },
  {
    category: "model-timeout",
    test: /timed out|timeout|aborted/i,
    component: "llm",
    steps: ["cancel-stale", "retry-once", "verify-model"],
  },
  {
    category: "device-offline",
    test: /is offline|not connected|device is not paired|connection closed|pair the phone/i,
    component: "device-gateway",
    steps: ["reconnect-device", "verify-device"],
  },
  {
    category: "network",
    test: /enotfound|econnreset|network|fetch failed|offline/i,
    component: "network",
    steps: ["check-network", "retry-once", "verify-network"],
  },
  {
    category: "browser",
    test: /page did not open|browser|debugger|target closed|dom/i,
    component: "browser",
    steps: ["refresh-page", "re-read-page", "verify-browser"],
  },
  {
    category: "ui-element",
    test: /no longer unique|is gone from this screen|could not find .*(button|field|control)/i,
    component: "vision",
    steps: ["re-read-screen", "ask-again"],
  },
  {
    category: "file-access",
    test: /enoent|eacces|eperm|no such file|file access/i,
    component: "files",
    steps: ["check-path", "check-permission", "verify-file"],
  },
  {
    category: "pointer",
    test: /pointer|mouse|gesture/i,
    component: "pointer",
    steps: ["release-buttons", "reset-gesture", "verify-pointer"],
  },
  {
    category: "email",
    test: /provider refused|gmail|outlook|graph|smtp/i,
    component: "email",
    steps: ["check-account", "retry-once", "verify-email"],
  },
];

const DEFAULT_RULE = { category: "unknown", component: "unknown", steps: ["collect-diagnostics"] };

function classify(error, hint = {}) {
  const text = typeof error === "string" ? error : error instanceof Error ? error.message : String(error || "");
  const rule = RULES.find((r) => r.test.test(text)) || DEFAULT_RULE;
  const component = hint.component || rule.component;
  const code = hint.code || text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  return {
    category: rule.category,
    component,
    code,
    fingerprint: `${component}:${rule.category}:${code}`,
    steps: [...rule.steps],
    retryable: rule.category !== "unknown",
    message: text.slice(0, 300),
  };
}

module.exports = { classify, RULES };
