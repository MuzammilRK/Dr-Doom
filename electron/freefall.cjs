const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

/**
 * Freefall desktop agent bridge.
 *
 * Freefall lives in `system automation/freefall-main/freefall-main`. It is a
 * Python agent that looks at the screen and plans clicks, keys and scrolling.
 * RADHA runs it as a skill:
 *   - dry-run: Freefall plans the steps and injects nothing.
 *   - live: Freefall moves the mouse and types. Windows needs the Esc input
 *     hook, so the user can stop it by pressing Esc twice.
 *
 * No model key is stored in Freefall's own config. The RADHA model key and
 * address go in a generated config file inside the app data folder.
 */

const ROOT = path.join(__dirname, "..");
const RUN_TIMEOUT_MS = 180000;
const LIVE_TIMEOUT_MS = 240000;

let active = null;
let cachedPython = "";

function dirCandidates() {
  const list = [];
  if (process.env.RADHA_FREEFALL_DIR) list.push(process.env.RADHA_FREEFALL_DIR);
  list.push(path.join(ROOT, "system automation", "freefall-main", "freefall-main", "src"));
  if (process.resourcesPath) list.push(path.join(process.resourcesPath, "freefall", "src"));
  return list;
}

function sourceDir() {
  return dirCandidates().find((dir) => {
    try {
      return fs.existsSync(path.join(dir, "freefall", "cli.py"));
    } catch {
      return false;
    }
  }) || "";
}

function pythonEnv(src) {
  const env = { ...process.env };
  const old = env.PYTHONPATH ? `${path.delimiter}${env.PYTHONPATH}` : "";
  env.PYTHONPATH = `${src}${old}`;
  env.PYTHONIOENCODING = "utf-8";
  return env;
}

function tryPython(bin, args, opts = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      bin,
      args,
      { windowsHide: true, timeout: opts.timeout || 20000, maxBuffer: 8 * 1024 * 1024, env: opts.env },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err && typeof err.code === "number" ? err.code : err ? 1 : 0,
          out: String(stdout || ""),
          err: String(stderr || "") || (err ? err.message : ""),
        });
      },
    );
    if (child.stdin) child.stdin.end();
  });
}

async function findPython() {
  if (cachedPython) return cachedPython;
  const names = [process.env.RADHA_FREEFALL_PYTHON, "python", "py"].filter(Boolean);
  for (const bin of names) {
    const res = await tryPython(bin, ["--version"]);
    if (res.ok) {
      cachedPython = bin;
      return bin;
    }
  }
  return "";
}

/** Checks that the Freefall folder, Python and the screen capture module exist. */
async function status() {
  const src = sourceDir();
  if (!src) {
    return { ok: false, ready: false, error: "The Freefall folder was not found.", src: "" };
  }
  const python = await findPython();
  if (!python) {
    return { ok: true, ready: false, src, error: "Python 3.11 or newer is needed for Freefall.", missing: ["python"] };
  }
  const check = await tryPython(python, ["-c", "import mss, PIL, websockets, httpx, pydantic"], {
    env: pythonEnv(src),
    timeout: 30000,
  });
  if (!check.ok) {
    return {
      ok: true,
      ready: false,
      src,
      python,
      missing: ["mss"],
      error: "Freefall needs the Python module mss. Run: python -m pip install mss==10.2.0",
    };
  }
  return { ok: true, ready: true, src, python };
}

function providerFor(store, userId, dir) {
  const prefs = store.profile(userId).prefs || {};
  const picked = String(prefs.freefallProvider || process.env.RADHA_FREEFALL_PROVIDER || "").trim();
  const env = {};
  let provider = picked;
  if (!provider) {
    const key = prefs.llmKey || process.env.OPENAI_API_KEY;
    const model = prefs.llmModel || process.env.OPENAI_MODEL;
    if (!key || !model) {
      return { ok: false, error: "Freefall needs a model. Add an AI model and key in Settings, or save freefallProvider (for example openrouter:anthropic/claude-haiku-5.5)." };
    }
    const base = (prefs.llmBaseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
    provider = `openai-compatible:${model}`;
    env.OPENAI_COMPATIBLE_API_KEY = key;
    const cfgPath = path.join(dir, "freefall.toml");
    try {
      fs.writeFileSync(
        cfgPath,
        `[base_urls]\nopenai-compatible = ${JSON.stringify(base)}\n`,
        "utf8",
      );
    } catch (err) {
      return { ok: false, error: `Could not save the Freefall config: ${err.message}` };
    }
    return { ok: true, provider, env, config: cfgPath };
  }
  const cfgPath = path.join(dir, "freefall.toml");
  const out = { ok: true, provider, env: {}, config: "" };
  if (fs.existsSync(cfgPath)) out.config = cfgPath;
  return out;
}

function parseOutput(stdout) {
  const clean = (line) => line.replace(/^\[\s*[\d.]+\]\s*/, "").trim();
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map(clean)
    .filter(Boolean);
  let status = "";
  let summary = "";
  let turns = 0;
  let commands = 0;
  let registered = false;
  let explain = "";
  for (const line of lines) {
    const m = line.match(/^result:\s*(\S+)\s+after\s+(\d+)\s+turn\(s\),\s+(\d+)\s+command\(s\)(?::\s*(.*))?$/);
    if (m) {
      status = m[1];
      turns = Number(m[2]) || 0;
      commands = Number(m[3]) || 0;
      summary = (m[4] || "").replace(/\s*\[[^\]]*\]$/, "").trim();
      const why = line.match(/\[([^\]]+)\]\s*$/);
      if (why) explain = why[1].trim();
    }
    if (/^cmd \d+\.\d+\s/.test(line)) registered = true;
  }
  return { status, summary, turns, commands, explain, registered };
}

