/**
 * Target-device inference from one spoken or typed sentence.
 *
 * Only clear mentions of the phone route a task to Android. Everything else
 * stays with the normal Victor conversation on this PC. The phone app also
 * understands "on my PC" in the same way (see android TaskRouter.kt).
 */

const TARGET_PHONE = /\b(?:on|using|with|from)\s+(?:my\s+|the\s+)?(?:phone|android|mobile|cell ?phone)\b/i;

const OPEN_APP = /^(?:victor[\s,]*)?(?:please\s+)?(?:open|launch|start)\s+(.+?)(?:\s+(?:on|using|with|from)\s+(?:my\s+|the\s+)?(?:phone|android|mobile|cell ?phone))(?:\s+please)?[.!?]*$/i;

const FILE_SEARCH = /^(?:victor[\s,]*)?(?:please\s+)?(?:find|search(?:\s+for)?)\s+(.+?)(?:\s+(?:on|using|with|from)\s+(?:my\s+|the\s+)?(?:phone|android|mobile|cell ?phone))(?:\s+please)?[.!?]*$/i;

const CALL_CONTACT = /^(?:victor[\s,]*)?(?:please\s+)?(?:call|phone|ring)\s+(.+?)(?:\s+(?:on|using|with|from)\s+(?:my\s+|the\s+)?(?:phone|android|mobile|cell ?phone))(?:\s+please)?[.!?]*$/i;

function clean(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .replace(/^(?:the|app|application)\s+/i, "")
    .trim();
}

/**
 * Returns null when the sentence is not a clear Android task.
 * Returns { capability, parameters } when it is.
 */
function inferRoute(text) {
  const raw = String(text || "").trim();
  if (!raw || !TARGET_PHONE.test(raw)) return null;

  const open = raw.match(OPEN_APP);
  if (open) {
    const app = clean(open[1]);
    if (app) return { capability: "app.open", parameters: { app } };
  }
  const call = raw.match(CALL_CONTACT);
  if (call) {
    const contact = clean(call[1]);
    if (contact) return { capability: "call.dial", parameters: { contact } };
  }
  const find = raw.match(FILE_SEARCH);
  if (find) {
    const query = clean(find[1]).replace(/^files?\s+/i, "").trim();
    if (query) return { capability: "file.search", parameters: { query } };
  }
  return null;
}

/** Plain-language reply for a routed task result. No long preamble. */
function resultReply({ capability, parameters, result, deviceName }) {
  const name = deviceName || "your phone";
  if (!result || !result.ok) {
    return result && result.detail ? result.detail : `${name} did not complete the task.`;
  }
  if (capability === "app.open") {
    return `Opened ${parameters.app} on ${name}.`;
  }
  if (capability === "call.dial") {
    return result.detail || `Started the call on ${name}.`;
  }
  if (capability === "file.search") {
    return result.detail || `File search finished on ${name}.`;
  }
  return result.detail || `Done on ${name}.`;
}

module.exports = { inferRoute, resultReply, TARGET_PHONE };
