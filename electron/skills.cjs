const fs = require("fs");
const path = require("path");
const { shell } = require("electron");

const { ps, runFile, q, home, knownFolders, uniquePath, ffmpegPath, desktopPath } = require("./sys.cjs");
const browser = require("./browser.cjs");
const apps = require("./apps.cjs");
const freefall = require("./freefall.cjs");
const { SITES, siteFor, looksLikeUrl } = require("./sites.cjs");
const math = require("./math.cjs");
const web = require("./web.cjs");
const files = require("./files.cjs");
const textEngine = require("./textEngine.cjs");
const comms = require("./comms.cjs");
const state = require("./state.cjs");

/**
 * Skill registry.
 *
 * Each skill is one small, fixed function with known inputs. The model picks a
 * skill and fills the inputs; it never writes a script that runs on the PC.
 * Levels: safe (no ask), sensitive (spoken or button yes), high (yes plus a
 * typed word), blocked (refused, no path around it).
 */

const LEVELS = { SAFE: "safe", SENSITIVE: "sensitive", HIGH: "high", BLOCKED: "blocked" };

const VIDEO_EXTS = [".mp4", ".mkv", ".mov", ".avi", ".webm", ".m4v", ".wmv"];
const MEDIA_EXTS = [...VIDEO_EXTS, ".mp3", ".wav", ".m4a", ".flac", ".aac"];

function cleanName(value) {
  return String(value || "")
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
}

/** Find files in the standard and approved folders. No depth limit and no fixed folder list. */
async function findFiles(ctx, words, exts, limit = 12) {
  const tokens = String(words || "")
    .toLowerCase()
    .split(/[^a-z0-9\u0900-\u097f]+/)
    .filter((t) => t.length > 1 && !["the", "my", "a", "an", "please", "file", "video", "song", "documents", "folder"].includes(t));
  if (!tokens.length) return [];
  const store = ctx?.store;
  if (!store) return [];
  const res = await files.search(store, ctx.userId, tokens.join(" "), { limit: Math.max(limit * 3, 12), content: false });
  return res.files
    .filter((f) => !exts || !exts.length || exts.includes(f.ext))
    .slice(0, limit)
    .map((f) => f.path)
    .filter((p) => fs.existsSync(p));
}

async function firstMatch(ctx, query, exts, limit = 6) {
  const res = await files.search(ctx.store, ctx.userId, query, { limit: Math.max(limit, 8), content: true });
  const rows = res.files.filter((f) => !exts || !exts.length || exts.includes(f.ext));
  return { res, rows };
}

