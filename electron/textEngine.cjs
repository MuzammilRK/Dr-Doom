/**
 * Desktop Text Interaction Engine.
 *
 * Writes documents locally, opens them in Notepad, and performs explicit
 * selection, clipboard and save operations in the window in front after it
 * verifies that window. It never types into terminals, password prompts or
 * unknown windows. All key strings are fixed.
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { ps, q, home, uniquePath } = require("./sys.cjs");
const llm = require("./llm.cjs");
const memory = require("./memory.cjs");
const state = require("./state.cjs");

const DEFAULT_TARGETS = ["notepad", "wordpad", "winword", "excel", "powerpnt", "chrome", "msedge", "firefox", "code", "notepad++"];
const BLOCKED_PROCS = new Set(["cmd", "powershell", "pwsh", "wt", "windowsterminal", "bash", "wsl", "regedit", "taskmgr", "credentialui", "consent", "lockapp", "explorer", "microsoftedgewebview2"]);
const KEY = {
  selectAll: "^a",
  copy: "^c",
  cut: "^x",
  paste: "^v",
  undo: "^z",
  save: "^s",
  saveAs: "^+s",
  home: "^{HOME}",
  end: "^{END}",
  startOfParagraph: "^{UP}",
  selectNextParagraph: "^+{DOWN}",
  selectPrevParagraph: "^+{UP}",
  selectWordRight: "^+{RIGHT}",
  selectWordLeft: "^+{LEFT}",
  delete: "{DELETE}",
  backspace: "{BACKSPACE}",
};

function normName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

async function activeWindow() {
  const script = [
    "Add-Type @'",
    "using System; using System.Runtime.InteropServices; using System.Text;",
    "public class VictorWinInfo {",
    "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
    "  [DllImport(\"user32.dll\")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);",
    "  [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);",
    "}",
    "'@",
    "$h = [VictorWinInfo]::GetForegroundWindow()",
    "if ($h -eq [IntPtr]::Zero) { 'NONE|' ; exit }",
    "$sb = New-Object System.Text.StringBuilder 512",
    "[void][VictorWinInfo]::GetWindowText($h, $sb, 512)",
    "$procId = 0",
    "[void][VictorWinInfo]::GetWindowThreadProcessId($h, [ref]$procId)",
    "$p = Get-Process -Id $procId -ErrorAction SilentlyContinue",
    "if ($p) { $p.ProcessName + '|' + $sb.ToString() } else { 'NONE|' }",
  ].join("\n");
  const res = await ps(script);
  const line = (res.out || "").trim().split(/\r?\n/).pop() || "";
  const [proc = "", ...rest] = line.split("|");
  return { process: proc.trim().toLowerCase(), title: rest.join("|").trim() };
}

function allowedProcesses(store, userId) {
  let list = DEFAULT_TARGETS;
  try {
    const prefs = store.profile(userId).prefs || {};
    if (Array.isArray(prefs.textAllowedApps) && prefs.textAllowedApps.length) {
      list = prefs.textAllowedApps.map((s) => String(s).toLowerCase().trim()).filter(Boolean);
    }
  } catch {
    /* default list */
  }
  return list;
}

function parseActiveOutput(line) {
  const [proc = "", ...rest] = String(line || "").split("|");
  return { process: proc.trim().toLowerCase(), title: rest.join("|").trim() };
}

/** Pure check used by tests and by the live operations. */
function checkTarget(win, target, allowed = DEFAULT_TARGETS) {
  const proc = String(win?.process || "").toLowerCase();
  const title = String(win?.title || "");
  if (!proc || proc === "none") return { ok: false, error: "I could not see which window is in front." };
  if (BLOCKED_PROCS.has(proc)) {
    return { ok: false, error: `The window in front is “${proc}”, a terminal or system window. Victor will not type into it.` };
  }
  const allowedList = (allowed || DEFAULT_TARGETS).map((s) => String(s).toLowerCase());
  if (target) {
    const want = normName(target);
    const hit = proc === want || proc.includes(want) || normName(title).includes(want) || allowedList.some((a) => want.includes(a) && proc.includes(a));
    if (!hit) {
      return { ok: false, error: `The window in front is “${title || proc}”, not ${target}. Open ${target} and try again.` };
    }
    return { ok: true, window: win };
  }
  if (!allowedList.some((a) => proc === a || proc.includes(a))) {
    return {
      ok: false,
      error: `The window in front is “${title || proc}”. Name the app, or open Notepad first, so Victor types into the right place.`,
    };
  }
  return { ok: true, window: win };
}

