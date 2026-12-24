/**
 * Victor File Intelligence Engine.
 *
 * Finds, opens, reads and indexes files in the standard folders and in the
 * folders and drives the user approves. All filesystem access stays in the
 * main process. Protected areas (Windows, AppData, credential stores) are
 * always refused, and symlink escapes are blocked with realpath checks.
 *
 * Uses only Node built-ins: no extra package is needed for discovery or
 * indexing. An index is kept per app data folder and refreshed on demand.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { knownFolders, uniquePath } = require("./sys.cjs");
const { extractFromFile } = require("./extract.cjs");

const INDEX_VERSION = 2;
const MAX_DEPTH = 12;
const MAX_FILES = 60000;
const MAX_PER_ROOT = 20000;
const MAX_READ_BYTES = 40 * 1024 * 1024;
const MAX_TEXT_CHARS = 200000;
const MAX_INDEX_DOCS = 60;
const CONTENT_EXTS = new Set([
  ".txt", ".md", ".csv", ".json", ".html", ".htm", ".xml", ".log", ".js", ".ts", ".tsx", ".jsx", ".py",
  ".c", ".cpp", ".h", ".java", ".cs", ".go", ".rs", ".sql", ".yml", ".yaml", ".ini", ".docx", ".pdf",
  ".xlsx", ".pptx", ".rtf",
]);
const TEXT_EXTS = new Set([
  ".txt", ".md", ".csv", ".json", ".html", ".htm", ".xml", ".log", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".py", ".c", ".cpp", ".h", ".hpp", ".java", ".cs", ".go", ".rs", ".sql", ".yml", ".yaml", ".ini", ".cfg",
  ".conf", ".toml", ".sh", ".bat", ".ps1", ".css", ".scss", ".vue", ".svelte", ".rb", ".php", ".swift", ".kt",
]);
const SKIP_DIRS = new Set([
  "windows", "program files", "program files (x86)", "programdata", "$recycle.bin", "system volume information",
  "recovery", "appdata", "application data", "local settings", "node_modules", ".git", ".svn", ".hg", "__pycache__",
  ".venv", "venv", "site-packages", "cache", "caches", ".cache", "temp", "tmp", ".ssh", ".gnupg", ".aws", ".azure",
  ".kube", ".docker", "microsoft", "packages", "winsxs", "config.msi", "perflogs", "msocache",
]);
const PROTECTED_FILE = /(?:^|[\\/])(?:ntuser\.dat|sam|system|security|software|default)(?:$|[\\/])|\.kdbx$|\.key$|\.pem$|\.pfx$|\.p12$|\.keystore$|^id_(?:rsa|ed25519)/i;
const SECRET_NAME = /^(?:passwords?|credentials?|secrets?|tokens?)(?:\.|$)/i;
const STOP = new Set(["the", "a", "an", "my", "me", "please", "file", "files", "document", "documents", "about", "of", "for", "in", "on", "to", "find", "open", "read", "show", "search", "and", "latest", "recent"]);
const KIND_EXTS = {
  pdf: [".pdf"],
  doc: [".docx", ".doc", ".odt", ".rtf", ".txt", ".md"],
  docx: [".docx", ".doc"],
  word: [".docx", ".doc", ".odt", ".rtf"],
  spreadsheets: [".xlsx", ".xls", ".csv", ".ods"],
  excel: [".xlsx", ".xls", ".csv", ".ods"],
  sheet: [".xlsx", ".xls", ".csv"],
  presentation: [".pptx", ".ppt", ".odp"],
  powerpoint: [".pptx", ".ppt", ".odp"],
  ppt: [".pptx", ".ppt"],
  slides: [".pptx", ".ppt"],
  image: [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff"],
  photo: [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff"],
  picture: [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff"],
  screenshot: [".png", ".jpg", ".jpeg", ".webp"],
  video: [".mp4", ".mkv", ".mov", ".avi", ".webm", ".m4v", ".wmv"],
  audio: [".mp3", ".wav", ".m4a", ".flac", ".aac"],
  music: [".mp3", ".wav", ".m4a", ".flac", ".aac"],
  text: [".txt", ".md", ...TEXT_EXTS],
  code: [".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".c", ".cpp", ".h", ".java", ".cs", ".go", ".rs", ".html", ".css", ".sql"],
  zip: [".zip"],
};
const ALL_DOC_EXTS = [
  ".pdf", ".docx", ".doc", ".odt", ".rtf", ".xlsx", ".xls", ".csv", ".pptx", ".ppt", ".txt", ".md", ".json", ".html",
  ".htm", ".xml", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".mp4", ".mkv", ".mov", ".avi", ".webm",
  ".mp3", ".wav", ".m4a", ".zip",
];

function norm(p) {
  return path.resolve(String(p || "")).replace(/[\\/]+$/, "").toLowerCase();
}

function isInside(child, parent) {
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p + path.sep);
}

function isProtectedPath(target) {
  const resolved = path.resolve(target);
  const parts = resolved.split(/[\\/]+/).filter(Boolean);
  // Ignore the drive letter itself.
  for (let i = 1; i < parts.length; i++) {
    if (SKIP_DIRS.has(parts[i].toLowerCase())) return true;
  }
  return PROTECTED_FILE.test(resolved) || SECRET_NAME.test(path.basename(resolved));
}

function realOrNull(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function defaultRoots() {
  const roots = knownFolders();
  if (os.platform() !== "win32") {
    roots.push(os.homedir());
  }
  return roots;
}

function approvedRoots(store, userId, options = {}) {
  let extra = [];
  let prefs = {};
  try {
    prefs = store.profile(userId).prefs || {};
    extra = Array.isArray(prefs.approvedFolders) ? prefs.approvedFolders : [];
  } catch {
    extra = [];
  }
  const includeDefaults =
    options.defaults !== false && options.onlyApproved !== true && prefs.indexDefaultFolders !== false;
  // User-approved folders come first so a huge Downloads folder cannot starve them.
  const dirs = [...extra, ...(includeDefaults ? defaultRoots() : [])];
  const out = [];
  const seen = new Set();
  for (const dir of dirs) {
    const raw = String(dir || "").trim();
    if (!raw) continue;
    let real;
    try {
      real = fs.realpathSync(raw);
      if (!fs.statSync(real).isDirectory()) continue;
    } catch {
      continue;
    }
    if (isProtectedPath(real) || isProtectedPath(raw)) continue;
    const key = norm(real);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: real, name: path.basename(real) || real, kind: extra.some((e) => norm(e) === key) ? "approved" : "standard" });
  }
  return out;
}

async function listDrives() {
  if (os.platform() !== "win32") {
    return [{ path: "/", name: "Root", label: "", type: "drive", size: 0, free: 0, ready: true, approved: false }];
  }
  const { ps } = require("./sys.cjs");
  const res = await ps(
    "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,VolumeName,DriveType,Size,FreeSpace | ConvertTo-Json -Compress",
  );
  if (!res.ok || !res.out) return [];
  try {
    const raw = JSON.parse(res.out);
    const rows = Array.isArray(raw) ? raw : [raw];
    const labels = { 2: "removable", 3: "fixed", 4: "network", 5: "optical" };
    return rows
      .filter((d) => d && d.DeviceID)
      .map((d) => ({
        path: `${d.DeviceID}\\`,
        name: d.DeviceID,
        label: String(d.VolumeName || ""),
        type: labels[Number(d.DriveType)] || "drive",
        size: Number(d.Size) || 0,
        free: Number(d.FreeSpace) || 0,
        ready: Number(d.Size) > 0,
      }));
  } catch {
    return [];
  }
}

function approveFolder(store, userId, folderPath) {
  const raw = String(folderPath || "").trim();
  if (!raw) return { ok: false, error: "Choose a folder first." };
  let real;
  try {
    real = fs.realpathSync(raw);
    if (!fs.statSync(real).isDirectory()) return { ok: false, error: "That path is not a folder." };
  } catch {
    return { ok: false, error: "That folder does not exist or cannot be opened." };
  }
  if (isProtectedPath(real)) {
    return { ok: false, error: "That folder is protected (Windows, AppData or a credential store). Victor will not index it." };
  }
  if (isProtectedPath(raw)) return { ok: false, error: "That folder is protected. Victor will not index it." };
  const systemRoot = `${process.env.SystemDrive || "C:"}\\`.toLowerCase();
  if (norm(real) === norm(systemRoot)) {
    return { ok: false, error: "Approve a folder on the system drive instead of the whole drive, so Windows internals stay out." };
  }
  const profile = store.profile(userId);
  const list = Array.isArray(profile.prefs.approvedFolders) ? [...profile.prefs.approvedFolders] : [];
  if (!list.some((p) => norm(p) === norm(real))) list.push(real);
  profile.prefs.approvedFolders = list.slice(0, 40);
  store.save();
  return { ok: true, folders: approvedRoots(store, userId) };
}

function removeApproved(store, userId, folderPath) {
  const profile = store.profile(userId);
  const list = Array.isArray(profile.prefs.approvedFolders) ? profile.prefs.approvedFolders : [];
  profile.prefs.approvedFolders = list.filter((p) => norm(p) !== norm(folderPath));
  store.save();
  return { ok: true, folders: approvedRoots(store, userId) };
}

/* ---------------- Index ---------------- */

