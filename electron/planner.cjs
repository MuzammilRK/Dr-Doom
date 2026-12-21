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

function tidy(text) {
  return String(text || "")
    .replace(/^(?:(?:hey|okay|ok)\s+)?(?:radha|victor|dr\.?\s*doom)[,: ]+/i, "")
    .replace(/\b(please|for me|now|right now)\b[.!?]*$/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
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
  if ((m = text.match(/^tell\s+(.+?)\s+(?:that\s+)?(.+)$/i))) {
    return { skill: "send_message", args: { app: "whatsapp", contact: m[1], text: m[2] } };
  }
  return null;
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

  if ((m = lower.match(/\bvolume (?:to )?(\d{1,3})\s*%?/)) || (m = lower.match(/\bset (?:the )?volume to (\d{1,3})\b/))) {
    const percent = Math.max(0, Math.min(100, Number(m[1])));
    return { skill: "volume", args: { action: "set", percent } };
  }
  if ((m = lower.match(/^(?:turn )?(?:the )?volume (up|down)$/)) || /^(mute|unmute)( the)?( sound| audio| volume)?$/.test(lower)) {
    const action = m ? m[1] : "mute";
    return { skill: "volume", args: { action, steps: m ? 5 : 1 } };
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
  if (/screenshot|screen shot|take a picture of the screen|show me what.s happening on my laptop/.test(lower)) {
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
  const message = messagePlan(t);
  if (message) return message;
  if ((m = t.match(/^upload\s+(?:the\s+|my\s+)?(.+?)\s+to\s+(.+)$/i))) {
    return { skill: "upload_file", args: { file: m[1], site: pickSite(m[2]) } };
  }
  if ((m = t.match(/^type\s+(.+)/i))) return { skill: "type_text", args: { text: m[1] } };
  if ((m = t.match(/^press\s+(.+)/i))) return { skill: "press_keys", args: { keys: m[1] } };
  if ((m = t.match(/^(?:google|search online for|search (?:the )?web for)\s+(.+)/i))) {
    return { skill: "search_web", args: { query: m[1] } };
  }
  if ((m = t.match(/^(?:play|start playing|put on)\s+(.+)/i))) return { skill: "play_media", args: { name: m[1] } };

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

  if ((m = t.match(/^(?:open|launch|start|go to|visit|show me|bring up)\s+(.+)/i))) {
    const target = m[1].trim();
    const site = pickSite(target);
    if (/(?:radha|victor|dr\.? doom) browser/i.test(target)) return { skill: "browser_open", args: { site } };
    if (/video|movie|clip|song|music/i.test(target) && !siteFor(site)) return { skill: "play_media", args: { name: target } };
    if (siteFor(site) || looksLikeUrl(site)) return { skill: "open_website", args: { site: site.replace(/^the /i, "") } };
    if (/file|document|pdf|report|sheet|photo|picture/i.test(target)) return { skill: "open_file", args: { name: target } };
    return { skill: "open_app", args: { app: site } };
  }

  return null;
}

module.exports = { planRules, tidy, pickSite, reminderPlan, messagePlan };