async function verifyTarget(store, userId, target) {
  const win = await activeWindow();
  return checkTarget(win, target, allowedProcesses(store, userId));
}

async function setClipboard(text) {
  const res = await ps("Set-Clipboard -Value " + q(String(text ?? "")));
  if (!res.ok) return { ok: false, error: res.err || "Windows refused the clipboard change." };
  return { ok: true };
}

async function getClipboard() {
  const res = await ps("Get-Clipboard -Raw");
  if (!res.ok) return { ok: false, error: res.err || "Windows did not give me the clipboard." };
  return { ok: true, text: String(res.out || "").replace(/\r\n/g, "\n").trim() };
}

async function sendKeys(keys, waitMs = 90) {
  const script = [
    `Start-Sleep -Milliseconds ${Math.max(0, Number(waitMs) || 0)}`,
    "$w = New-Object -ComObject WScript.Shell",
    `$w.SendKeys(${q(keys)})`,
  ].join("\n");
  const res = await ps(script);
  return res.ok ? { ok: true } : { ok: false, error: res.err || "Windows did not accept the key press." };
}

/* ---------------- Document writing ---------------- */

function countWords(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function paragraphsOf(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function ordinalIndex(word, count) {
  const map = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: count, final: count };
  const n = map[String(word || "").toLowerCase()];
  return n ? Math.min(Math.max(1, n), Math.max(1, count)) : 1;
}

function durationPhrase(request) {
  const lower = String(request || "").toLowerCase();
  const m =
    lower.match(/(?:for|of)\s+((?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an)\s+(?:day|days|week|weeks|month|months|hour|hours))/i) ||
    lower.match(/\b((?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:day|days|week|weeks|month|months))\b/i);
  return m ? m[1].trim() : "two days";
}

function reasonPhrase(request) {
  const m = String(request || "").match(/\b(?:because|due to|as|for)\s+(.{4,120}?)(?:[.!?]|$)/i);
  const raw = m ? m[1].trim() : "";
  if (!raw || /^(?:leave|days?|weeks?|months?|me|my)\b/i.test(raw)) return "";
  return raw;
}

/** Local template used when no AI model answers. Keeps the requested facts. */
function templateDocument(request, profile, user) {
  const clean = String(request || "").trim();
  const lower = clean.toLowerCase();
  const name = String(profile?.prefs?.callMe || user?.name || "The Applicant").trim();
  const today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const isApplication = /\bapplication\b/.test(lower);
  const isLeave = /\bleave\b/.test(lower) && isApplication;
  const isLetter = /\bletter\b/.test(lower);
  const duration = durationPhrase(clean);
  const reason = reasonPhrase(clean);
  if (isLeave) {
    return [
      `To`,
      `The Manager / Principal`,
      ``,
      `Date: ${today}`,
      ``,
      `Subject: Application for leave`,
      ``,
      `Respected Sir/Madam,`,
      ``,
      `I am writing to request leave for ${duration}.${reason ? ` The reason is ${reason}.` : ""} I hope you will consider my request kindly.`,
      ``,
      `I will make sure that my work is completed or handed over before I leave, so that nothing is delayed during my absence. I will be available on phone if anything urgent comes up.`,
      ``,
      `I request you to kindly approve my leave. Thank you for your understanding.`,
      ``,
      `Yours sincerely,`,
      name,
    ].join("\n");
  }
  if (isLetter) {
    const toMatch = clean.match(/\b(?:to|for)\s+(?:my\s+)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/);
    const recipient = toMatch ? toMatch[1] : "Sir/Madam";
    const about = clean.replace(/^.*?\b(?:about|regarding|for|to)\s+/i, "").replace(/[.!?]+$/, "");
    return [
      `Dear ${recipient},`,
      ``,
      `I hope this letter finds you well. I am writing to you about ${about || "a matter that needs your attention"}.`,
      ``,
      `I would like to explain the situation clearly and ask for your kind support. Please let me know if you need any more details from me.`,
      ``,
      `Thank you for your time and consideration.`,
      ``,
      `Yours sincerely,`,
      name,
    ].join("\n");
  }
  const body = clean
    .replace(/^(?:please\s+)?(?:write|draft|prepare|compose|create|make)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:short\s+|formal\s+)?(?:application|letter|note|document|essay|paragraph|text|paragraph about)?\s*/i, "")
    .trim();
  const title = isApplication ? "Application" : /note/i.test(lower) ? "Note" : "Document";
  return [
    title,
    ``,
    `Date: ${today}`,
    ``,
    body ? body.charAt(0).toUpperCase() + body.slice(1) + (/[.!?]$/.test(body) ? "" : ".") : "This document was prepared by Victor.",
    ``,
    `Prepared for ${name}.`,
  ].join("\n");
}