function indexPath(store) {
  return path.join(store.dir, "victor-file-index.json");
}

function loadIndex(store) {
  try {
    const data = JSON.parse(fs.readFileSync(indexPath(store), "utf8"));
    if (data && data.version === INDEX_VERSION && Array.isArray(data.files)) {
      data.content = data.content && typeof data.content === "object" ? data.content : {};
      return data;
    }
  } catch {
    /* first run */
  }
  return { version: INDEX_VERSION, builtAt: 0, roots: [], files: [], content: {}, truncated: false };
}

function saveIndex(store, index) {
  try {
    fs.writeFileSync(indexPath(store), JSON.stringify(index));
  } catch {
    /* an index write failure must not break a search */
  }
}

let building = null;
const statusMap = new Map();

function indexStatus(store, userId) {
  const key = userId || "local";
  const index = loadIndex(store);
  return {
    ok: true,
    building: !!building,
    files: index.files.length,
    contentIndexed: Object.keys(index.content || {}).length,
    builtAt: index.builtAt || null,
    truncated: !!index.truncated,
    lastError: statusMap.get(key)?.error || "",
    roots: approvedRoots(store, userId),
  };
}

async function rebuildIndex(store, userId, options = {}) {
  const key = userId || "local";
  if (building) return building;
  building = (async () => {
    const started = Date.now();
    const roots = approvedRoots(store, userId, { defaults: options.defaults }).map((r) => r.path);
    let approvedSet = new Set();
    try {
      const extra = store.profile(userId).prefs?.approvedFolders || [];
      approvedSet = new Set(extra.map((p) => norm(p)));
    } catch {
      approvedSet = new Set();
    }
    const prev = loadIndex(store);
    const prevByPath = new Map((prev.files || []).map((f) => [norm(f.path), f]));
    const content = { ...(prev.content || {}) };
    const files = [];
    let truncated = false;
    // One queue per root, served in turn, so one large folder cannot take the
    // whole file limit before the other roots are visited.
    const lanes = roots.map((root) => ({ root, queue: [{ dir: root, depth: 0 }], count: 0 }));
    const seenDirs = new Set();
    let active = true;
    while (active && files.length < MAX_FILES) {
      active = false;
      for (const lane of lanes) {
        if (lane.count >= MAX_PER_ROOT) {
          if (lane.queue.length) {
            truncated = true;
            lane.queue = [];
          }
          continue;
        }
        const item = lane.queue.shift();
        if (!item) continue;
        active = true;
        const { dir, depth } = item;
        const real = realOrNull(dir);
        if (!real || seenDirs.has(norm(real))) continue;
        seenDirs.add(norm(real));
        let entries;
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (files.length >= MAX_FILES || lane.count >= MAX_PER_ROOT) {
            truncated = true;
            break;
          }
          const full = path.join(dir, entry.name);
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) {
            if (depth >= MAX_DEPTH) {
              truncated = true;
              continue;
            }
            if (isProtectedPath(full)) continue;
            lane.queue.push({ dir: full, depth: depth + 1 });
            continue;
          }
          if (!entry.isFile()) continue;
          if (isProtectedPath(full)) continue;
          if (!isInside(full, lane.root)) continue;
          let st;
          try {
            st = fs.statSync(full);
          } catch {
            continue;
          }
          const old = prevByPath.get(norm(full));
          lane.count += 1;
          files.push({
            path: full,
            name: entry.name,
            dir,
            ext: path.extname(entry.name).toLowerCase(),
            size: st.size,
            mtimeMs: st.mtimeMs,
            root: lane.root,
            reused: old && old.mtimeMs === st.mtimeMs && old.size === st.size,
          });
        }
      }
    }
    // Content index for text and supported documents. Bounded per run.
    // Approved folders and light text formats are read first; PDFs come last.
    let docs = 0;
    if (options.content !== false) {
      const budgetMs = Math.max(3000, Math.min(120000, Number(options.budgetMs) || 20000));
      const t0 = Date.now();
      const rank = (f) => (approvedSet.has(norm(f.root)) ? 0 : 10) + (f.ext === ".pdf" ? 2 : 0);
      const candidates = [...files].sort((a, b) => rank(a) - rank(b));
      for (const f of candidates) {
        if (docs >= MAX_INDEX_DOCS || Date.now() - t0 > budgetMs) break;
        const existing = content[norm(f.path)];
        if (existing && existing.mtimeMs === f.mtimeMs) continue;
        if (!CONTENT_EXTS.has(f.ext) || f.size > 12 * 1024 * 1024) continue;
        if (f.reused && prevByPath.get(norm(f.path))?.indexed) continue;
        try {
          const res = await extractFromFile(f.path, { ocr: false, maxChars: 30000 });
          const text = String(res.text || "").replace(/\s+/g, " ").trim().slice(0, 30000);
          if (text) {
            content[norm(f.path)] = { mtimeMs: f.mtimeMs, text };
            docs += 1;
          }
        } catch {
          /* skip unreadable files */
        }
      }
    }
    const cleanFiles = files.map(({ reused, ...rest }) => ({ ...rest, indexed: !!content[norm(rest.path)] }));
    const index = {
      version: INDEX_VERSION,
      builtAt: Date.now(),
      roots,
      files: cleanFiles,
      content,
      truncated,
      ms: Date.now() - started,
    };
    saveIndex(store, index);
    statusMap.set(key, { error: "", ms: index.ms });
    return index;
  })();
  try {
    return await building;
  } catch (err) {
    statusMap.set(key, { error: err instanceof Error ? err.message : String(err) });
    return loadIndex(store);
  } finally {
    building = null;
  }
}

