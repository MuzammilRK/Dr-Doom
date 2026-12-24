/**
 * RADHA App Registry.
 *
 * One list of applications RADHA knows about on this PC, plus the outside
 * services it can connect to later. A service shows as "not set up" until a
 * real connection exists, so the window never claims a false connection.
 */

const { ps, q } = require("./sys.cjs");

const KNOWN = [
  { key: "chrome", title: "Google Chrome", aliases: ["chrome", "google chrome", "browser"], kind: "browser" },
  { key: "edge", title: "Microsoft Edge", aliases: ["edge", "microsoft edge"], kind: "browser" },
  { key: "whatsapp", title: "WhatsApp", aliases: ["whatsapp", "what's app", "whats app", "whatsapp app", "whatsapp desktop", "wa"], kind: "messaging" },
  { key: "vscode", title: "Visual Studio Code", aliases: ["vs code", "visual studio code", "code"], kind: "developer" },
  { key: "pycharm", title: "PyCharm", aliases: ["pycharm"], kind: "developer" },
  { key: "spotify", title: "Spotify", aliases: ["spotify", "spotify app"], kind: "media" },
  { key: "notepad", title: "Notepad", aliases: ["notepad"], kind: "text" },
  { key: "calculator", title: "Calculator", aliases: ["calculator", "calc"], kind: "tool" },
  { key: "explorer", title: "File Explorer", aliases: ["file explorer", "explorer", "files"], kind: "files" },
  { key: "settings", title: "Settings", aliases: ["windows settings", "settings"], kind: "system" },
  { key: "terminal", title: "Terminal", aliases: ["terminal", "command prompt", "powershell"], kind: "developer" },
  { key: "word", title: "Microsoft Word", aliases: ["word", "microsoft word"], kind: "document" },
  { key: "excel", title: "Microsoft Excel", aliases: ["excel", "microsoft excel"], kind: "document" },
  { key: "notion", title: "Notion", aliases: ["notion"], kind: "notes" },
  { key: "telegram", title: "Telegram", aliases: ["telegram", "telegram app", "telegram desktop"], kind: "messaging" },
  { key: "discord", title: "Discord", aliases: ["discord"], kind: "messaging" },
  { key: "zoom", title: "Zoom", aliases: ["zoom"], kind: "meeting" },
  { key: "vlc", title: "VLC media player", aliases: ["vlc"], kind: "media" },
  { key: "steam", title: "Steam", aliases: ["steam"], kind: "games" },
];

/** Outside services. Only a real, authorised connection should say "connected". */
const CONNECTORS = [
  { id: "whatsapp-personal", title: "WhatsApp (personal)", kind: "messaging", status: "handoff", note: "Opens the chat with your text ready. You press send." },
  { id: "whatsapp-business", title: "WhatsApp Business API", kind: "messaging", status: "not-set-up", note: "Needs a Meta business account and an approved number." },
  { id: "gmail", title: "Gmail", kind: "email", status: "not-set-up", note: "Needs a Google account connection. Mail drafts use your mail app for now." },
  { id: "outlook", title: "Outlook", kind: "email", status: "not-set-up", note: "Needs a Microsoft account connection." },
  { id: "gcal", title: "Google Calendar", kind: "calendar", status: "not-set-up", note: "Needs a Google account connection." },
  { id: "spotify-web", title: "Spotify", kind: "media", status: "not-set-up", note: "Playback control uses Windows media keys today." },
  { id: "github", title: "GitHub", kind: "developer", status: "not-set-up", note: "Needs a GitHub token in Settings." },
  { id: "homeassistant", title: "Home Assistant", kind: "smart-home", status: "not-set-up", note: "Needs your Home Assistant address and token." },
];

let cache = { at: 0, apps: [] };

/** Apps in the Start menu. Cached for ten minutes. */
async function installed() {
  if (cache.apps.length && Date.now() - cache.at < 600000) return cache.apps;
  const res = await ps("Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress");
  if (!res.ok || !res.out) return cache.apps;
  try {
    const raw = JSON.parse(res.out);
    const rows = Array.isArray(raw) ? raw : [raw];
    const apps = rows
      .filter((row) => row && row.Name && row.AppID)
      .map((row) => ({ name: String(row.Name), appId: String(row.AppID) }))
      .filter((row) => !/uninstall/i.test(row.name));
    cache = { at: Date.now(), apps };
    return apps;
  } catch {
    return cache.apps;
  }
}