function validateDocument(text, request) {
  const clean = String(text || "").trim();
  const problems = [];
  if (clean.length < 40) problems.push("The text is too short.");
  if (/\bapplication\b/i.test(request) && !/\b(?:application|subject|dear|respected|sincerely|thank)/i.test(clean)) {
    problems.push("It does not look like an application.");
  }
  if (/\bleave\b/i.test(request) && !/\bleave\b/i.test(clean)) problems.push("It does not mention leave.");
  return { ok: problems.length === 0, problems };
}

async function draftWithModel(store, userId, request, options = {}) {
  const profile = store.profile(userId);
  const style = (() => {
    try {
      return memory.styleGuide(memory.bucket(store, userId).style);
    } catch {
      return "";
    }
  })();
  const messages = [
    {
      role: "system",
      content:
        "You write complete, ready-to-use documents in plain English. Return only the final document text. " +
        "No markdown, no code fences, no notes, no options. Keep every fact from the request. " +
        (style ? `Match this approved writing style:\n${style}\n` : "") +
        (profile?.prefs?.callMe ? `The writer's name is ${profile.prefs.callMe}.` : ""),
    },
    { role: "user", content: String(request || "").trim() },
  ];
  try {
    const res = await llm.chat(store, userId, messages, { temperature: 0.4, maxTokens: 900, ...options });
    if (res && res.ok && res.text) {
      const text = String(res.text).replace(/^```[a-z]*\s*/i, "").replace(/```$/i, "").trim();
      if (text.length > 30) return { ok: true, text, provider: res.provider, model: res.model };
    }
    return { ok: false, attempts: res?.attempts || [] };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function writerDir(base) {
  const dir = base ? path.resolve(base) : path.join(home(), "Documents", "Victor Writer");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function documentFileName(request) {
  const lower = String(request || "").toLowerCase();
  const label = /application/.test(lower)
    ? /leave/.test(lower)
      ? "Leave application"
      : "Application"
    : /letter/.test(lower)
      ? "Letter"
      : /note/.test(lower)
        ? "Note"
        : "Document";
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  return `${label} ${stamp}.txt`;
}

function openNotepad(filePath) {
  return new Promise((resolve) => {
    try {
      const child = spawn("notepad.exe", [filePath], { detached: true, stdio: "ignore", windowsHide: false });
      child.once("error", (err) => resolve({ ok: false, error: err.message }));
      child.once("spawn", () => {
        child.unref();
        resolve({ ok: true });
      });
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

/** Write a letter, application or note to a text file, open Notepad and verify the file. */
async function writeDocument(store, userId, request, options = {}) {
  const clean = String(request || "").trim();
  if (!clean) return { ok: false, error: "Tell me what document to write." };
  const profile = store.profile(userId);
  const user = store.data.users?.find((u) => u.id === userId) || null;
  let text = "";
  let provider = "template";
  if (options.useModel !== false) {
    const health = await llm.health(store, userId).catch(() => ({ ok: false }));
    if (health.ok) {
      const drafted = await draftWithModel(store, userId, clean, options);
      if (drafted.ok) {
        text = drafted.text;
        provider = `${drafted.provider}:${drafted.model}`;
      }
    }
  }
  let check = validateDocument(text, clean);
  if (!text || !check.ok) {
    text = templateDocument(clean, profile, user);
    provider = "template";
    check = validateDocument(text, clean);
  }
  if (!check.ok) {
    return { ok: false, error: `I could not make a complete document. ${check.problems.join(" ")}` };
  }
  let file;
  try {
    file = uniquePath(path.join(writerDir(options.dir), documentFileName(clean)));
    fs.writeFileSync(file, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  } catch (err) {
    return { ok: false, error: `I could not save the document: ${err.message}` };
  }
  // Verify what reached the disk.
  let verified = false;
  try {
    verified = fs.readFileSync(file, "utf8").trim() === text.trim();
  } catch {
    verified = false;
  }
  if (!verified) return { ok: false, error: "The file was saved but its content did not match, so I will not claim it is ready." };
  const opened = options.open === false ? { ok: true } : await openNotepad(file);
  const doc = { path: file, name: path.basename(file), kind: "text", text };
  state.setDoc(userId, doc);
  if (!store.data.docSessions) store.data.docSessions = {};
  store.data.docSessions[userId || "local"] = { path: file, name: doc.name, updatedAt: new Date().toISOString() };
  store.save();
  return {
    ok: true,
    say: opened.ok
      ? `Certainly, boss. I wrote the document and opened it in Notepad. The file is ${doc.name}. I checked the saved text.`
      : `I saved the document as ${doc.name}, but Notepad did not open: ${opened.error || "unknown reason"}. Open the file yourself from Documents.`
    ,
    detail: file,
    path: file,
    name: doc.name,
    content: text,
    provider,
    verified: true,
    notepadOpened: opened.ok,
  };
}

async function currentDocument(store, userId) {
  const s = state.get(userId);
  if (s.lastDoc?.path && fs.existsSync(s.lastDoc.path)) {
    try {
      s.lastDoc.text = fs.readFileSync(s.lastDoc.path, "utf8");
      return s.lastDoc;
    } catch {
      /* fall through */
    }
  }
  const saved = store.data.docSessions?.[userId || "local"];
  if (saved?.path && fs.existsSync(saved.path)) {
    try {
      const text = fs.readFileSync(saved.path, "utf8");
      const doc = { path: saved.path, name: saved.name || path.basename(saved.path), kind: "text", text };
      state.setDoc(userId, doc);
      return doc;
    } catch {
      /* fall through */
    }
  }
  return null;
}

/** Expand one paragraph without a model by adding one relevant closing line. */
function expandParagraph(paragraph, request) {
  const p = String(paragraph || "").trim();
  if (!p) return p;
  const lower = `${request} ${p}`.toLowerCase();
  if (/\bleave\b/.test(lower)) {
    return `${p} I will make sure my duties are covered while I am away and will share a handover note before I leave. I can also be reached by phone if anything urgent comes up.`;
  }
  return `${p} I would be glad to share more details or discuss this further at your convenience.`;
}

async function editDocument(store, userId, command, options = {}) {
  const doc = await currentDocument(store, userId);
  if (!doc) {
    return { ok: false, error: "I have not written or read a document in this conversation yet. Ask me to write one first, or tell me which file to open." };
  }
  const lower = String(command || "").toLowerCase().trim();
  let text = doc.text;
  let change = "";

  if (/^(?:copy|put)\b.*\b(?:final|document|application|letter|text|it)\b|\bcopy (?:the |this )?(?:final )?(?:application|letter|document|text)\b/.test(lower)) {
    const clip = await setClipboard(text);
    if (!clip.ok) return { ok: false, error: clip.error };
    return { ok: true, say: `Copied the full document “${doc.name}” to your clipboard.`, detail: doc.path, content: text, copied: true };
  }

  const replaceMatch = String(command || "").match(/replace\s+["“']?(.+?)["”']?\s+with\s+["“']?(.+?)["”']?\s*$/i);
  if (replaceMatch) {
    const from = replaceMatch[1].trim();
    const to = replaceMatch[2].trim();
    if (!text.includes(from)) {
      const loose = new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      if (!loose.test(text)) return { ok: false, error: `I could not find “${from}” in ${doc.name}.` };
      text = text.replace(loose, to);
    } else {
      text = text.split(from).join(to);
    }
    change = `replaced “${from}” with “${to}”`;
  } else if (/\b(?:make|write|edit|expand|shorten|change|rewrite)\b.*\b(paragraph|section)\b|(?:paragraph|section)\b.*\b(?:longer|shorter|change|edit|better)\b/.test(lower)) {
    const paras = paragraphsOf(text);
    if (!paras.length) return { ok: false, error: "That document has no paragraphs to edit." };
    const wordMatch = lower.match(/\b(first|second|third|fourth|fifth|last|final)\b/);
    const idx = ordinalIndex(wordMatch?.[1], paras.length) - 1;
    const wantsShort = /\b(?:shorter|shorten|brief)\b/.test(lower);
    let next = paras[idx];
    const hash = `\n\n${paras[idx]}\n\n`;
    const at = text.indexOf(paras[idx]);
    if (/\b(?:longer|expand|elaborate|bigger|more detail)\b/.test(lower)) {
      // Try the approved running model first when it is ready.
      const health = options.useModel === false ? { ok: false } : await llm.health(store, userId).catch(() => ({ ok: false }));
      if (health.ok) {
        const res = await llm.chat(
          store,
          userId,
          [
            {
              role: "system",
              content:
                "Rewrite only the given paragraph so it is a little longer while keeping its meaning, facts and tone. Return only the new paragraph text. No quotes, no notes.",
            },
            { role: "user", content: `Request: ${command}\nDocument: ${doc.name}\nParagraph:\n${paras[idx]}` },
          ],
          { temperature: 0.4, maxTokens: 320, ...options },
        ).catch(() => null);
        if (res?.ok && res.text && res.text.trim().length > paras[idx].length) next = res.text.trim().replace(/^["“]|["”]$/g, "");
      }
      if (next === paras[idx]) next = expandParagraph(paras[idx], command);
      change = `made paragraph ${idx + 1} longer`;
    } else if (wantsShort) {
      const sentences = paras[idx].replace(/\s+/g, " ").split(/(?<=[.!?])\s+/);
      next = sentences.slice(0, Math.max(1, Math.ceil(sentences.length / 2))).join(" ");
      change = `made paragraph ${idx + 1} shorter`;
    } else if (/\b(?:delete|remove|cut)\b/.test(lower)) {
      next = "";
      change = `removed paragraph ${idx + 1}`;
    } else {
      return { ok: false, error: `Tell me what to change in paragraph ${idx + 1}, for example “make the second paragraph longer”.` };
    }
    if (at >= 0) {
      if (next === "") text = text.replace(hash, "\n\n").replace(`${paras[idx]}\n\n`, "");
      else text = text.slice(0, at) + next + text.slice(at + paras[idx].length);
    }
  } else if (/^(?:add|append|write)\b/i.test(command)) {
    const addition = String(command || "")
      .replace(/^(?:add|append|write)\s+(?:a\s+|an\s+|the\s+)?(?:new\s+)?(?:paragraph|line|sentence)?\s*(?:that\s+says|saying|about|:)?\s*/i, "")
      .trim();
    if (!addition) return { ok: false, error: "What should I add to the document?" };
    text = `${text.trimEnd()}\n\n${addition.charAt(0).toUpperCase() + addition.slice(1)}${/[.!?]$/.test(addition) ? "" : "."}\n`;
    change = "added a paragraph";
  } else {
    // General edit through the model when one is ready.
    const health = options.useModel === false ? { ok: false } : await llm.health(store, userId).catch(() => ({ ok: false }));
    if (!health.ok) {
      return { ok: false, error: `I can make a paragraph longer or shorter, replace words, or add a paragraph. Free-form editing needs a running local model, and none answered.` };
    }
    const res = await llm.chat(
      store,
      userId,
      [
        {
          role: "system",
          content: "Edit the document as requested. Keep all facts and the meaning. Return only the complete updated document text. No notes, no code fences.",
        },
        { role: "user", content: `Request: ${command}\n\nDocument (${doc.name}):\n${text}` },
      ],
      { temperature: 0.3, maxTokens: 1200, ...options },
    ).catch(() => null);
    if (!res?.ok || !res.text?.trim()) {
      return { ok: false, error: "The edit did not finish because the local model did not answer. Try a specific edit like “replace two days with three days”." };
    }
    text = res.text.trim().replace(/^```[a-z]*\s*/i, "").replace(/```$/i, "");
    change = "updated the document";
  }

  try {
    fs.writeFileSync(doc.path, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  } catch (err) {
    return { ok: false, error: `I could not save the edit: ${err.message}` };
  }
  let verified = false;
  try {
    verified = fs.readFileSync(doc.path, "utf8").trim() === text.trim();
  } catch {
    verified = false;
  }
  if (!verified) return { ok: false, error: "The file did not match the new text after saving, so the edit is not confirmed." };
  const next = { ...doc, text };
  state.setDoc(userId, next);
  store.save();
  return {
    ok: true,
    say: `I ${change} in ${doc.name}. The file is saved and checked. If Notepad was open, reload it if it asks.`,
    detail: doc.path,
    path: doc.path,
    name: doc.name,
    content: text,
    verified: true,
  };
}

/** Run one explicit desktop text operation after checking the window in front. */
async function runTextOp(store, userId, op, payload = {}) {
  const target = payload.target || payload.app || "";
  const check = await verifyTarget(store, userId, target);
  if (!check.ok) return { ok: false, error: check.error };
  const action = String(op || "").toLowerCase();
  if (action === "select_all") {
    const res = await sendKeys(KEY.selectAll);
    return res.ok ? { ok: true, say: "Selected all the text in the window.", detail: check.window.title } : res;
  }
  if (action === "copy" || action === "copy_selection") {
    const res = await sendKeys(KEY.copy);
    return res.ok ? { ok: true, say: "Copied the selected text.", detail: check.window.title } : res;
  }
  if (action === "cut" || action === "cut_selection") {
    const res = await sendKeys(KEY.cut);
    return res.ok ? { ok: true, say: "Cut the selected text to the clipboard.", detail: check.window.title } : res;
  }
  if (action === "paste") {
    const res = await sendKeys(KEY.paste);
    return res.ok ? { ok: true, say: "Pasted the clipboard into the window.", detail: check.window.title } : res;
  }
  if (action === "undo") {
    const res = await sendKeys(KEY.undo);
    return res.ok ? { ok: true, say: "Undid the last change.", detail: check.window.title } : res;
  }
  if (action === "save") {
    const res = await sendKeys(KEY.save);
    return res.ok ? { ok: true, say: "Sent Save to the window. Check the app for a dialog.", detail: check.window.title } : res;
  }
  if (action === "save_as") {
    const res = await sendKeys(KEY.saveAs);
    return res.ok ? { ok: true, say: "Opened Save As in the window.", detail: check.window.title } : res;
  }
  if (action === "replace_selection" || action === "type") {
    const text = String(payload.text || "").trim();
    if (!text) return { ok: false, error: "What text should I write?" };
    const clip = await setClipboard(text);
    if (!clip.ok) return clip;
    const res = await sendKeys(KEY.paste);
    return res.ok ? { ok: true, say: `Wrote the text into ${check.window.title || "the window"}.`, detail: text.slice(0, 80) } : res;
  }
  if (action === "select_paragraph") {
    // Start of the current paragraph, then select to the start of the next.
    const keys = payload.position === "first" ? `${KEY.home}${KEY.selectNextParagraph}` : `${KEY.startOfParagraph}${KEY.selectNextParagraph}`;
    const res = await sendKeys(keys, 120);
    return res.ok ? { ok: true, say: "Selected the paragraph.", detail: check.window.title } : res;
  }
  if (action === "select_sentence") {
    let words = 10;
    const doc = await currentDocument(store, userId);
    if (doc) {
      const first = String(doc.text || "").replace(/\s+/g, " ").split(/(?<=[.!?])\s+/)[0] || "";
      words = Math.max(2, Math.min(60, countWords(first)));
    }
    const keys = `${KEY.home}${KEY.selectWordRight.replace("{RIGHT}", `{RIGHT ${words}}`)}`;
    const res = await sendKeys(keys, 150);
    return res.ok ? { ok: true, say: "Selected the first sentence.", detail: check.window.title } : res;
  }
  if (action === "open_notepad") {
    const res = await openNotepad("");
    return res.ok ? { ok: true, say: "Opened Notepad.", detail: "notepad.exe" } : res;
  }
  return { ok: false, error: `Unknown text action: ${op}` };
}

module.exports = {
  activeWindow,
  verifyTarget,
  checkTarget,
  parseActiveOutput,
  getClipboard,
  setClipboard,
  sendKeys,
  writeDocument,
  editDocument,
  currentDocument,
  runTextOp,
  templateDocument,
  validateDocument,
  expandParagraph,
  paragraphsOf,
  ordinalIndex,
  openNotepad,
  KEY,
  DEFAULT_TARGETS,
  BLOCKED_PROCS,
};