function ensureFreshIndex(store, userId, options = {}) {
  const index = loadIndex(store);
  const stale = Date.now() - (index.builtAt || 0) > 5 * 60 * 1000;
  if (stale && !building) {
    // Refresh in the background so a search is never blocked.
    void rebuildIndex(store, userId, { content: true, defaults: options.defaults })
      .then(() => {})
      .catch(() => {});
  }
  return index;
}

/* ---------------- Search ---------------- */

function tokens(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}\b/g, " ")
    .split(/[^a-z0-9\u0900-\u097f]+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

/** Parses "the pdf about my project" into {exts, words, kind, since}. */
function parseQuery(raw, kindHint) {
  const lower = String(raw || "").toLowerCase();
  const exts = new Set();
  let kind = kindHint || "";
  for (const [k, list] of Object.entries(KIND_EXTS)) {
    if (new RegExp(`\\b${k}s?\\b`).test(lower)) {
      kind = kind;
      list.forEach((e) => exts.add(e));
    }
  }
  if (/\b(docs?|document)\b/.test(lower) && !exts.size) {
    ["pdf", "docx", "doc", "txt", "md", "pptx", "xlsx", "csv"].forEach((x) => exts.add(`.${x}`));
  }
  const extMatch = lower.match(/\.([a-z0-9]{2,5})\b/);
  if (extMatch) exts.add(`.${extMatch[1]}`);
  const words = tokens(lower.replace(/\b(?:files?|documents?|pdfs?|docx?|xlsx?|pptx?|folders?|drive)\b/g, " "));
  return { exts: [...exts], words, kind };
}

function scoreEntry(entry, q, contentText) {
  let score = 0;
  const name = entry.name.toLowerCase();
  const full = entry.path.toLowerCase();
  for (const w of q.words) {
    if (name === w || name.startsWith(`${w}.`) || name.startsWith(`${w} `)) score += 12;
    else if (name.includes(w)) score += 8;
    else if (full.includes(w)) score += 3;
    if (contentText) {
      const content = contentText.toLowerCase();
      const idx = content.indexOf(w);
      if (idx >= 0) score += 4 + Math.min(3, Math.floor(idx / 4000));
    }
  }
  if (q.exts.length && q.exts.includes(entry.ext)) score += 4;
  if (q.exts.length && !q.exts.includes(entry.ext)) score -= 100;
  // Prefer recently changed files when scores are close.
  const ageDays = (Date.now() - entry.mtimeMs) / 86400000;
  score += Math.max(0, 2 - ageDays / 60);
  return score;
}

async function search(store, userId, query, options = {}) {
  let index = ensureFreshIndex(store, userId, options);
  if (options.refresh || !index.files.length) {
    index = await rebuildIndex(store, userId, { content: true, budgetMs: 8000, defaults: options.defaults });
  }
  const q = parseQuery(query, options.kind);
  const limit = Math.max(1, Math.min(30, Number(options.limit) || 10));
  const minScore = q.words.length ? 4 : 1;
  const wantContent = options.content || q.words.length > 0;
  if (wantContent) {
    const missing = index.files.some((f) => !f.indexed && CONTENT_EXTS.has(f.ext) && f.size <= 12 * 1024 * 1024 && q.exts.includes(f.ext));
    if (missing && !building) void rebuildIndex(store, userId, { content: true, budgetMs: 8000, defaults: options.defaults }).catch(() => {});
  }
  let rows = [];
  for (const entry of index.files) {
    if (options.after && entry.mtimeMs < options.after) continue;
    if (options.before && entry.mtimeMs > options.before) continue;
    const c = index.content[norm(entry.path)];
    const contentText = wantContent && c ? c.text : "";
    if (!q.words.length && !q.exts.length) {
      rows.push({ ...entry, score: entry.mtimeMs / 1e13 });
      continue;
    }
    const score = scoreEntry(entry, q, contentText);
    if (score >= minScore) {
      const hit = { ...entry, score: Math.round(score * 10) / 10 };
      if (contentText && q.words.length) {
        const low = contentText.toLowerCase();
        const at = q.words.map((w) => low.indexOf(w)).filter((n) => n >= 0)[0];
        if (at !== undefined) {
          const start = Math.max(0, at - 80);
          hit.snippet = contentText.slice(start, start + 240).trim();
        }
      }
      rows.push(hit);
    }
  }
  rows.sort((a, b) => b.score - a.score || b.mtimeMs - a.mtimeMs);
  const list = rows.slice(0, limit).map(({ score, root, ...rest }) => rest);
  return {
    ok: true,
    query: String(query || ""),
    words: q.words,
    exts: q.exts,
    total: rows.length,
    files: list,
    truncated: !!index.truncated,
    builtAt: index.builtAt ? new Date(index.builtAt).toISOString() : null,
  };
}

async function latest(store, userId, kind = "file") {
  const q = parseQuery(kind);
  const res = await search(store, userId, kind, { limit: 1 });
  let files = res.files;
  if (q.kind && !files.length) {
    const index = loadIndex(store);
    const exts = KIND_EXTS[q.kind] || [];
    files = index.files
      .filter((f) => !exts.length || exts.includes(f.ext))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 1);
  }
  return files[0] || null;
}