/**
 * Runs one task in Freefall.
 * `live` must be true to inject input. Dry-run injects nothing.
 */
async function runTask(store, userId, args = {}) {
  const task = String(args.task || args.text || "").trim();
  if (!task) return { ok: false, error: "What should Freefall do?" };
  const live = args.live === true;

  const src = sourceDir();
  if (!src) return { ok: false, error: "The Freefall folder was not found." };
  const python = await findPython();
  if (!python) return { ok: false, error: "Python 3.11 or newer is needed for Freefall." };

  const runsDir = path.join(store.dir, "freefall-runs");
  try {
    fs.mkdirSync(runsDir, { recursive: true });
  } catch {
    /* ignore */
  }
  const pick = providerFor(store, userId, store.dir);
  if (!pick.ok) return { ok: false, error: pick.error };

  const argv = [
    "-m",
    "freefall",
    "run",
    "--provider",
    pick.provider,
    "--decider",
    "local",
    "--text",
    task,
    "--runs-dir",
    runsDir,
    "--quiet",
  ];
  if (pick.config) argv.push("--config", pick.config);
  if (live) {
    // Windows live input needs the Esc and user-input hooks, so no --no-tap.
    argv.push("--live", "--yes-live");
  } else {
    argv.push("--no-tap");
  }

  const env = { ...pythonEnv(src), ...pick.env };
  const res = await new Promise((resolve) => {
    const child = execFile(
      python,
      argv,
      { windowsHide: true, timeout: live ? LIVE_TIMEOUT_MS : RUN_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, env },
      (err, stdout, stderr) => {
        resolve({
          killed: !!(err && err.killed),
          code: err && typeof err.code === "number" ? err.code : err ? 1 : 0,
          out: String(stdout || ""),
          err: String(stderr || "") || (err && err.killed ? "Freefall took too long and was stopped." : ""),
        });
      },
    );
    active = child;
    if (child.stdin) child.stdin.end();
    child.on("exit", () => {
      if (active === child) active = null;
    });
  });

  const parsed = parseOutput(res.out);
  const stdout = res.out.trim();
  if (!parsed.status) {
    const firstError = (res.err || stdout.split(/\r?\n/).filter(Boolean).slice(-1)[0] || "Freefall did not answer.").trim();
    return { ok: false, error: `Freefall failed: ${firstError.slice(0, 220)}` };
  }

  const status = parsed.status;
  const accepted = ["done", "asked", "max_turns"].includes(status) || (!live && status === "unverified");
  const ok = accepted && res.code === 0;
  const summary = parsed.explain ? `${parsed.summary} (${parsed.explain})` : parsed.summary;
  const detail = [
    task,
    `status: ${status}`,
    parsed.turns ? `turns: ${parsed.turns}` : "",
    parsed.commands ? `commands: ${parsed.commands}` : "",
    summary,
  ]
    .filter(Boolean)
    .join(" · ");

  if (!ok) {
    return {
      ok: false,
      error: `Freefall did not finish the task: ${summary || res.err || "no result"}.`,
      detail,
    };
  }

  const say = live
    ? summary
      ? `Freefall finished: ${summary}`
      : "Freefall finished the task."
    : parsed.registered || parsed.commands
      ? `Freefall planned ${parsed.commands} step${parsed.commands === 1 ? "" : "s"} in dry-run. It clicked and typed nothing. Say “use freefall to …” to run it for real.`
      : "Freefall planned the task in dry-run. It clicked and typed nothing.";

  return { ok: true, say, detail, status, summary };
}

/** Stops a running Freefall task (used by the global Stop button). */
function stop() {
  if (!active) return false;
  try {
    active.kill();
  } catch {
    /* ignore */
  }
  active = null;
  return true;
}

module.exports = { status, runTask, stop, sourceDir };
