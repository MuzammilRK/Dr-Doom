const fs = require("fs");
const path = require("path");
const { shell } = require("electron");

const { ps, runFile, q, home, knownFolders, uniquePath, ffmpegPath, desktopPath } = require("./sys.cjs");
const browser = require("./browser.cjs");
const apps = require("./apps.cjs");
const freefall = require("./freefall.cjs");
const { SITES, siteFor, looksLikeUrl } = require("./sites.cjs");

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

async function findFiles(words, exts, limit = 12) {
  const tokens = String(words || "")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1 && !["the", "my", "a", "an", "please", "file", "video", "song"].includes(t));
  if (!tokens.length) return [];
  const regex = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const extList = exts.map((e) => `'*${e}'`).join(",");
  const dirs = knownFolders().map((d) => q(d)).join(",");
  const script = [
    "$dirs = @(" + dirs + ")",
    "$exts = @(" + extList + ")",
    "$hits = @()",
    "foreach ($d in $dirs) {",
    "  if (-not (Test-Path $d)) { continue }",
    "  $hits += Get-ChildItem -Path $d -Recurse -Depth 3 -File -ErrorAction SilentlyContinue |",
    "    Where-Object { $exts -contains $_.Extension.ToLower() -and $_.Name -match " + q(regex) + " } |",
    "    Select-Object -First " + limit,
    "}",
    "$hits | Select-Object -First " + limit + " -ExpandProperty FullName",
  ].join("\n");
  const res = await ps(script);
  if (!res.ok) return [];
  return res.out.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && fs.existsSync(line));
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
      const known = siteFor(target);
      const url = known || looksLikeUrl(target);
      if (!url) return { ok: false, error: `I do not know the site “${target}”. Say the full address.` };
      await shell.openExternal(url);
      return { ok: true, say: `Opened ${target || url} in your browser.`, detail: url };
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
      if (!query) return { ok: false, error: "What should I search for?" };
      await shell.openExternal(`https://www.google.com/search?q=${encodeURIComponent(query)}`);
      return { ok: true, say: `Searching for ${query}.`, detail: query };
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
        return { ok: false, error: `I could not find an app called “${app}” in the Start menu.` };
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
      const known = knownFolders().find((dir) => path.basename(dir).toLowerCase() === name.toLowerCase());
      const target = known || knownFolders().find((dir) => path.basename(dir).toLowerCase().includes(name.toLowerCase()));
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
      const exts = /pdf/.test(kind)
        ? [".pdf"]
        : /doc/.test(kind)
          ? [".docx", ".doc", ".txt", ".md"]
          : /photo|picture|image|screenshot/.test(kind)
            ? [".png", ".jpg", ".jpeg", ".webp"]
            : /video/.test(kind)
              ? VIDEO_EXTS
              : MEDIA_EXTS;
      const extList = exts.map((ext) => `'*${ext}'`).join(",");
      const dirs = knownFolders().map((dir) => q(dir)).join(",");
      const script = [
        "$files = @()",
        "foreach ($d in @(" + dirs + ")) {",
        "  if (-not (Test-Path $d)) { continue }",
        "  $files += Get-ChildItem -Path $d -Recurse -Depth 3 -File -Include " + extList + " -ErrorAction SilentlyContinue",
        "}",
        "$files | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName",
      ].join("\n");
      const res = await ps(script);
      const file = (res.out.split(/\r?\n/).pop() || "").trim();
      if (!file || !fs.existsSync(file)) return { ok: false, error: `I found no recent ${kind} in your folders.` };
      const err = await shell.openPath(file);
      if (err) return { ok: false, error: err };
      return { ok: true, say: `Opened the newest ${kind}: ${path.basename(file)}.`, detail: file };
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
      const files = await findFiles(name, MEDIA_EXTS, 5);
      if (!files.length) return { ok: false, error: `I found no video or song for “${name}” in your folders.` };
      const err = await shell.openPath(files[0]);
      if (err) return { ok: false, error: err };
      return { ok: true, say: `Playing ${path.basename(files[0])}.`, detail: files[0] };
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
      if (raw && fs.existsSync(raw)) {
        const err = await shell.openPath(raw);
        return err ? { ok: false, error: err } : { ok: true, say: `Opened ${path.basename(raw)}.`, detail: raw };
      }
      const files = await findFiles(raw, [".pdf", ".docx", ".doc", ".xlsx", ".xls", ".pptx", ".txt", ".csv", ...MEDIA_EXTS], 5);
      if (!files.length) return { ok: false, error: `I found no file for “${raw}”.` };
      const err = await shell.openPath(files[0]);
      if (err) return { ok: false, error: err };
      return { ok: true, say: `Opened ${path.basename(files[0])}.`, detail: files[0] };
    },
  },
  {
    id: "find_file",
    title: "Find a file",
    level: LEVELS.SAFE,
    args: ["name"],
    examples: ["Find the audit report"],
    async run(ctx, args) {
      const name = String(args.name || "").trim();
      const files = await findFiles(name, [".pdf", ".docx", ".xlsx", ".pptx", ".txt", ".csv", ...MEDIA_EXTS, ".png", ".jpg"], 8);
      if (!files.length) return { ok: false, error: `No file matched “${name}”.` };
      return {
        ok: true,
        say: `I found ${files.length} file${files.length > 1 ? "s" : ""}. The first one is ${path.basename(files[0])}.`,
        detail: files.join("\n"),
        files,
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
      const script = [
        "Set-Clipboard -Value " + q(text),
        "Start-Sleep -Milliseconds 120",
        "$w = New-Object -ComObject WScript.Shell",
        "$w.SendKeys('^v')",
      ].join("\n");
      const res = await ps(script);
      if (!res.ok) return { ok: false, error: res.err || "Typing failed." };
      return { ok: true, say: "Typed it into the window that has focus.", detail: text.slice(0, 80) };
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
      let url;
      if (/whatsapp/.test(app)) {
        url = phone ? `https://wa.me/${phone}?text=${encodeURIComponent(text)}` : `https://web.whatsapp.com/send?text=${encodeURIComponent(text)}`;
      } else if (/telegram/.test(app)) {
        url = `https://t.me/share/url?url=&text=${encodeURIComponent(text)}`;
      } else if (/email|mail/.test(app)) {
        return { ok: false, error: "Use “email someone” for mail." };
      } else {
        url = `https://web.whatsapp.com/send?text=${encodeURIComponent(text)}`;
      }
      await browser.open(url);
      return {
        ok: true,
        say: contact
          ? `The message for ${contact} is ready in the Victor browser. Pick ${contact} in the chat and press send. Victor does not send it for you.`
          : "The message is ready in the Victor browser. Pick the person and press send. Victor does not send it for you.",
        detail: contact ? `${contact} · ${text}` : url,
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
        const files = await findFiles(raw, [".pdf", ".docx", ".xlsx", ".pptx", ".txt", ".png", ".jpg", ...VIDEO_EXTS], 3);
        file = files[0] || "";
      }
      if (!file) return { ok: false, error: `I could not find “${raw}”.` };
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
        const files = await findFiles(raw, VIDEO_EXTS, 3);
        input = files[0] || "";
      }
      if (!input) return { ok: false, error: `I could not find the video “${raw}”.` };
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
      const targets = raw && fs.existsSync(raw) ? [raw] : await findFiles(raw, [".pdf", ".docx", ".txt", ".png", ".jpg", ...MEDIA_EXTS], 3);
      if (!targets.length) return { ok: false, error: `I found nothing to delete for “${raw}”.` };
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