/* ---------------- Access and read ---------------- */

function checkPath(store, userId, filePath) {
  const raw = String(filePath || "").trim();
  if (!raw) return { ok: false, error: "No file path was given." };
  const real = realOrNull(raw);
  if (!real) return { ok: false, error: "That file does not exist." };
  if (isProtectedPath(raw) || isProtectedPath(real)) {
    return { ok: false, error: "That file is in a protected area (Windows, AppData or a credential store)." };
  }
  const roots = approvedRoots(store, userId).map((r) => r.path);
  const allowed = roots.some((root) => isInside(real, root));
  if (!allowed) {
    return { ok: false, error: "That file is outside the folders you approved. Add its folder in Settings first." };
  }
  let st;
  try {
    st = fs.statSync(real);
  } catch {
    return { ok: false, error: "That file cannot be read." };
  }
  if (!st.isFile()) return { ok: false, error: "That path is not a file." };
  return { ok: true, path: real, size: st.size };
}

async function readFile(store, userId, filePath, options = {}) {
  const checked = checkPath(store, userId, filePath);
  if (!checked.ok) return checked;
  if (checked.size > MAX_READ_BYTES) {
    return { ok: false, error: `That file is larger than ${Math.round(MAX_READ_BYTES / 1024 / 1024)} MB, so Victor will not read it whole.` };
  }
  const maxChars = Math.max(1000, Math.min(MAX_TEXT_CHARS, Number(options.maxChars) || 120000));
  try {
    const res = await extractFromFile(checked.path, { ocr: options.ocr !== false, maxChars });
    let text = String(res.text || "");
    let truncated = false;
    if (text.length > maxChars) {
      text = text.slice(0, maxChars);
      truncated = true;
    }
    const doc = {
      ok: true,
      name: res.name || path.basename(checked.path),
      path: checked.path,
      kind: res.kind || path.extname(checked.path).slice(1) || "file",
      text,
      truncated,
      pages: Array.isArray(res.pages) ? res.pages : [],
      sheets: Array.isArray(res.sheets) ? res.sheets : undefined,
      slides: Array.isArray(res.slides) ? res.slides : undefined,
      note: res.note || res.error || "",
      size: checked.size,
      mtimeMs: (() => {
        try {
          return fs.statSync(checked.path).mtimeMs;
        } catch {
          return 0;
        }
      })(),
    };
    return doc;
  } catch (err) {
    return { ok: false, error: `I could not read ${path.basename(checked.path)}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function summarizeText(text, maxSentences = 5) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const sentences = clean
    .replace(/([.!?])\s+/g, "$1\n")
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 25);
  const pool = sentences.length ? sentences : [clean.slice(0, 400)];
  const freq = new Map();
  for (const s of pool) {
    for (const w of tokens(s)) freq.set(w, (freq.get(w) || 0) + 1);
  }
  const scored = pool.map((s, i) => {
    let score = 0;
    for (const w of tokens(s)) score += freq.get(w) || 0;
    return { s, i, score: score / Math.sqrt(s.length) + (i === 0 ? 5 : 0) };
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxSentences)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.s)
    .join(" ");
}

function findSection(doc, phrase) {
  const words = tokens(phrase);
  const text = String(doc.text || "");
  if (!text) return { ok: false, error: "That document has no readable text." };
  const units = doc.pages?.length
    ? doc.pages.map((p) => ({ label: `page ${p.page}`, text: p.text }))
    : doc.slides?.length
      ? doc.slides.map((s) => ({ label: `slide ${s.slide}`, text: s.text }))
      : doc.sheets?.length
        ? doc.sheets.map((s) => ({ label: `sheet ${s.name}`, text: s.text }))
        : text.split(/\n{2,}/).map((t, i) => ({ label: `section ${i + 1}`, text: t }));
  let best = null;
  for (const u of units) {
    const low = String(u.text || "").toLowerCase();
    let hits = 0;
    for (const w of words) if (low.includes(w)) hits += 1;
    if (hits && (!best || hits > best.hits)) best = { ...u, hits };
  }
  if (!best) {
    // Fall back to sentences that contain the words.
    const sentences = text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/);
    const found = sentences.filter((s) => words.some((w) => s.toLowerCase().includes(w)));
    if (!found.length) return { ok: false, error: `I found no section about “${phrase}” in ${doc.name}.` };
    return { ok: true, label: "matching lines", text: found.slice(0, 4).join(" ").slice(0, 1400), doc };
  }
  const lowText = String(best.text || "");
  const firstWord = words.find((w) => lowText.toLowerCase().includes(w)) || "";
  const at = firstWord ? lowText.toLowerCase().indexOf(firstWord) : 0;
  const start = Math.max(0, at - 240);
  return { ok: true, label: best.label, text: lowText.slice(start, start + 1600).trim(), doc };
}

module.exports = {
  approvedRoots,
  defaultRoots,
  listDrives,
  approveFolder,
  removeApproved,
  rebuildIndex,
  indexStatus,
  loadIndex,
  search,
  latest,
  checkPath,
  readFile,
  parseQuery,
  summarizeText,
  findSection,
  isProtectedPath,
  isInside,
  KIND_EXTS,
  ALL_DOC_EXTS,
  TEXT_EXTS,
  MAX_FILES,
};
