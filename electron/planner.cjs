/**
 * Local command planner.
 *
 * One spoken or typed sentence becomes one skill call with fixed inputs.
 * There is no cloud call and no AI credit here: plain rules only. When no rule
 * matches, the caller may ask the AI model for a plan instead.
 *
 * This file has no Electron import so the tests can run it directly.
 */

const { siteFor, looksLikeUrl } = require("./sites.cjs");
const { findWhen, stripWhen } = require("./timeparse.cjs");
const math = require("./math.cjs");

const PREFIXES = [
  /^(?:(?:hey|hi|hello|ok|okay|so|well)[,.!]?\s+)*(?:radha|victor|dr\.?\s*doom)[,.!: ]+/i,
  /^(?:hey|hi|hello|ok|okay|so|well)[,.!]+\s+/i,
  /^(?:please|kindly)\s+/i,
  /^(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+)?/i,
  /^(?:could|can|would)\s+i\s+(?:get|have)\s+you\s+(?:to\s+)?/i,
  /^(?:i\s+(?:want|need|would\s+like)\s+you\s+to\s+|i\s+(?:want|need|would\s+like)\s+to\s+|help\s+me\s+(?:to\s+)?|go\s+ahead\s+and\s+|let'?s\s+)/i,
  /^(?:also|just)\s+/i,
];

function tidy(text) {
  let t = String(text || "").trim();
  // Strip wake words, please and polite openers, in any order.
  for (let round = 0; round < 4; round++) {
    const before = t;
    for (const re of PREFIXES) t = t.replace(re, "").trim();
    if (t === before) break;
  }
  let prev = "";
  while (prev !== t) {
    prev = t;
    t = t
      .replace(/(?:[\s,.!?]+(?:please|for me|now|right now|thanks|thank you|ok|okay))+$/i, "")
      .replace(/[.!?]+$/g, "")
      .trim();
  }
  return t;
}

function pickSite(value) {
  return String(value || "")
    .replace(/\b(in|on) (the )?(chrome|edge|browser|(?:radha|victor|dr\.? doom) browser|web)\b/gi, "")
    .replace(/\bwebsite\b|\bweb page\b|\bpage\b/gi, "")
    .trim();
}

function minutes(amount, unit) {
  const n = Number(amount) || 0;
  return /minute|min/i.test(unit || "") ? n * 60 : n;
}

const FOLDERS = {
  downloads: "Downloads",
  documents: "Documents",
  desktop: "Desktop",
  pictures: "Pictures",
  photos: "Pictures",
  videos: "Videos",
  music: "Music",
  home: "",
};

function reminderPlan(text) {
  const m = text.match(/^remind me\s+(?:to\s+|about\s+|that\s+)?(.+)$/i);
  if (!m) return null;
  const body = m[1].trim();
  const found = findWhen(body);
  const what = stripWhen(body) || body;
  return {
    skill: "create_reminder",
    args: {
      text: what.slice(0, 200),
      when: found && found.when ? found.when.toISOString() : "",
    },
  };
}

function messagePlan(text) {
  let m;
  if ((m = text.match(/^(?:send\s+(?:a\s+)?(?:whatsapp|message|text)\s+to\s+|send\s+)(.+?)\s+(?:a\s+)?(?:whatsapp|message|text)?\s*(?:saying|that says|that|to say)\s+(.+)$/i))) {
    const target = m[1].replace(/\b(on|via) whatsapp\b/i, "").trim();
    // "Send Rahul a WhatsApp message saying ..." leaves "Rahul a WhatsApp message"; clean it.
    const contact = target
      .replace(/\s+(?:a|an)\s+(?:whatsapp\s*)?(?:message|text)?$/i, "")
      .replace(/\s+(?:a|an)$/i, "")
      .trim();
    return { skill: "send_message", args: { app: /telegram/i.test(text) ? "telegram" : "whatsapp", contact, text: m[2] } };
  }
  if ((m = text.match(/^(?:whatsapp|message|text)\s+(?:to\s+)?(.+?)\s+(?:saying|that|and say)\s+(.+)$/i))) {
    return { skill: "send_message", args: { app: /telegram/i.test(text) ? "telegram" : "whatsapp", contact: m[1], text: m[2] } };
  }
  if ((m = text.match(/^tell\s+(.+?)\s+that\s+(.+)$/i))) {
    const contact = m[1].trim();
    if (/^me\b/i.test(contact)) return null;
    return { skill: "send_message", args: { app: "whatsapp", contact, text: m[2] } };
  }
  if ((m = text.match(/^tell\s+(?!me\b)([A-Za-z][\w .'-]{0,40}?)\s+(I|I'm|I'll|I am|I will|I reached|I have|I need|I can|I was|I won't|I don't|we|we're|we'll|we are|you|he|she|it)\b\s*(.*)$/i))) {
    const contact = m[1].trim();
    const rest = `${m[2]}${m[3] ? ` ${m[3]}` : ""}`.trim();
    if (!contact || /^(?:me|us)$/i.test(contact)) return null;
    return { skill: "send_message", args: { app: "whatsapp", contact, text: rest } };
  }
  return null;
}

const COMMAND_START = /^(?:open|close|launch|start|play|search|google|find|send|type|press|take|make|create|write|set|turn|copy|paste|delete|remove|remind|calculate|compute|convert|lock|shut|restart|sleep|show|tell|call|email|message|use|switch|focus|minimi[sz]e|maximi[sz]e|volume|mute|unmute|scroll|stop|freefall|upload|trim|bin|list|check|run|execute)\b/i;

/** True when the sentence starts with an action, not an open question. */
function looksLikeCommand(text) {
  return COMMAND_START.test(tidy(text));
}

/** Splits "open notepad then type hello" into separate commands. */
function splitCommands(text) {
  const raw = String(text || "").trim();
  if (!raw) return [];
  const byThen = raw
    .split(/\s*(?:;\s*|\s+(?:and\s+)?then\s+)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
  if (byThen.length > 1) return byThen.slice(0, 6);
  const byAnd = raw.split(/\s+and\s+/i).map((part) => part.trim()).filter(Boolean);
  const commandStart = /^(?:open|launch|start|close|play|type|press|search|google|set|turn|mute|unmute|scroll|show|take|make|create|write|lock|volume|remind|find|delete|copy|switch|focus|restart|shut|sleep|calculate|convert)\b/i;
  if (byAnd.length > 1 && byAnd.every((part) => commandStart.test(tidy(part)))) {
    return byAnd.slice(0, 6);
  }
  return [raw];
}

function planRules(input) {
  const t = tidy(input);
  const lower = t.toLowerCase();
  let m;

  if (/password|antivirus|virus guard|bank transfer|pay (someone|money)|credit card|admin prompt|uac prompt|turn off (my )?(security|firewall)/.test(lower)) {
    return { skill: "refuse", args: {} };
  }

  const reminder = reminderPlan(t);
  if (reminder) return reminder;

  if (/^(?:show|list|tell me|what are|check)(?: me)?(?: my| the)? reminders?$/.test(lower) || lower === "my reminders") {
    return { skill: "list_reminders", args: {} };
  }

  // Freefall desktop agent: dry-run plan, live task, or readiness check.
  if (/^freefall status$|^(?:check|test) (?:the )?freefall(?: agent)?(?: status)?$/.test(lower)) {
    return { skill: "freefall_status", args: {} };
  }
  if ((m = t.match(/^(?:freefall|freefall agent)\s+(?:plan|dry run)\s+(.+)$/i)) || (m = t.match(/^(?:plan|dry run)\s+(?:a\s+)?(?:task\s+)?(?:with|in)\s+freefall\s+(.+)$/i))) {
    return { skill: "freefall_plan", args: { task: m[1].trim() } };
  }
  if ((m = t.match(/^(?:use\s+|let\s+|ask\s+)?freefall(?:\s+(?:agent))?(?:\s+to)?\s+(.+)$/i)) || (m = t.match(/^(?:desktop|screen)\s+agent(?:\s+to)?\s+(.+)$/i))) {
    const task = m[1].trim().replace(/^(?:please|to)\s+/i, "");
    if (!task) return null;
    if (/^(?:plan|dry run)\b/i.test(task)) {
      const rest = task.replace(/^(?:plan|dry run)\s*/i, "").trim();
      if (rest) return { skill: "freefall_plan", args: { task: rest } };
    }
    return { skill: "freefall_agent", args: { task } };
  }

  // Calculator and unit converter: sums, percent, conversions.
  if (/^(?:calculate|compute|solve|what is|what's|whats|how much is|how many|convert|change|work out)\b/i.test(t) || /^[\d\s().+\-*/^%]+$/.test(t)) {
    const res = math.evaluate(t);
    if (res && res.ok) return { skill: "calculate", args: { expression: t } };
  }

  // System power.
  if (/^(?:shut ?down|power off|turn off)(?: (?:my|the))? ?(?:pc|computer|laptop|system)$/.test(lower)) {
    return { skill: "system_power", args: { action: "shutdown" } };
  }
  if (/^(?:restart|reboot)(?: (?:my|the))? ?(?:pc|computer|laptop|system)?$/.test(lower)) {
    return { skill: "system_power", args: { action: "restart" } };
  }
  if (/^(?:sleep|hibernate|suspend)(?: (?:my|the))? ?(?:pc|computer|laptop)?$/.test(lower)) {
    return { skill: "system_power", args: { action: "sleep" } };
  }

  if ((m = lower.match(/\bvolume (?:to )?(\d{1,3})\s*%?/)) || (m = lower.match(/\bset (?:the )?volume to (\d{1,3})\b/))) {
    const percent = Math.max(0, Math.min(100, Number(m[1])));
    return { skill: "volume", args: { action: "set", percent } };
  }
  if ((m = lower.match(/^(?:turn )?(?:the )?volume (up|down)$/)) || /^(?:increase|raise|lower|decrease) (?:the )?volume$/.test(lower) || /^(mute|unmute)( the)?( sound| audio| volume)?$/.test(lower)) {
    const action = m ? m[1] : /increase|raise/.test(lower) ? "up" : /lower|decrease/.test(lower) ? "down" : /unmute/.test(lower) ? "unmute" : "mute";
    return { skill: "volume", args: { action: action === "unmute" ? "mute" : action, steps: m ? 5 : 1 } };
  }
  if ((m = t.match(/^(?:go to|open(?: chat with)?|chat with)\s+(.+?)\s+(?:on|in)\s+whatsapp$/i))) {
    return { skill: "open_chat", args: { contact: m[1].replace(/^my\s+/i, "").trim() } };
  }
  if ((m = t.match(/^(?:open|show)(?: me)?\s+(?:my\s+|the\s+)?whatsapp$/i))) {
    return { skill: "open_website", args: { site: "whatsapp" } };
  }
  if (/^(?:minimi[sz]e|minimize)(?: this| the)?( window| app| application)?$/.test(lower)) {
    return { skill: "window_control", args: { action: "minimize" } };
  }
  if (/^(?:maximi[sz]e|maximize|full screen|fullscreen)(?: this| the)?( window| app| application)?$/.test(lower)) {
    return { skill: "window_control", args: { action: "maximize" } };
  }
  if (/^close (this|the current)( application| app| window)$/.test(lower)) {
    return { skill: "window_control", args: { action: "close" } };
  }
  if (
    (m = t.match(/^(?:switch|go|jump|bring me|take me)\s+(?:to|back to)\s+(.+)$/i)) ||
    (m = t.match(/^(?:focus|activate)\s+(?:the\s+)?(?:window\s+(?:of\s+)?)?(.+)$/i)) ||
    (m = t.match(/^(?:switch|focus)\s+(?:to\s+|on\s+)?(.+?)\s+(?:window|app|application)$/i)) ||
    (m = t.match(/^(?:show|bring)\s+(?:me\s+)?(?:the\s+)?window\s+(?:of\s+|for\s+)?(.+)$/i))
  ) {
    const app = m[1].replace(/\b(window|app|application)\b/gi, "").trim();
    const words = app.split(/\s+/);
    if (app && words.length <= 4 && !/^(what|how|why|when|where|who|is|are|do|does)\b/i.test(app) && !siteFor(app) && !looksLikeUrl(app)) {
      return { skill: "focus_app", args: { app } };
    }
  }
  if ((m = lower.match(/^(pause|play|resume|next|previous)(?: the)? (song|track|video|movie|music)$/))) {
    const map = { pause: "play_pause", play: "play_pause", resume: "play_pause", next: "next", previous: "previous" };
    return { skill: "media_control", args: { action: map[m[1]] } };
  }
  if (/screenshot|screen shot|take a picture of the screen|capture (?:the )?screen|show me what.s happening on my laptop/.test(lower)) {
    return { skill: "screenshot", args: {} };
  }
  if (/lock (my )?(pc|computer|screen|windows)/.test(lower)) return { skill: "lock_pc", args: {} };
  if ((m = lower.match(/(dark|light) (mode|theme)/))) return { skill: "set_theme", args: { mode: m[1] } };
  if ((m = lower.match(/(?:open|show) (.+?) settings/))) return { skill: "open_settings", args: { page: m[1] } };
  if ((m = t.match(/(?:trim|cut)\s+(?:the\s+)?(?:first\s+)?(\d+)\s*(seconds?|minutes?)\s+(?:off|from)\s+(.+)/i))) {
    return { skill: "trim_video", args: { duration: 0, start: minutes(m[1], m[2]), file: m[3] } };
  }
  if ((m = t.match(/(?:make|create)\s+(?:a\s+)?(?:new\s+)?folder\s+(?:called|named)\s+(.+)/i))) {
    return { skill: "create_folder", args: { name: m[1], where: /document/i.test(t) ? "documents" : "desktop" } };
  }
  if ((m = t.match(/(?:write|make|create|take|save)\s+(?:a\s+)?note\s+(?:that\s+says\s+|saying\s+)?(.+)/i))) {
    return { skill: "create_note", args: { text: m[1] } };
  }
  if ((m = t.match(/^(?:send\s+(?:an?\s+)?(?:email|mail)|email|mail)\s+(?:to\s+)?([^\s]+@[^\s]+)\s*(?:about|saying|with)?\s*(.*)$/i))) {
    return { skill: "send_email", args: { to: m[1], subject: (m[2] || "From Victor").slice(0, 120), body: m[2] || "" } };
  }
  // Documents, applications and letters go straight to the writer and Notepad.
  if (/^(?:write|draft|prepare|compose|create)\b/i.test(t) && /\b(application|letter|essay|document|paragraph|leave request|resume|cv)\b/i.test(lower)) {
    return { skill: "write_document", args: { request: t } };
  }
  // Follow-up edits on the document Victor wrote.
  if (/\b(?:make|write|edit|expand|shorten|change|rewrite)\b.*\bparagraph\b|\bparagraph\b.*\b(?:longer|shorter)\b|^replace\b.+\bwith\b.+$/i.test(t) && !/\bclipboard\b/i.test(lower)) {
    return { skill: "edit_document", args: { command: t } };
  }
  if (/^(?:copy|put)\s+(?:the\s+|this\s+)?(?:final\s+)?(?:application|letter|document|text)\s*(?:to\s+(?:my\s+|the\s+)?clipboard)?$/i.test(t)) {
    return { skill: "edit_document", args: { command: t } };
  }
  const message = messagePlan(t);
  if (message) return message;
  if ((m = t.match(/^upload\s+(?:the\s+|my\s+)?(.+?)\s+to\s+(.+)$/i))) {
    return { skill: "upload_file", args: { file: m[1], site: pickSite(m[2]) } };
  }
  if ((m = t.match(/^type\s+(.+?)\s+in\s+(notepad|word|vscode|vs code|excel)$/i))) return { skill: "type_text", args: { text: m[1], app: m[2] } };
  if ((m = t.match(/^type\s+(.+)/i))) return { skill: "type_text", args: { text: m[1] } };
  if ((m = t.match(/^press\s+(.+)/i))) return { skill: "press_keys", args: { keys: m[1] } };

  // Selection and clipboard in the window in front. Explicit requests only.
  if (/^(?:select all(?: text| the text)?|select everything)$/.test(lower)) {
    return { skill: "select_text", args: { action: "select_all" } };
  }
  if (/^(?:select (?:this|the current|the) paragraph|select paragraph)$/.test(lower)) {
    return { skill: "select_text", args: { action: "select_paragraph" } };
  }
  if (/^select (?:the )?first paragraph$/.test(lower)) {
    return { skill: "select_text", args: { action: "select_paragraph", position: "first" } };
  }
  if (/^(?:select (?:the )?first sentence|select this sentence)$/.test(lower)) {
    return { skill: "select_text", args: { action: "select_sentence" } };
  }
  if (/^(?:copy this|copy (?:the )?selection|copy selected(?: text)?)$/.test(lower)) {
    return { skill: "clipboard_edit", args: { action: "copy" } };
  }
  if (/^(?:cut this(?: paragraph)?|cut (?:the )?selection|cut selected(?: text)?)$/.test(lower)) {
    return { skill: "clipboard_edit", args: { action: "cut" } };
  }
  if (/^(?:paste it here|paste here|paste(?: it)?|paste (?:the )?clipboard)$/.test(lower)) {
    return { skill: "clipboard_edit", args: { action: "paste" } };
  }
  if (/^(?:undo that|undo(?: it)?|undo the last (?:change|edit))$/.test(lower)) {
    return { skill: "clipboard_edit", args: { action: "undo" } };
  }
  if (/^(?:save this document|save the document|save this file|save it)$/.test(lower)) {
    return { skill: "clipboard_edit", args: { action: "save" } };
  }
  if (/^(?:save as|save this as|save the document as)$/.test(lower)) {
    return { skill: "clipboard_edit", args: { action: "save_as" } };
  }
  if (/^(?:replace this paragraph|replace the selected(?: text)?)$/.test(lower)) {
    return { skill: "clipboard_edit", args: { action: "replace_paragraph" } };
  }
  if ((m = t.match(/^(?:replace\s+(?:the\s+)?selected\s+text\s+with|type this over (?:it|the selection):)\s+(.+)$/i))) {
    return { skill: "clipboard_edit", args: { action: "replace_selection", text: m[1] } };
  }
  // Clipboard.
  if (/^(?:what(?:'s| is) on (?:my )?clipboard|read (?:my |the )?clipboard|show (?:me )?(?:my |the )?clipboard|what did i copy)$/.test(lower)) {
    return { skill: "clipboard_read", args: {} };
  }
  if ((m = t.match(/^(?:copy|put)\s+(.+?)\s+(?:to|into|onto|on)\s+(?:my\s+|the\s+)?clipboard$/i)) || (m = t.match(/^copy\s+(.+)$/i))) {
    return { skill: "clipboard_write", args: { text: m[1] } };
  }

  // YouTube and web search.
  if ((m = t.match(/^(?:play|search(?:\s+(?:for|youtube|on youtube))?|youtube)\s+(.+?)\s+on\s+youtube$/i)) || (m = t.match(/^(?:youtube|search youtube for|play on youtube)\s+(.+)$/i))) {
    return { skill: "play_youtube", args: { query: m[1].trim() } };
  }
  if ((m = t.match(/^(?:google|search online for|search (?:the )?web for|search google for)\s+(.+)$/i))) {
    return { skill: "search_web", args: { query: m[1] } };
  }
  if ((m = t.match(/^(?:play|start playing|put on)\s+(.+)/i))) return { skill: "play_media", args: { name: m[1] } };

  // Close one named app. "close this window" is handled above.
  if ((m = t.match(/^(?:close|quit|exit)\s+(?:the\s+)?(.+?)(?:\s+(?:app|application|window))?$/i))) {
    const app = m[1].trim();
    if (app && !/^(?:this|the current|it|that)$/i.test(app)) return { skill: "close_app", args: { app } };
  }

  if ((m = lower.match(/latest (pdf|document|doc|photo|picture|image|video|file|screenshot)/))) {
    return { skill: "latest_file", args: { kind: m[1] } };
  }
  if ((m = lower.match(/^(?:open|show me|go to)\s+(?:my\s+)?(downloads|documents|desktop|pictures|photos|videos|music|home)(?: folder| directory)?$/))) {
    return { skill: "open_folder", args: { name: FOLDERS[m[1]] !== undefined ? m[1] : m[1] } };
  }
  if ((m = t.match(/^(?:find|where is|search my files for|find my|find the)\s+(.+)/i))) {
    return { skill: "find_file", args: { name: m[1] } };
  }
  if ((m = t.match(/^(?:delete|remove|bin)\s+(.+)/i))) return { skill: "delete_file", args: { name: m[1] } };

  // Math after all fixed phrases: a plain sum like "12 x 8" arrives last.
  {
    const res = math.evaluate(t);
    if (res && res.ok) return { skill: "calculate", args: { expression: t } };
  }

  if ((m = t.match(/^(?:open|launch|start|go to|visit|show me|bring up)\s+(.+)/i))) {
    const target = m[1].trim();
    const site = pickSite(target);
    const bare = site.replace(/^(?:the|my)\s+/i, "").replace(/\s+(?:app|application)$/i, "").trim();
    if (/(?:radha|victor|dr\.? doom) browser/i.test(target)) return { skill: "browser_open", args: { site } };
    if (/video|movie|clip|song|music/i.test(bare) && !siteFor(bare)) return { skill: "play_media", args: { name: target } };
    if (siteFor(bare) || looksLikeUrl(bare)) return { skill: "open_website", args: { site: bare } };
    if (/file|document|pdf|report|sheet|photo|picture/i.test(bare) && /\.[a-z0-9]{2,5}$/i.test(bare)) return { skill: "open_file", args: { name: bare } };
    return { skill: "open_app", args: { app: bare } };
  }

  return null;
}

module.exports = { planRules, tidy, pickSite, reminderPlan, messagePlan, splitCommands, looksLikeCommand };