function normal(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Finds one app. An unclear name returns the options so RADHA can ask.
 * Returns { ok, app } or { ok:false, reason, options }.
 */
async function resolve(name) {
  const wanted = normal(name);
  if (!wanted) return { ok: false, reason: "empty", options: [] };
  const known = KNOWN.find(
    (entry) => entry.key === wanted || entry.aliases.some((alias) => normal(alias) === wanted),
  );
  const apps = await installed();
  const rows = apps.filter((app) => app.name && app.appId);

  const exact = rows.find((app) => normal(app.name) === wanted);
  if (exact) return { ok: true, app: { ...exact, title: exact.name } };

  if (known) {
    const byAlias = rows.find((app) => normal(app.name) === normal(known.title) || normal(app.name).includes(known.key));
    if (byAlias) return { ok: true, app: { ...byAlias, title: byAlias.name } };
  }

  const partial = rows.filter((app) => normal(app.name).includes(wanted) || wanted.includes(normal(app.name)));
  if (partial.length === 1) return { ok: true, app: { ...partial[0], title: partial[0].name } };
  if (partial.length > 1) {
    const appLike = partial.filter((app) => !/help|readme|website|support|documentation/i.test(app.name));
    if (appLike.length === 1) return { ok: true, app: { ...appLike[0], title: appLike[0].name } };
    return { ok: false, reason: "ambiguous", options: partial.slice(0, 5).map((app) => app.name) };
  }

  // Apps that Windows can start but the Start menu does not list.
  const fallback = { notepad: "notepad.exe", calculator: "calc.exe", calc: "calc.exe", paint: "mspaint.exe", explorer: "explorer.exe", settings: "ms-settings:" };
  if (fallback[wanted]) return { ok: true, app: { name: wanted, appId: fallback[wanted], title: name, direct: true } };

  return { ok: false, reason: "not-found", options: [] };
}

async function launch(app) {
  const appId = String(app.appId || "");
  if (!appId) return { ok: false, error: "That app has no start address." };
  if (appId.endsWith(".exe") || appId.startsWith("ms-")) {
    await ps(`Start-Process ${q(appId)}`);
    return { ok: true, detail: `Opened ${app.title || appId}` };
  }
  const res = await ps(`Start-Process explorer.exe ${q(`shell:AppsFolder\\${appId}`)}`);
  return res.ok
    ? { ok: true, detail: `Opened ${app.title || app.name}` }
    : { ok: false, error: `Windows could not start ${app.title || app.name}.` };
}

/** Brings a running window to the front. */
async function focus(name) {
  const found = await resolve(name);
  if (!found.ok) return found;
  const title = found.app.name;
  const script = [
    "$target = " + q(title),
    "$p = Get-Process | Where-Object { $_.MainWindowTitle -and ($_.MainWindowTitle -like ('*' + $target + '*') -or $_.ProcessName -like ('*' + ($target -replace '\\s','') + '*')) } | Select-Object -First 1",
    "if (-not $p) { 'MISS' } else {",
    "  $w = New-Object -ComObject WScript.Shell",
    "  $ok = $w.AppActivate($p.Id)",
    "  if ($ok) { 'OK ' + $p.MainWindowTitle } else { 'MISS' }",
    "}",
  ].join("\n");
  const res = await ps(script);
  const line = res.out.split(/\r?\n/).pop() || "";
  if (line.startsWith("OK ")) return { ok: true, detail: `Switched to ${line.slice(3)}`, app: found.app };
  return { ok: false, reason: "not-running", error: `${title} is not open. Say “open ${title}” first.` };
}

/** minimises, maximises, restores or closes the window in front. */
async function windowAction(action) {
  const map = { minimize: 6, maximize: 3, restore: 9, close: 0 };
  const code = map[String(action || "").toLowerCase()];
  if (code === undefined) return { ok: false, error: "That window action is not allowed." };
  const script = [
    "Add-Type @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public class RadhaWin {",
    "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
    "  [DllImport(\"user32.dll\")] public static extern bool ShowWindowAsync(IntPtr h, int cmd);",
    "  [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h);",
    "}",
    "'@",
    "$h = [RadhaWin]::GetForegroundWindow()",
    "if ($h -eq [IntPtr]::Zero) { 'MISS' } else { if ([RadhaWin]::ShowWindowAsync($h, " + code + ")) { 'OK' } else { 'MISS' } }",
  ].join("\n");
  const res = await ps(script);
  const line = res.out.split(/\r?\n/).pop() || "";
  if (line === "OK") return { ok: true, detail: `${action} done for the window in front.` };
  return { ok: false, error: "I could not change that window." };
}

/** The registry for the Commands screen. */
async function registry() {
  const apps = await installed();
  const rows = KNOWN.map((entry) => {
    const found = apps.find(
      (app) => normal(app.name) === normal(entry.title) || normal(app.name).includes(entry.key),
    );
    return {
      id: entry.key,
      title: entry.title,
      kind: entry.kind,
      status: found ? "installed" : "not-found",
      detail: found ? found.name : "Victor did not find it in the Start menu.",
    };
  });
  return {
    ok: true,
    apps: rows,
    connectors: CONNECTORS,
    installedCount: apps.length,
  };
}

module.exports = { KNOWN, CONNECTORS, installed, resolve, launch, focus, windowAction, registry };