const SKILLS = [
  {
    id: "open_website",
    title: "Open a website",
    level: LEVELS.SAFE,
    args: ["site"],
    examples: ["Open YouTube", "Go to my Gmail"],
    async run(ctx, args) {
      const target = String(args.site || "").trim();
      const bare = target.replace(/^(?:the|my)\s+/i, "").replace(/\s+(?:app|application)$/i, "").trim();
      const known = siteFor(bare) || siteFor(target);
      const url = known || looksLikeUrl(bare);
      if (!url) return { ok: false, error: `I do not know the site “${target}”. Say the full address.` };
      // Messaging and music services often have a desktop app. Use it first.
      const webOnly = /^(?:gmail|email|mail|youtube|youtube music|google|maps|google maps|drive|google drive|docs|google docs|calendar|amazon|flipkart|wikipedia|reddit|x|twitter|github|chatgpt|facebook|instagram|linkedin|netflix|prime|prime video|stackoverflow|stack overflow)$/i.test(bare);
      if (!webOnly) {
        try {
          const found = await apps.resolve(bare);
          if (found.ok) {
            const launched = await apps.launch(found.app);
            if (launched.ok) {
              const msg = launched.detail || `Opened ${target}`;
              return { ok: true, say: /[.!?]$/.test(msg) ? msg : `${msg}.`, detail: found.app.name };
            }
          }
        } catch {
          /* fall back to the browser */
        }
      }
      await shell.openExternal(url);
      const appName = bare || url;
      return { ok: true, say: `Opened ${appName} in your browser.`, detail: url };
    },
  },
  {
    id: "search_web",
    title: "Search the web",
    level: LEVELS.SAFE,
    args: ["query"],
    examples: ["Search the web for train timings"],
    async run(ctx, args) {
      const query = String(args.query || "").trim();
      if (!query) return { ok: false, error: "What should I research?" };
      let prefs = {};
      try {
        prefs = ctx?.store ? ctx.store.profile(ctx.userId).prefs || {} : {};
      } catch {
        prefs = {};
      }
      const res = await web.research(query, { searxngUrl: prefs.webSearxUrl || process.env.DRDOOM_SEARXNG_URL || process.env.SEARXNG_URL || "", limit: 5, read: 2 });
      if (!res.ok) return { ok: false, error: `I could not get web results for “${query}”. ${res.error || ""}`.trim() };
      const lines = res.sources.slice(0, 3).map((s, i) => `${i + 1}. ${s.title}. ${s.snippet}`.slice(0, 280));
      const summary = res.summary || lines.join(" ");
      return {
        ok: true,
        say: `Here is what I found for ${query}. ${summary}`.slice(0, 1400),
        detail: res.sources.map((s) => `${s.title} — ${s.url}`).join("\n"),
        sources: res.sources,
        results: res.results,
      };
    },
  },
  {
    id: "open_app",
    title: "Open an app",
    level: LEVELS.SAFE,
    args: ["app"],
    examples: ["Open Calculator", "Start Spotify"],
    async run(ctx, args) {
      const app = cleanName(args.app || args.name);
      if (!app) return { ok: false, error: "Which app should I open?" };
      const found = await apps.resolve(app);
      if (!found.ok) {
        if (found.reason === "ambiguous") {
          return { ok: false, error: `More than one app matches “${app}”: ${found.options.join(", ")}. Say the full name.` };
        }
        // A known website can still open in the browser. Say why it changed.
        const url = siteFor(app) || siteFor(app.toLowerCase().replace(/\s+(?:app|application)$/i, ""));
        if (url) {
          await shell.openExternal(url);
          return { ok: true, say: `“${app}” is not installed, so I opened the web version in your browser.`, detail: url };
        }
        return { ok: false, error: `I could not find an app called “${app}” in the Start menu, and it has no known website.` };
      }
      const res = await apps.launch(found.app);
      if (!res.ok) return res;
      return { ok: true, say: res.detail || `Opened ${app}.`, detail: found.app.name };
    },
  },
  {
    id: "focus_app",
    title: "Switch to an app",
    level: LEVELS.SAFE,
    args: ["app"],
    examples: ["Switch to VS Code"],
    async run(ctx, args) {
      const name = cleanName(args.app || args.name);
      if (!name) return { ok: false, error: "Which app should I switch to?" };
      return apps.focus(name);
    },
  },
  {
    id: "window_control",
    title: "Minimise, maximise or close a window",
    level: LEVELS.SENSITIVE,
    args: ["action"],
    examples: ["Minimise this window", "Maximise this window"],
    async run(ctx, args) {
      const action = String(args.action || "").toLowerCase();
      const label = { minimize: "Minimised", maximize: "Maximised", restore: "Restored", close: "Closed" }[action];
      if (!label) return { ok: false, error: "I can minimise, maximise or close the window in front." };
      const res = await apps.windowAction(action);
      if (!res.ok) return res;
      return { ok: true, say: `${label} the window in front. Check the app for any unsaved work.`, detail: action };
    },
  },
  {
    id: "open_folder",
    title: "Open a folder",
    level: LEVELS.SAFE,
    args: ["name"],
    examples: ["Open Downloads"],
    async run(ctx, args) {
      const name = String(args.name || "").trim();
      const roots = files.approvedRoots(ctx.store, ctx.userId).map((r) => r.path);
      const all = [...new Set([...knownFolders(), ...roots])];
      const known = all.find((dir) => path.basename(dir).toLowerCase() === name.toLowerCase());
      const target = known || all.find((dir) => path.basename(dir).toLowerCase().includes(name.toLowerCase()));
      if (!target) return { ok: false, error: `I could not find a folder called “${name}”.` };
      const err = await shell.openPath(target);
      if (err) return { ok: false, error: err };
      return { ok: true, say: `Opened ${path.basename(target)}.`, detail: target };
    },
  },
  {
    id: "latest_file",
    title: "Find the latest file",
    level: LEVELS.SAFE,
    args: ["kind"],
    examples: ["Find my latest PDF"],
    async run(ctx, args) {
      const kind = String(args.kind || "file").toLowerCase();
      const hit = await files.latest(ctx.store, ctx.userId, kind);
      if (!hit) return { ok: false, error: `I found no recent ${kind} in your folders.` };
      const checked = files.checkPath(ctx.store, ctx.userId, hit.path);
      if (!checked.ok) return { ok: false, error: checked.error };
      const err = await shell.openPath(hit.path);
      if (err) return { ok: false, error: err };
      state.setFiles(ctx.userId, [hit], kind);
      return { ok: true, say: `Opened the newest ${kind}: ${path.basename(hit.path)}.`, detail: hit.path, files: [hit] };
    },
  },
  {
    id: "create_reminder",
    title: "Set a reminder",
    level: LEVELS.SAFE,
    args: ["text", "when"],
    examples: ["Remind me to call Mom at 7 PM"],
    async run(ctx, args) {
      const text = String(args.text || "").trim();
      if (!text) return { ok: false, error: "What should I remind you about?" };
      const when = args.when ? new Date(String(args.when)) : null;
      if (!when || Number.isNaN(when.getTime())) {
        return { ok: false, error: "Say the time too, for example “remind me to call Mom at 7 PM”." };
      }
      const reminders = Array.isArray(ctx.store.data.reminders) ? ctx.store.data.reminders : [];
      const row = {
        id: `rem-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        userId: ctx.userId,
        text,
        dueAt: when.toISOString(),
        createdAt: new Date().toISOString(),
        done: false,
      };
      ctx.store.data.reminders = [...reminders, row].slice(-200);
      const shown = when.toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
      return { ok: true, say: `Reminder saved for ${shown}: ${text}.`, detail: `${shown} · ${text}` };
    },
  },
  {
    id: "list_reminders",
    title: "List reminders",
    level: LEVELS.SAFE,
    args: [],
    examples: ["Show my reminders"],
    async run(ctx) {
      const rows = (ctx.store.data.reminders || []).filter((row) => !row.done && (!row.userId || row.userId === ctx.userId));
      if (!rows.length) return { ok: true, say: "You have no reminders.", detail: "none" };
      const lines = rows.map((row) => `${new Date(row.dueAt).toLocaleString()} · ${row.text}`);
      return { ok: true, say: `You have ${rows.length} reminder${rows.length > 1 ? "s" : ""}. The next is ${new Date(rows[0].dueAt).toLocaleString()}.`, detail: lines.join("\n") };
    },
  },
  {
    id: "play_media",
    title: "Play a video or song",
    level: LEVELS.SAFE,
    args: ["name"],
    examples: ["Play my holiday video", "Play the safety training clip"],
    async run(ctx, args) {
      const name = String(args.name || "").trim();
      const hits = await findFiles(ctx, name, MEDIA_EXTS, 5);
      if (!hits.length) return { ok: false, error: `I found no video or song for “${name}” in your folders.` };
      const err = await shell.openPath(hits[0]);
      if (err) return { ok: false, error: err };
      return { ok: true, say: `Playing ${path.basename(hits[0])}.`, detail: hits[0] };
    },
  },
  {
    id: "open_file",
    title: "Open a file",
    level: LEVELS.SAFE,
    args: ["name"],
    examples: ["Open my budget sheet"],
    async run(ctx, args) {
      const raw = String(args.path || args.name || "").trim();
      if (!raw) return { ok: false, error: "Which file should I open?" };
      if (args.path || fs.existsSync(raw)) {
        const checked = files.checkPath(ctx.store, ctx.userId, raw);
        if (!checked.ok) return { ok: false, error: checked.error };
        const err = await shell.openPath(checked.path);
        if (err) return { ok: false, error: err };
        return { ok: true, say: `Opened ${path.basename(checked.path)}.`, detail: checked.path };
      }
      const { rows } = await firstMatch(ctx, raw, args.ext ? [`.${String(args.ext).replace(/^\./, "")}`] : null, 8);
      state.setFiles(ctx.userId, rows, raw);
      if (!rows.length) return { ok: false, error: `I found no file for “${raw}” in your approved folders.` };
      const index = Math.max(0, Number(args.index) || 0);
      if (rows.length > 1 && !args.pick) {
        return {
          ok: false,
          error: `I found ${rows.length} files that match: ${rows.slice(0, 5).map((f, i) => `${i + 1}. ${f.name}`).join("; ")}. Which one? Say “open the first file” or give more words.`,
          files: rows,
        };
      }
      const chosen = rows[Math.min(Math.max(0, index), rows.length - 1)];
      const checked = files.checkPath(ctx.store, ctx.userId, chosen.path);
      if (!checked.ok) return { ok: false, error: checked.error };
      const err = await shell.openPath(checked.path);
      if (err) return { ok: false, error: err };
      return { ok: true, say: `Opened ${chosen.name}.`, detail: chosen.path, files: rows };
    },
  },
  {
    id: "find_file",
    title: "Find a file",
    level: LEVELS.SAFE,
    args: ["name"],
    examples: ["Find the audit report"],
    async run(ctx, args) {
      const name = String(args.name || args.query || "").trim();
      if (!name) return { ok: false, error: "What file should I find?" };
      const res = await files.search(ctx.store, ctx.userId, name, { limit: 10, content: true });
      const rows = res.files;
      state.setFiles(ctx.userId, rows, name);
      if (!rows.length) return { ok: false, error: `No file matched “${name}”. I searched: ${files.approvedRoots(ctx.store, ctx.userId).map((r) => r.name).join(", ")}. Add a folder in Settings if the file is elsewhere.` };
      const lines = rows.slice(0, 6).map((f, i) => `${i + 1}. ${f.name}${f.snippet ? ` — ${f.snippet.slice(0, 90)}` : ""}`);
      return {
        ok: true,
        say: `I found ${res.total || rows.length} file${(res.total || rows.length) > 1 ? "s" : ""}. The first one is ${rows[0].name}. Say “open the second file” or “read the entire document”.`,
        detail: rows.map((f) => f.path).join("\n"),
        files: rows,
      };
    },
  },
  {
    id: "create_folder",
    title: "Create a folder",
    level: LEVELS.SAFE,
    args: ["name"],
    examples: ["Make a folder called Project Alpha on my desktop"],
    async run(ctx, args) {
      const name = cleanName(args.name || "Victor folder");
      const base = /document/i.test(args.where || "") ? path.join(home(), "Documents") : desktopPath();
      const target = uniquePath(path.join(base, name));
      fs.mkdirSync(target, { recursive: true });
      return { ok: true, say: `Made the folder ${path.basename(target)} on your desktop.`, detail: target };
    },
  },
  {
    id: "create_note",
    title: "Write a note",
    level: LEVELS.SAFE,
    args: ["text"],
    examples: ["Write a note that says call Priya at five"],
    async run(ctx, args) {
      const text = String(args.text || "").trim();
      if (!text) return { ok: false, error: "What should the note say?" };
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
      const target = uniquePath(path.join(desktopPath(), `Victor note ${stamp}.txt`));
      fs.writeFileSync(target, `${text}\n`, "utf8");
      return { ok: true, say: `Saved a note on your desktop.`, detail: target };
    },
  },
  {
    id: "write_document",
    title: "Write a letter, application or document in Notepad",
    level: LEVELS.SAFE,
    args: ["request"],
    examples: ["Write an application for leave for two days", "Write a letter to the manager about the bill"],
    async run(ctx, args) {
      const request = String(args.request || args.text || "").trim();
      if (!request) return { ok: false, error: "What document should I write?" };
      const res = await textEngine.writeDocument(ctx.store, ctx.userId, request, {});
      if (!res.ok) return res;
      return { ok: true, say: res.say, detail: res.detail, path: res.path, content: res.content, verified: true };
    },
  },
  {
    id: "edit_document",
    title: "Edit or copy the current document",
    level: LEVELS.SAFE,
    args: ["command"],
    examples: ["Make the second paragraph longer", "Copy the final application"],
    async run(ctx, args) {
      const command = String(args.command || args.text || "").trim();
      if (!command) return { ok: false, error: "What should I change?" };
      const res = await textEngine.editDocument(ctx.store, ctx.userId, command, {});
      if (!res.ok) return res;
      return { ok: true, say: res.say, detail: res.detail, path: res.path, content: res.content, verified: true };
    },
  },
  {
    id: "read_file",
    title: "Read, summarise or open a document",
    level: LEVELS.SAFE,
    args: ["name", "path", "mode", "index"],
    examples: ["Read the audit report", "Summarise my latest PDF", "Read the entire document"],
    async run(ctx, args) {
      const raw = String(args.path || args.name || "").trim();
      if (!raw) return { ok: false, error: "Which file should I read?" };
      let target = "";
      let chosenName = path.basename(raw);
      if (raw && raw === args.path && fs.existsSync(raw)) {
        const checked = files.checkPath(ctx.store, ctx.userId, raw);
        if (!checked.ok) return { ok: false, error: checked.error };
        target = checked.path;
      } else {
        const { rows } = await firstMatch(ctx, raw, null, 8);
        state.setFiles(ctx.userId, rows, raw);
        if (!rows.length) return { ok: false, error: `I found no file for “${raw}” in your approved folders.` };
        const index = Math.max(1, Number(args.index) || 1);
        if (rows.length > 1 && !args.index && !args.pick) {
          return {
            ok: false,
            error: `I found ${rows.length} files: ${rows.slice(0, 5).map((f, i) => `${i + 1}. ${f.name}`).join("; ")}. Which one? Say “read the first file” or give more words.`,
            files: rows,
          };
        }
        const chosen = rows[Math.min(index - 1, rows.length - 1)];
        const checked = files.checkPath(ctx.store, ctx.userId, chosen.path);
        if (!checked.ok) return { ok: false, error: checked.error };
        target = chosen.path;
        chosenName = chosen.name;
      }
      const doc = await files.readFile(ctx.store, ctx.userId, target, {});
      if (!doc.ok) return doc;
      state.setDoc(ctx.userId, doc);
      if (!doc.text.trim()) {
        return { ok: false, error: `I opened ${doc.name}, but I found no readable text in it. ${doc.note || ""}`.trim() };
      }
      const mode = String(args.mode || "").toLowerCase();
      if (/summar|overview|short/.test(mode)) {
        const summary = files.summarizeText(doc.text, 5);
        return { ok: true, say: `Summary of ${doc.name}: ${summary}`, detail: doc.path, content: doc.text.slice(0, 4000), path: doc.path, verified: true };
      }
      const preview = doc.text.replace(/\s+/g, " ").trim().slice(0, 420);
      return {
        ok: true,
        say: `I read ${doc.name} (${doc.text.length} characters${doc.pages?.length ? `, ${doc.pages.length} page(s)` : ""}${doc.sheets ? `, ${doc.sheets.length} sheet(s)` : ""}${doc.slides ? `, ${doc.slides.length} slide(s)` : ""}). It starts: ${preview}`,
        detail: doc.path,
        content: doc.text.slice(0, 8000),
        path: doc.path,
        name: doc.name,
        verified: true,
      };
    },
  },
  {
    id: "open_chat",
    title: "Open a WhatsApp chat with a contact",
    level: LEVELS.SAFE,
    args: ["contact"],
    examples: ["Go to Rahul on WhatsApp"],
    async run(ctx, args) {
      const name = String(args.contact || args.name || "").trim();
      if (!name) return { ok: false, error: "Which contact should I open?" };
      const found = comms.resolveContact(ctx.store, ctx.userId, name);
      if (!found.ok) return { ok: false, error: found.error };
      const contact = found.contact;
      if (!contact.phone) return { ok: false, error: `Add a phone number for ${contact.name} in Settings → Contacts first.` };
      const url = comms.whatsappUrl(contact, "");
      await shell.openExternal(url);
      return { ok: true, say: `Opened the WhatsApp chat with ${contact.name}.`, detail: `+${contact.phone}` };
    },
  },
  {
    id: "select_text",
    title: "Select text in the window in front",
    level: LEVELS.SAFE,
    args: ["action", "target"],
    examples: ["Select all text", "Select this paragraph", "Select the first sentence"],
    async run(ctx, args) {
      const res = await textEngine.runTextOp(ctx.store, ctx.userId, String(args.action || "select_all"), { target: args.target || "", position: args.position || "" });
      return res.ok ? { ok: true, say: res.say, detail: res.detail } : res;
    },
  },
  {
    id: "clipboard_edit",
    title: "Copy, cut, paste, undo or save in the window in front",
    level: LEVELS.SENSITIVE,
    args: ["action", "text", "app"],
    examples: ["Copy this", "Paste it here", "Undo that", "Save this document"],
    async run(ctx, args) {
      const res = await textEngine.runTextOp(ctx.store, ctx.userId, String(args.action || "copy"), { text: args.text || "", target: args.app || args.target || "" });
      return res.ok ? { ok: true, say: res.say, detail: res.detail } : res;
    },
  },
  {
    id: "screenshot",
    title: "Take a screenshot",
    level: LEVELS.SAFE,
    args: [],
    examples: ["Take a screenshot"],
    async run() {
      const script = [
        "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
        "$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
        "$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height",
        "$g = [System.Drawing.Graphics]::FromImage($bmp)",
        "$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)",
        "$dir = Join-Path $env:USERPROFILE 'Pictures\\Victor'",
        "New-Item -ItemType Directory -Force -Path $dir | Out-Null",
        "$f = Join-Path $dir ('shot-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.png')",
        "$bmp.Save($f)",
        "Write-Output $f",
      ].join("\n");
      const res = await ps(script);
      const file = res.out.split(/\r?\n/).pop() || "";
      if (!res.ok || !file) return { ok: false, error: "The screenshot failed." };
      return { ok: true, say: "Screenshot saved in Pictures, in the Victor folder.", detail: file };
    },
  },
  {
    id: "volume",
    title: "Change the volume",
    level: LEVELS.SAFE,
    args: ["action"],
    examples: ["Volume up", "Mute the sound"],
    async run(ctx, args) {
      const action = String(args.action || "up").toLowerCase();
      if (action === "set") {
        const percent = Math.max(0, Math.min(100, Number(args.percent) || 0));
        // Windows media keys move the volume by about 2 percent each step.
        // Go to zero first, then step up to the asked level.
        const script = [
          "$w = New-Object -ComObject WScript.Shell",
          "for ($i = 0; $i -lt 50; $i++) { $w.SendKeys([char]174) }",
          "for ($i = 0; $i -lt " + Math.round(percent / 2) + "; $i++) { $w.SendKeys([char]175); Start-Sleep -Milliseconds 25 }",
        ].join("\n");
        const res = await ps(script);
        if (!res.ok) return { ok: false, error: res.err || "The volume key did not work." };
        return { ok: true, say: `Volume set to about ${percent} percent.`, detail: `${percent}%` };
      }
      const map = { up: 175, down: 174, mute: 173 };
      const code = map[action] || map.up;
      const times = Math.min(10, Math.max(1, Number(args.steps) || (action === "up" || action === "down" ? 4 : 1)));
      const script = `$w = New-Object -ComObject WScript.Shell\nfor ($i = 0; $i -lt ${times}; $i++) { $w.SendKeys([char]${code}); Start-Sleep -Milliseconds 60 }`;
      const res = await ps(script);
      if (!res.ok) return { ok: false, error: res.err || "The volume key did not work." };
      return { ok: true, say: `Volume ${action}.`, detail: action };
    },
  },
  {
    id: "media_control",
    title: "Control playback",
    level: LEVELS.SAFE,
    args: ["action"],
    examples: ["Pause the video", "Next track"],
    async run(ctx, args) {
      const map = { play_pause: 179, next: 176, previous: 177 };
      const action = String(args.action || "play_pause").toLowerCase();
      const code = map[action] || map.play_pause;
      const res = await ps(`$w = New-Object -ComObject WScript.Shell\n$w.SendKeys([char]${code})`);
      if (!res.ok) return { ok: false, error: "The media key did not work." };
      return { ok: true, say: `${action.replace("_", " ")} sent.`, detail: action };
    },
  },
  {
    id: "lock_pc",
    title: "Lock the PC",
    level: LEVELS.SAFE,
    args: [],
    examples: ["Lock my PC"],
    async run() {
      await runFile("rundll32.exe", ["user32.dll,LockWorkStation"]);
      return { ok: true, say: "Locked.", detail: "lock" };
    },
  },
  {
    id: "set_theme",
    title: "Dark or light mode",
    level: LEVELS.SENSITIVE,
    args: ["mode"],
    examples: ["Turn on dark mode", "Use light mode"],
    async run(ctx, args) {
      const dark = /dark|night/i.test(String(args.mode || ""));
      const value = dark ? 0 : 1;
      const script = [
        "$k = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'",
        `Set-ItemProperty -Path $k -Name AppsUseLightTheme -Value ${value}`,
        `Set-ItemProperty -Path $k -Name SystemUsesLightTheme -Value ${value}`,
        "Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue",
        "'ok'",
      ].join("\n");
      const res = await ps(script);
      if (!res.ok) return { ok: false, error: res.err || "Windows refused the change." };
      return {
        ok: true,
        say: `${dark ? "Dark" : "Light"} mode is on for Windows. Victor's own theme can follow it in Settings.`,
        detail: dark ? "dark" : "light",
        undo: { skill: "set_theme", args: { mode: dark ? "light" : "dark" } },
      };
    },
  },
  {
    id: "open_settings",
    title: "Open a Windows settings page",
    level: LEVELS.SENSITIVE,
    args: ["page"],
    examples: ["Open Wi-Fi settings", "Open display settings"],
    async run(ctx, args) {
      const pages = {
        wifi: "network-wifi",
        network: "network",
        bluetooth: "bluetooth",
        display: "display",
        sound: "sound",
        power: "batterysaver",
        updates: "windowsupdate",
        privacy: "privacy",
        apps: "appsfeatures",
        accounts: "yourinfo",
      };
      const key = Object.keys(pages).find((k) => String(args.page || "").toLowerCase().includes(k)) || "home";
      await shell.openExternal(`ms-settings:${pages[key] || ""}`);
      return { ok: true, say: `Opened ${key} settings.`, detail: key };
    },
  },
  {
    id: "type_text",
    title: "Type text in the open window",
    level: LEVELS.SENSITIVE,
    args: ["text"],
    examples: ["Type the meeting notes in Notepad"],
    async run(ctx, args) {
      const text = String(args.text || "").trim();
      if (!text) return { ok: false, error: "What should I type?" };
      const res = await textEngine.runTextOp(ctx.store, ctx.userId, "type", { text, target: args.app || args.target || "" });
      if (!res.ok) return res;
      return { ok: true, say: res.say, detail: res.detail || text.slice(0, 80) };
    },
  },
  {
    id: "press_keys",
    title: "Press keys",
    level: LEVELS.SENSITIVE,
    args: ["keys"],
    examples: ["Press Enter", "Press Control S"],
    async run(ctx, args) {
      const raw = String(args.keys || "").trim();
      if (!raw) return { ok: false, error: "Which keys?" };
      const map = { enter: "{ENTER}", tab: "{TAB}", escape: "{ESC}", esc: "{ESC}", space: " ", backspace: "{BACKSPACE}", delete: "{DELETE}", up: "{UP}", down: "{DOWN}", left: "{LEFT}", right: "{RIGHT}" };
      const key = raw.toLowerCase();
      const send = map[key] || (key.startsWith("control ") ? `^${key.slice(8)}` : key.startsWith("alt ") ? `%${key.slice(4)}` : raw);
      const res = await ps(`$w = New-Object -ComObject WScript.Shell\n$w.SendKeys(${q(send)})`);
      if (!res.ok) return { ok: false, error: "The keys were not sent." };
      return { ok: true, say: `Pressed ${raw}.`, detail: send };
    },
  },
  {
    id: "send_email",
    title: "Write an email",
    level: LEVELS.SENSITIVE,
    args: ["to", "subject", "body"],
    examples: ["Email Priya the weekly report"],
    async run(ctx, args) {
      const to = String(args.to || "").trim();
      if (!to || !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(to)) {
        return { ok: false, error: "I need the full email address. Say it again, or add the person to your contacts in Settings." };
      }
      const subject = String(args.subject || "From Victor").slice(0, 140);
      const body = String(args.body || "");
      const link = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      await shell.openExternal(link);
      return {
        ok: true,
        say: `Your mail app is open with a message to ${to}. Press send there. Victor never sends mail on its own.`,
        detail: `${to} · ${subject}`,
      };
    },
  },
  {
    id: "send_message",
    title: "Write a chat message",
    level: LEVELS.SENSITIVE,
    args: ["app", "text"],
    examples: ["Message Arun on WhatsApp that I am late"],
    async run(ctx, args) {
      const text = String(args.text || "").trim();
      if (!text) return { ok: false, error: "What should the message say?" };
      const app = String(args.app || "whatsapp").toLowerCase();
      const contact = String(args.contact || "").trim();
      const phone = String(args.phone || "").replace(/[^\d]/g, "");
      if (/email|mail/.test(app)) return { ok: false, error: "Use “email someone” for mail." };
      if (/telegram/.test(app)) {
        const url = `https://t.me/share/url?url=&text=${encodeURIComponent(text)}`;
        await shell.openExternal(url);
        return { ok: true, say: "Telegram is open with the approved text ready. Pick the chat and press send yourself. Victor did not send it.", detail: url };
      }
      if (!phone) {
        return {
          ok: false,
          error: contact
            ? `I need ${contact}'s phone number with country code before I can open the exact chat. Add it in Settings → Contacts.`
            : "I need the contact name and phone number with country code before I can open the exact chat.",
        };
      }
      if (phone.length < 8 || phone.length > 15) return { ok: false, error: "That phone number does not look right. Include the country code." };
      const url = comms.whatsappUrl({ phone }, text);
      await shell.openExternal(url);
      return {
        ok: true,
        say: `${contact ? `WhatsApp for ${contact}` : "WhatsApp"} is open with the approved message ready in the chat. Press send there yourself. Victor did not press send and cannot confirm delivery.`,
        detail: `${contact || phone} · ${text}`,
        sent: false,
      };
    },
  },
  {
    id: "upload_file",
    title: "Upload a file to a website",
    level: LEVELS.SENSITIVE,
    args: ["site", "file"],
    examples: ["Upload the report to Drive"],
    async run(ctx, args) {
      const raw = String(args.file || args.name || "").trim();
      let file = raw && fs.existsSync(raw) ? raw : "";
      if (!file) {
        const hits = await findFiles(ctx, raw, [".pdf", ".docx", ".xlsx", ".pptx", ".txt", ".png", ".jpg", ...VIDEO_EXTS], 3);
        file = hits[0] || "";
      }
      if (!file) return { ok: false, error: `I could not find “${raw}”.` };
      const checkedFile = files.checkPath(ctx.store, ctx.userId, file);
      if (!checkedFile.ok) return { ok: false, error: checkedFile.error };
      file = checkedFile.path;
      const target = siteFor(args.site) || looksLikeUrl(args.site);
      if (target) await browser.open(target);
      const res = await browser.uploadFile(file);
      if (!res.ok) return res;
      return { ok: true, say: `Added ${path.basename(file)} to the page. Check it, then press the page's send button.`, detail: file };
    },
  },
  {
    id: "browser_open",
    title: "Open a page in the Victor browser",
    level: LEVELS.SAFE,
    args: ["site"],
    examples: ["Open wikipedia in the Victor browser"],
    async run(ctx, args) {
      const target = siteFor(args.site) || looksLikeUrl(args.site);
      if (!target) return { ok: false, error: "That does not look like a web address." };
      const res = await browser.open(target);
      return res.ok ? { ...res, say: "Opened in the Victor browser." } : res;
    },
  },
  {
    id: "browser_click",
    title: "Click a control in the Victor browser",
    level: LEVELS.SENSITIVE,
    args: ["text"],
    examples: ["Click the upload button"],
    async run(ctx, args) {
      if (!browser.status().open) return { ok: false, error: "The Victor browser is not open yet." };
      return browser.click(args.text);
    },
  },
  {
    id: "browser_type",
    title: "Type in the Victor browser",
    level: LEVELS.SENSITIVE,
    args: ["text"],
    examples: ["Type the subject in the page"],
    async run(ctx, args) {
      if (!browser.status().open) return { ok: false, error: "The Victor browser is not open yet." };
      return browser.typeText(args.text);
    },
  },
  {
    id: "trim_video",
    title: "Trim a video",
    level: LEVELS.SENSITIVE,
    args: ["file", "start", "duration"],
    examples: ["Trim the first 10 seconds off the holiday video"],
    async run(ctx, args) {
      const ffmpeg = ffmpegPath();
      if (!ffmpeg || !fs.existsSync(ffmpeg)) return { ok: false, error: "The video tool is missing from this build." };
      const raw = String(args.file || args.name || "").trim();
      let input = raw && fs.existsSync(raw) ? raw : "";
      if (!input) {
        const hits = await findFiles(ctx, raw, VIDEO_EXTS, 3);
        input = hits[0] || "";
      }
      if (!input) return { ok: false, error: `I could not find the video “${raw}”.` };
      const checkedVideo = files.checkPath(ctx.store, ctx.userId, input);
      if (!checkedVideo.ok) return { ok: false, error: checkedVideo.error };
      input = checkedVideo.path;
      const start = Math.max(0, Number(args.start) || 0);
      const duration = Number(args.duration) || 0;
      const out = uniquePath(path.join(path.dirname(input), `${path.basename(input, path.extname(input))} (edited)${path.extname(input)}`));
      const ffArgs = ["-y", "-ss", String(start), "-i", input];
      if (duration > 0) ffArgs.push("-t", String(duration));
      ffArgs.push("-c", "copy", out);
      const res = await runFile(ffmpeg, ffArgs, { timeout: 180000 });
      if (!res.ok || !fs.existsSync(out)) return { ok: false, error: `The video edit failed. ${res.err.slice(0, 160)}` };
      return { ok: true, say: `Saved the edited video as ${path.basename(out)}. Your original is untouched.`, detail: out };
    },
  },
  {
    id: "delete_file",
    title: "Delete files to the Recycle Bin",
    level: LEVELS.HIGH,
    args: ["name"],
    examples: ["Delete the old drafts"],
    async run(ctx, args) {
      const raw = String(args.path || args.name || "").trim();
      const targets = raw && fs.existsSync(raw) ? [raw] : await findFiles(ctx, raw, [".pdf", ".docx", ".txt", ".png", ".jpg", ...MEDIA_EXTS], 3);
      if (!targets.length) return { ok: false, error: `I found nothing to delete for “${raw}”.` };
      for (const target of targets) {
        const checkedTarget = files.checkPath(ctx.store, ctx.userId, target);
        if (!checkedTarget.ok) return { ok: false, error: checkedTarget.error };
      }
      const script = [
        "Add-Type -AssemblyName Microsoft.VisualBasic",
        ...targets.map((file) =>
          fs.statSync(file).isDirectory()
            ? `[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(${q(file)},'OnlyErrorDialogs','SendToRecycleBin')`
            : `[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(${q(file)},'OnlyErrorDialogs','SendToRecycleBin')`,
        ),
        "'ok'",
      ].join("\n");
      const res = await ps(script);
      if (!res.ok) return { ok: false, error: res.err || "Windows refused the delete." };
      return { ok: true, say: `Moved ${targets.length} item${targets.length > 1 ? "s" : ""} to the Recycle Bin.`, detail: targets.join("\n") };
    },
  },
  {
    id: "freefall_plan",
    title: "Plan a desktop task with Freefall",
    level: LEVELS.SAFE,
    args: ["task"],
    examples: ["Freefall plan scroll down and open the Start menu"],
    async run(ctx, args) {
      return freefall.runTask(ctx.store, ctx.userId, { task: args.task, live: false });
    },
  },
  {
    id: "freefall_agent",
    title: "Do a desktop task with Freefall (live)",
    level: LEVELS.HIGH,
    args: ["task"],
    examples: ["Use Freefall to open Notepad and type hello"],
    async run(ctx, args) {
      return freefall.runTask(ctx.store, ctx.userId, { task: args.task, live: true });
    },
  },
  {
    id: "freefall_status",
    title: "Check the Freefall desktop agent",
    level: LEVELS.SAFE,
    args: [],
    examples: ["Freefall status"],
    async run() {
      const info = await freefall.status();
      if (info.ready) return { ok: true, say: "Freefall is ready.", detail: `python: ${info.python}` };
      return { ok: false, error: info.error || "Freefall is not ready." };
    },
  },
  {
    id: "calculate",
    title: "Calculate or convert units",
    level: LEVELS.SAFE,
    args: ["expression"],
    examples: ["Calculate 12 times 8", "Convert 10 km to miles"],
    async run(ctx, args) {
      const raw = String(args.expression || args.text || args.query || "").trim();
      const res = math.evaluate(raw);
      if (!res || !res.ok) return { ok: false, error: `I could not read “${raw}” as a sum. Try “calculate 12 times 8”.` };
      return { ok: true, say: res.text, detail: res.text };
    },
  },
  {
    id: "play_youtube",
    title: "Search YouTube",
    level: LEVELS.SAFE,
    args: ["query"],
    examples: ["Play Arijit Singh songs on YouTube"],
    async run(ctx, args) {
      const query = String(args.query || "").trim();
      if (!query) return { ok: false, error: "What should I play on YouTube?" };
      const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
      await shell.openExternal(url);
      return { ok: true, say: `Opened YouTube results for ${query}. Pick the one you want.`, detail: url };
    },
  },
  {
    id: "clipboard_read",
    title: "Read the clipboard",
    level: LEVELS.SAFE,
    args: [],
    examples: ["What is on my clipboard"],
    async run() {
      const res = await ps("Get-Clipboard -Raw");
      if (!res.ok) return { ok: false, error: res.err || "Windows did not give me the clipboard." };
      const text = String(res.out || "").trim();
      if (!text) return { ok: true, say: "Your clipboard is empty.", detail: "" };
      return { ok: true, say: `Your clipboard says: ${text.slice(0, 300)}`, detail: text.slice(0, 2000) };
    },
  },
  {
    id: "clipboard_write",
    title: "Copy text to the clipboard",
    level: LEVELS.SENSITIVE,
    args: ["text"],
    examples: ["Copy hello world to clipboard"],
    async run(ctx, args) {
      const text = String(args.text || "").trim();
      if (!text) return { ok: false, error: "What should I copy?" };
      const res = await ps("Set-Clipboard -Value " + q(text));
      if (!res.ok) return { ok: false, error: res.err || "Windows refused the clipboard change." };
      return { ok: true, say: "Copied to your clipboard.", detail: text.slice(0, 120) };
    },
  },
  {
    id: "close_app",
    title: "Close an app",
    level: LEVELS.SENSITIVE,
    args: ["app"],
    examples: ["Close Spotify"],
    async run(ctx, args) {
      const name = cleanName(args.app || args.name);
      if (!name) return { ok: false, error: "Which app should I close?" };
      const found = await apps.resolve(name);
      if (!found.ok) return { ok: false, error: `I could not find an app called “${name}”.` };
      const focused = await apps.focus(name);
      if (!focused.ok) return { ok: false, error: `${found.app.name} is not open, so there is nothing to close.` };
      const closed = await apps.windowAction("close");
      if (!closed.ok) return closed;
      return { ok: true, say: `Asked ${found.app.name} to close. Check it for unsaved work.`, detail: found.app.name };
    },
  },
  {
    id: "system_power",
    title: "Sleep, restart or shut down the PC",
    level: LEVELS.SENSITIVE,
    args: ["action"],
    examples: ["Shut down my PC", "Restart the computer"],
    async run(ctx, args) {
      const action = String(args.action || "").toLowerCase();
      const map = {
        sleep: ["rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"]],
        shutdown: ["shutdown.exe", ["/s", "/t", "0"]],
        restart: ["shutdown.exe", ["/r", "/t", "0"]],
      };
      const entry = map[action];
      if (!entry) return { ok: false, error: "I can sleep, restart or shut down the PC." };
      const res = await runFile(entry[0], entry[1], { timeout: 10000 });
      if (!res.ok) return { ok: false, error: res.err || `Windows refused the ${action} command.` };
      return {
        ok: true,
        say: action === "sleep" ? "Sleeping now." : action === "restart" ? "Restarting now." : "Shutting down now.",
        detail: action,
      };
    },
  },
  {
    id: "refuse",
    title: "Blocked action",
    level: LEVELS.BLOCKED,
    args: [],
    examples: ["Read my saved passwords", "Turn off antivirus"],
    async run() {
      return {
        ok: false,
        error:
          "I will not do that. Passwords, antivirus, payments and admin prompts are closed to me. I can open the right Windows page so you can do it yourself.",
      };
    },
  },
];

const byId = new Map(SKILLS.map((skill) => [skill.id, skill]));

function list() {
  return SKILLS.filter((skill) => skill.level !== LEVELS.BLOCKED).map((skill) => ({
    id: skill.id,
    title: skill.title,
    level: skill.level,
    args: skill.args,
    examples: skill.examples,
  }));
}

function find(id) {
  return byId.get(id) || null;
}

async function checkSystem() {
  const psInfo = await ps("$PSVersionTable.PSVersion.ToString()");
  const apps = await ps("(Get-StartApps | Measure-Object).Count");
  const ffmpeg = ffmpegPath();
  const ffmpegOk = !!(ffmpeg && fs.existsSync(ffmpeg));
  return {
    powershell: psInfo.ok ? psInfo.out.split(/\r?\n/)[0] : "",
    startApps: Number(apps.out) || 0,
    ffmpeg: ffmpegOk,
    browser: browser.status(),
    folders: knownFolders().length,
    freefall: await freefall.status(),
  };
}

module.exports = { SKILLS, LEVELS, list, find, checkSystem, findFiles, siteFor, looksLikeUrl };
