import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function freshStore(dir) {
  const { Store } = require("../electron/store.cjs");
  return new Store(dir);
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function closeServer(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(() => resolve()));
}

/* ---------------- Mock model servers ---------------- */

function makeOllamaMock() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      let json = {};
      try {
        json = JSON.parse(body || "{}");
      } catch {
        json = {};
      }
      requests.push({ url: req.url, body: json });
      if (req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              { name: "main:latest", size: 5000, details: { parameter_size: "3B" } },
              { name: "small:latest", size: 1000, details: { parameter_size: "1B" } },
            ],
          }),
        );
        return;
      }
      if (req.url === "/api/generate") {
        if (json.model === "main:latest") await sleep(250);
        if (json.model === "missing:latest") {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "model 'missing:latest' not found" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ done: true, load_duration: 1200000000 }));
        return;
      }
      if (req.url === "/api/chat") {
        const model = json.model;
        if (model === "missing:latest" || (model !== "main:latest" && model !== "small:latest" && model !== "stall:latest" && model !== "slow:latest")) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: `model '${model}' not found, try pulling it first` }));
          return;
        }
        if (model === "stall:latest") {
          res.writeHead(200, { "content-type": "application/x-ndjson" });
          res.flushHeaders();
          return; // never sends a token
        }
        if (model === "slow:latest") {
          res.writeHead(200, { "content-type": "application/x-ndjson" });
          res.write('{"message":{"content":"part "}}\n');
          return; // stays open until the client cancels
        }
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        const parts = model === "small:latest" ? ["Small ", "answer."] : ["Hello ", "from ", "main."];
        for (const part of parts) {
          res.write(JSON.stringify({ message: { content: part } }) + "\n");
          await sleep(5);
        }
        res.write(JSON.stringify({ done: true, eval_count: 12, prompt_eval_count: 8 }) + "\n");
        res.end();
        return;
      }
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"Hi "}}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":"SSE"}}]}\n\n');
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  return { server, requests };
}

test("Local Model Manager: tags, warm-up, streaming, timeout separation, cancel, fallback, history and SSE", async () => {
  const manager = require("../electron/modelManager.cjs");
  const llm = require("../electron/llm.cjs");
  const conversation = require("../electron/conversation.cjs");
  const brain = require("../electron/brain.cjs");
  const { server, requests } = makeOllamaMock();
  const port = await listen(server);
  const baseV1 = `http://127.0.0.1:${port}/v1`;
  const dir = tmpDir("drdoom-model-");
  try {
    const store = freshStore(dir);
    const prefs = { llmProvider: "ollama", llmModel: "main:latest", llmOllamaUrl: baseV1, llmKeepAlive: "10m", memory: true };
    store.profile("u").prefs = { ...store.profile("u").prefs, ...prefs };

    // Native tags list the real models.
    const detected = await llm.detect(true, prefs);
    assert.equal(detected.ollama.available, true);
    assert.deepEqual(detected.ollama.models, ["main:latest", "small:latest"]);
    const state = llm.managerState(prefs, detected);
    assert.equal(state.state, "ready");
    assert.equal(state.keepAlive, "10m");

    // Warm-up passes keep_alive and reports the load time.
    const warm = await manager.warmup(baseV1, "main:latest", prefs, {});
    assert.equal(warm.ok, true);
    assert.equal(warm.keepAlive, "10m");
    const warmReq = requests.find((r) => r.url === "/api/generate");
    assert.equal(warmReq.body.keep_alive, "10m");
    assert.equal(warmReq.body.stream, false);

    // Model load timeout is separate from generation.
    const slowLoad = await manager.warmup(baseV1, "main:latest", prefs, { loadMs: 60 });
    assert.equal(slowLoad.ok, false);
    assert.equal(slowLoad.code, "load-timeout");
    assert.match(slowLoad.error, /did not finish loading/i);

    // Streaming chat calls onDelta and sends the whole message array.
    const parts = [];
    const streamed = await manager.streamOllama({
      base: baseV1,
      model: "small:latest",
      messages: [{ role: "system", content: "rules" }, { role: "user", content: "hi" }],
      temperature: 0.4,
      maxTokens: 100,
      prefs,
      timeouts: { loadMs: 2000, firstTokenMs: 1000, idleMs: 1000, totalMs: 5000 },
      keepAlive: "10m",
      onDelta: (d) => parts.push(d),
    });
    assert.equal(streamed.ok, true);
    assert.equal(streamed.text, "Small answer.");
    assert.deepEqual(parts, ["Small ", "answer."]);
    const chatReq = requests.filter((r) => r.url === "/api/chat").pop();
    assert.equal(chatReq.body.stream, true);
    assert.equal(chatReq.body.keep_alive, "10m");
    assert.equal(chatReq.body.messages.length, 2);
    assert.ok(streamed.firstTokenMs >= 0);

    // First-token timeout is different from a load timeout.
    const stall = await manager.streamOllama({
      base: baseV1,
      model: "stall:latest",
      messages: [{ role: "user", content: "hi" }],
      temperature: 0.2,
      maxTokens: 50,
      prefs,
      timeouts: { loadMs: 1500, firstTokenMs: 80, idleMs: 80, totalMs: 3000 },
      keepAlive: "5m",
    });
    assert.equal(stall.ok, false);
    assert.equal(stall.code, "first-token-timeout");
    assert.match(stall.error, /timed out/i);

    // Cancellation stops a running request.
    let cancelled = false;
    const slowPromise = manager.streamOllama({
      base: baseV1,
      model: "slow:latest",
      messages: [{ role: "user", content: "write a lot" }],
      temperature: 0.2,
      maxTokens: 50,
      prefs,
      timeouts: { loadMs: 2000, firstTokenMs: 1500, idleMs: 1500, totalMs: 5000 },
      keepAlive: "5m",
      runId: "run-cancel",
      onDelta: () => {
        if (!cancelled) {
          cancelled = true;
          manager.cancel("run-cancel");
        }
      },
    });
    const slowResult = await slowPromise;
    assert.equal(slowResult.ok, false);
    assert.equal(slowResult.code, "cancelled");

    // Missing requested model is reported, then an installed fallback is used.
    const fallbackPrefs = { ...prefs, llmModel: "mistral:latest" };
    const chat = await llm.chat(store, "u", [{ role: "user", content: "hello" }], { prefs: fallbackPrefs });
    assert.equal(chat.ok, true);
    assert.equal(chat.fallback, true);
    assert.ok(["main:latest", "small:latest"].includes(chat.model), "uses an installed fallback model");
    assert.equal(chat.attempts[0].code, "model-missing");
    assert.match(chat.attempts[0].error, /not found|HTTP 404/i);
    assert.equal(chat.streamed, true);

    // No installed models at all: honest error code and message.
    const empty = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (req.url === "/api/tags") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ models: [] }));
          return;
        }
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "model not found" }));
      });
    });
    const emptyPort = await listen(empty);
    try {
      const none = await llm.chat(
        store,
        "u",
        [{ role: "user", content: "hello" }],
        { prefs: { llmProvider: "ollama", llmModel: "mistral:latest", llmOllamaUrl: `http://127.0.0.1:${emptyPort}/v1` } },
      );
      assert.equal(none.ok, false);
      assert.equal(none.attempts[0].code, "model-missing");
      const reason = brain.explainModelFailure(none);
      assert.match(reason, /not installed/i);
      assert.match(reason, /ollama pull/);
    } finally {
      await closeServer(empty);
    }

    // Server not running: different error, never "did not understand".
    const down = await llm.chat(
      store,
      "u",
      [{ role: "user", content: "hello" }],
      { prefs: { llmProvider: "ollama", llmModel: "main:latest", llmOllamaUrl: "http://127.0.0.1:9/v1" } },
    );
    assert.equal(down.ok, false);
    assert.equal(down.attempts[0].code, "not-running");
    assert.match(brain.explainModelFailure(down), /not running/i);

    // OpenAI-compatible SSE stream.
    const sseParts = [];
    const sse = await manager.streamOpenAI({
      base: baseV1,
      model: "local",
      key: "",
      local: true,
      messages: [{ role: "user", content: "hi" }],
      temperature: 0.2,
      maxTokens: 50,
      prefs,
      timeouts: { loadMs: 2000, firstTokenMs: 1000, idleMs: 1000, totalMs: 5000 },
      onDelta: (d) => sseParts.push(d),
    });
    assert.equal(sse.ok, true);
    assert.equal(sse.text, "Hi SSE");
    assert.deepEqual(sseParts, ["Hi ", "SSE"]);

    // Two turns through the real model keep conversation history.
    let deltas = "";
    store.profile("u").prefs = { ...store.profile("u").prefs, llmProvider: "ollama", llmModel: "main:latest", llmOllamaUrl: baseV1, memory: true };
    const first = await conversation.reply(store, "u", "My favourite colour is teal.", { onDelta: (d) => (deltas += d) });
    assert.equal(first.ok, true);
    assert.equal(deltas, "Hello from main.");
    const second = await conversation.reply(store, "u", "What did I say?");
    assert.equal(second.ok, true);
    const historyReq = requests.filter((r) => r.url === "/api/chat").pop();
    const roles = historyReq.body.messages.map((m) => m.role);
    assert.equal(roles[0], "system");
    assert.ok(historyReq.body.messages.some((m) => m.role === "user" && m.content.includes("favourite colour")));
    assert.ok(historyReq.body.messages.some((m) => m.role === "assistant" && m.content.includes("Hello from main")));
    assert.ok(historyReq.body.messages.some((m) => m.role === "user" && m.content === "What did I say?"));
  } finally {
    await closeServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- Web research ---------------- */

test("Web research: real results, page reading, sources, dates, safety and no model needed", async () => {
  const web = require("../electron/web.cjs");
  const article = `<!doctype html><html><head><title>How Quantum Computers Work</title>
    <meta property="og:site_name" content="Example Science">
    <meta property="article:published_time" content="2026-01-15T10:00:00Z"></head><body>
    <nav>Home | Login | Subscribe</nav>
    <article><h1>How Quantum Computers Work</h1>
    <p>Quantum computers use qubits, which can be zero and one at the same time. This lets quantum computers explore many possibilities together.</p>
    <p>Quantum computers are still early, and useful machines need better error correction before they replace normal computers.</p>
    <script>window.evil = "do not show this script text";</script>
    </article><footer>Copyright Example</footer></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/search")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          results: [
            { title: "How Quantum Computers Work", url: `http://127.0.0.1:${port}/article`, content: "Qubits explain how quantum computers work.", publishedDate: "2026-01-15" },
            { title: "How Quantum Computers Work", url: `http://127.0.0.1:${port}/article/`, content: "Duplicate result." },
            { title: "Second result", url: `http://127.0.0.1:${port}/article`, content: "Same page again." },
          ],
        }),
      );
      return;
    }
    if (req.url === "/article") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(article);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  const port = await listen(server);
  try {
    // URL safety: public web only.
    assert.equal(web.safeUrl("https://example.com/page"), "https://example.com/page");
    assert.equal(web.safeUrl("http://127.0.0.1:8080/x"), null);
    assert.equal(web.safeUrl("http://192.168.1.5/admin"), null);
    assert.equal(web.safeUrl("http://10.0.0.1/"), null);
    assert.equal(web.safeUrl("file:///C:/Windows/win.ini"), null);
    assert.equal(web.safeUrl("javascript:alert(1)"), null);
    const blocked = await web.fetchPage(`http://127.0.0.1:${port}/article`);
    assert.equal(blocked.ok, false);
    assert.match(blocked.error, /public/i);

    // Duplicate removal.
    const deduped = web.dedupe([
      { title: "Alpha", url: "https://example.com/a/" },
      { title: "Alpha", url: "https://www.example.com/a" },
      { title: "Beta", url: "https://other.com/b" },
    ]);
    assert.equal(deduped.length, 2);

    // Page reader keeps article text and date, drops nav, footer and scripts.
    const page = await web.fetchPage(`http://127.0.0.1:${port}/article`, { allowLocal: true });
    assert.equal(page.ok, true);
    assert.match(page.text, /Qubits|qubits/);
    assert.doesNotMatch(page.text, /Subscribe|Copyright|evil/);
    assert.equal(page.date, "2026-01-15");
    assert.equal(page.title, "How Quantum Computers Work");

    // Full research through SearXNG adapter works with no AI model.
    const res = await web.research("how do quantum computers work", {
      provider: "searxng",
      searxngUrl: `http://127.0.0.1:${port}`,
      allowLocal: true,
      limit: 5,
      read: 1,
    });
    assert.equal(res.ok, true);
    assert.equal(res.sources.length, 1, "duplicate results are removed");
    assert.equal(res.sources[0].date, "2026-01-15");
    assert.match(res.summary, /\[1\]/);
    assert.match(res.summary, /qubits/i);
    assert.ok(res.findings.length >= 1);
    assert.ok(res.pages.length >= 1);
    assert.equal(res.provider, "searxng");

    // Search errors are reported, not hidden.
    const failed = await web.research("quantum", { provider: "searxng", searxngUrl: "http://127.0.0.1:9", limit: 2, read: 1 });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /HTTP|SearXNG|failed/i);
  } finally {
    await closeServer(server);
  }
});

/* ---------------- File intelligence and Office ---------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal stored ZIP writer for tiny test fixtures. */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function xlsxFixture() {
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>5000</v></c></row>
  </sheetData></worksheet>`;
  return makeZip({
    "[Content_Types].xml": "<Types/>",
    "xl/workbook.xml": '<?xml version="1.0"?><workbook xmlns:r="r"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>Item</t></si><si><t>Cost</t></si><si><t>Rent</t></si></sst>",
    "xl/worksheets/sheet1.xml": sheet,
  });
}

function pptxFixture() {
  return makeZip({
    "ppt/presentation.xml": '<p:presentation><p:sldIdLst><p:sldId r:id="rId1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": '<p:sld><a:p><a:r><a:t>Hello team</a:t></a:r></a:p><a:p><a:r><a:t>Quarterly plan</a:t></a:r></a:p></p:sld>',
    "ppt/notesSlides/notesSlide1.xml": "<p:notes><a:p><a:r><a:t>Speak slowly about the budget.</a:t></a:r></a:p></p:notes>",
  });
}

test("File Intelligence: approved folders, deep search, content search, Office readers and path safety", async () => {
  const files = require("../electron/files.cjs");
  const { extractFromFile } = require("../electron/extract.cjs");
  const dir = tmpDir("drdoom-files-data-");
  // Windows tmpdir is under AppData, which the file engine correctly protects.
  // Use a short-lived folder in the home directory (not the project) instead.
  const work = fs.mkdtempSync(path.join(os.homedir(), ".drdoom-files-test-"));
  try {
    const approved = path.join(work, "Approved");
    const nested = path.join(approved, "Notes", "Old", "Deep");
    const outside = path.join(work, "Outside");
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(path.join(approved, "Office"), { recursive: true });
    const plan = path.join(nested, "Project Plan.txt");
    fs.writeFileSync(plan, "The project budget is 5000 dollars.\n\nSecond section about timeline and delivery.", "utf8");
    fs.writeFileSync(path.join(approved, "Notes", "Project Plan.md"), "# Project plan draft\nShort notes.", "utf8");
    fs.writeFileSync(path.join(outside, "outside-note.txt"), "This file is outside the approved folder.", "utf8");
    fs.writeFileSync(path.join(approved, "Office", "Budget.xlsx"), xlsxFixture());
    fs.writeFileSync(path.join(approved, "Office", "Deck.pptx"), pptxFixture());
    fs.writeFileSync(path.join(approved, "data.csv"), "name,value\nA,1\nB,2\n", "utf8");
    fs.writeFileSync(path.join(approved, "page.html"), "<html><body><h1>Title</h1><p>Hello HTML reader</p><script>bad()</script></body></html>", "utf8");

    const store = freshStore(dir);
    store.data.users.push({ id: "u", name: "Alex" });
    store.profile("u").prefs.approvedFolders = [approved];
    // Do not index the real user folders during tests.
    store.profile("u").prefs.indexDefaultFolders = false;
    store.save();

    // Deep search replaces the old depth-3 limit.
    const found = await files.search(store, "u", "Project Plan", { limit: 10, content: true });
    assert.equal(found.ok, true);
    const names = found.files.map((f) => f.path);
    assert.ok(names.includes(plan), "finds a file nested four folders deep");
    assert.ok(found.files.length >= 2, "returns both matches instead of picking one silently");

    // Content search finds a file by words inside it.
    const byContent = await files.search(store, "u", "budget delivery", { limit: 5, content: true });
    const hit = byContent.files.find((f) => f.path === plan);
    assert.ok(hit, "finds text inside the file");
    assert.match(hit.snippet || "", /budget/i);

    // Read text and find a section.
    const read = await files.readFile(store, "u", plan);
    assert.equal(read.ok, true);
    assert.match(read.text, /timeline/);
    const section = files.findSection(read, "timeline");
    assert.equal(section.ok, true);
    assert.match(section.text, /timeline/i);

    // Outside folder is refused; protected areas are refused.
    const denied = await files.checkPath(store, "u", path.join(outside, "outside-note.txt"));
    assert.equal(denied.ok, false);
    assert.match(denied.error, /outside the folders you approved/i);
    assert.equal(files.isProtectedPath(path.join(approved, "secrets.txt")), true, "secret-named files are protected");
    assert.equal(files.isProtectedPath(path.join(approved, "server.pem")), true, "key files are protected");
    assert.equal(files.isProtectedPath(plan), false);
    assert.equal(files.isProtectedPath(path.join(work, "AppData", "Roaming", "x.txt")), true);
    assert.equal(files.isProtectedPath(path.join(work, ".ssh", "id_rsa")), true);
    const protectedDir = path.join(work, "AppData");
    fs.mkdirSync(protectedDir, { recursive: true });
    const refused = files.approveFolder(store, "u", protectedDir);
    assert.equal(refused.ok, false);
    assert.match(refused.error, /protected/i);
    assert.equal(files.approveFolder(store, "u", `${process.env.SystemDrive || "C:"}\\`).ok, false, "whole system drive is refused");

    // Latest file of a kind.
    const latest = await files.latest(store, "u", "csv");
    assert.equal(latest?.name, "data.csv");

    // Excel and PowerPoint readers keep real cell, slide and note text.
    const xlsx = await files.readFile(store, "u", path.join(approved, "Office", "Budget.xlsx"));
    assert.equal(xlsx.ok, true);
    assert.match(xlsx.text, /Sheet: Budget/);
    assert.match(xlsx.text, /Rent/);
    assert.match(xlsx.text, /5000/);
    assert.equal(xlsx.sheets.length, 1);
    const pptx = await files.readFile(store, "u", path.join(approved, "Office", "Deck.pptx"));
    assert.equal(pptx.ok, true);
    assert.match(pptx.text, /Slide 1:/);
    assert.match(pptx.text, /Hello team/);
    assert.match(pptx.text, /Quarterly plan/);
    assert.match(pptx.text, /Notes:.*Speak slowly/);
    assert.equal(pptx.slides.length, 1);

    // Plain formats still work.
    const csv = await extractFromFile(path.join(approved, "data.csv"));
    assert.match(csv.text, /B,2/);
    const html = await extractFromFile(path.join(approved, "page.html"));
    assert.match(html.text, /Hello HTML reader/);
    assert.doesNotMatch(html.text, /bad\(\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
});

/* ---------------- Text engine, communication, routing ---------------- */

test("Desktop text engine writes, verifies and edits documents locally without a model", async () => {
  const textEngine = require("../electron/textEngine.cjs");
  const dir = tmpDir("drdoom-text-");
  try {
    const store = freshStore(dir);
    store.data.users.push({ id: "u", name: "Alex" });
    store.profile("u").prefs.callMe = "Alex";
    store.save();

    const outDir = path.join(dir, "writer");
    const res = await textEngine.writeDocument(store, "u", "write a formal application for college leave for two days", { useModel: false, open: false, dir: outDir });
    assert.equal(res.ok, true);
    assert.equal(res.verified, true);
    assert.equal(res.provider, "template");
    assert.match(res.content, /leave for two days/i);
    assert.match(res.content, /Alex/);
    assert.ok(fs.existsSync(res.path));
    assert.equal(fs.readFileSync(res.path, "utf8").trim(), res.content.trim(), "file content matches the verified text");

    const longer = await textEngine.editDocument(store, "u", "make the second paragraph longer", { useModel: false });
    assert.equal(longer.ok, true);
    assert.equal(longer.verified, true);
    assert.ok(longer.content.length > res.content.length);
    assert.equal(fs.readFileSync(res.path, "utf8").trim(), longer.content.trim());

    const replaced = await textEngine.editDocument(store, "u", "replace two days with three days", { useModel: false });
    assert.equal(replaced.ok, true);
    assert.match(replaced.content, /three days/);
    assert.equal(fs.readFileSync(res.path, "utf8").trim(), replaced.content.trim());

    const missing = await textEngine.editDocument(store, "nobody", "make the second paragraph longer", { useModel: false });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /not written or read/i);

    // Target window checks: no typing into terminals or unknown windows.
    assert.equal(textEngine.checkTarget({ process: "powershell", title: "Windows PowerShell" }, "notepad").ok, false);
    assert.equal(textEngine.checkTarget({ process: "explorer", title: "Downloads" }, "").ok, false);
    assert.equal(textEngine.checkTarget({ process: "notepad", title: "*Untitled - Notepad" }, "notepad").ok, true);
    assert.equal(textEngine.checkTarget({ process: "chrome", title: "Gmail" }, "notepad").ok, false);
    assert.equal(textEngine.checkTarget({ process: "notepad", title: "notes.txt - Notepad" }, "").ok, true);
    assert.equal(textEngine.checkTarget({ process: "cmd", title: "Command Prompt" }, "").ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("WhatsApp workflow: contacts, duplicate names, personal style, bounded revisions and approval", async () => {
  const comms = require("../electron/comms.cjs");
  const compose = require("../electron/compose.cjs");
  const memory = require("../electron/memory.cjs");
  const automation = require("../electron/automation.cjs");
  const dir = tmpDir("drdoom-comms-");
  try {
    const store = freshStore(dir);
    store.profile("u").prefs.memory = true;
    store.save();

    // Contacts and duplicate resolution.
    assert.equal(comms.addContact(store, "u", { name: "Rahul Sharma", phone: "+91 98765 43210" }).ok, true);
    assert.equal(comms.addContact(store, "u", { name: "Rahul Verma", phone: "919812345678" }).ok, true);
    assert.equal(comms.addContact(store, "u", { name: "Priya", phone: "abc" }).ok, false);
    const ambiguous = comms.resolveContact(store, "u", "Rahul");
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.reason, "ambiguous");
    assert.equal(ambiguous.options.length, 2);
    const exact = comms.resolveContact(store, "u", "Rahul Verma");
    assert.equal(exact.ok, true);
    assert.equal(exact.contact.phone, "919812345678");
    assert.equal(comms.resolveContact(store, "u", "Nobody").reason, "not-found");
    assert.match(comms.whatsappUrl(exact.contact, "Hi there"), /^https:\/\/wa\.me\/919812345678\?text=Hi%20there$/);

    // Style check separates meaning from style.
    const style = memory.analyzeStyle(["Hey, I'll be there soon!", "Hey, call me when you are free!"]);
    const kept = compose.styleCheck("Hey Rahul, I'll be late for the meeting!", style, "I'll be late for the meeting");
    assert.equal(kept.meaningPreserved, true);
    assert.equal(kept.stylePassed, true);
    const wrongMeaning = compose.styleCheck("Hey Rahul, see you tomorrow!", style, "I'll be late for the meeting");
    assert.equal(wrongMeaning.meaningPreserved, false);
    assert.equal(wrongMeaning.passed, false);
    const formal = compose.styleCheck("Dear Rahul, I would like to inform you that the meeting is delayed.", style, "I'll be late for the meeting");
    assert.equal(formal.stylePassed, false);
    assert.ok(formal.issues.length > 0);

    // Bounded revision: two improvements, then stop; meaning is never sacrificed.
    memory.addSample(store, "u", "Hey, I'll be there soon!");
    memory.addSample(store, "u", "Hey, see you at 7!");
    let revisions = 0;
    const prep = await comms.prepareMessage(
      store,
      "u",
      { contact: "Rahul Verma", intent: "I'll be late for the meeting" },
      {
        chat: async (_s, _u, messages) => {
          const revising = /Revise one short personal message/i.test(String(messages[0].content));
          if (revising) {
            revisions += 1;
            return { ok: true, text: `Hello Rahul, I will be late for the meeting ${revisions}.`, provider: "test", model: "fake" };
          }
          return { ok: true, text: "Dear Rahul, I would like to inform you that I will be late for the meeting.", provider: "test", model: "fake" };
        },
      },
    );
    assert.equal(prep.ok, true);
    assert.equal(prep.sent, false);
    assert.equal(prep.recipientVerified, true);
    assert.equal(prep.revisions, 2, "revision loop stops at two");
    assert.equal(revisions, 2);
    assert.equal(prep.styleCheck.passed, false, "still reported honestly when style does not pass");
    assert.match(prep.preview, /Awaiting approval/);
    assert.match(prep.preview, /Recipient: Rahul Verma/);
    assert.match(prep.preview, /Writing-style check/);
    assert.match(prep.preview, /Message approval\nRequired/);

    // Template draft when no model answers: simple fallback, never sent.
    const fallback = await comms.prepareMessage(
      store,
      "u",
      { contact: "Priya", intent: "meeting moved to 5 pm" },
      { chat: async () => ({ ok: false }) },
    );
    // Priya was not saved because the phone was invalid.
    assert.equal(fallback.ok, false);
    assert.match(fallback.error, /could not find/i);

    // Approval queue: duplicate request prevented, stored, and denied cleanly.
    const plan = {
      skill: "send_message",
      args: { app: "whatsapp", contact: "Rahul Verma", phone: "919812345678", text: `Approved test message ${Date.now()}` },
    };
    const first = await automation.request(store, "u", plan, { reply: "Message preparation — Awaiting approval" });
    assert.equal(first.status, "needs-approval");
    assert.equal(store.data.pendingAutomation.length, 1);
    const again = await automation.request(store, "u", plan, { reply: "second" });
    assert.equal(again.request.id, first.request.id, "the same request is not queued twice");
    assert.equal(store.data.pendingAutomation.length, 1);
    automation.deny(first.request.id);
    assert.equal(store.data.pendingAutomation.length, 0);
    assert.equal(automation.waiting().filter((r) => r.id === first.request.id).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Intent routing, planner, security and controlling sources are wired", () => {
  const brain = require("../electron/brain.cjs");
  const planner = require("../electron/planner.cjs");
  const integrations = require("../electron/integrations.cjs");
  const { Store } = require("../electron/store.cjs");

  // Message intents vs research questions.
  const tell = brain.parseMessageIntent("tell him I'll be late for the meeting");
  assert.equal(tell.contact, "him");
  assert.match(tell.intent, /late for the meeting/);
  assert.equal(brain.parseMessageIntent("tell me about Elon Musk"), null);
  assert.equal(brain.parseMessageIntent("what is the latest in technology"), null);
  assert.ok(brain.looksLikeResearch("tell me about Elon Musk", "tell me about elon musk")?.query.match(/Elon Musk/));
  assert.ok(brain.looksLikeResearch("what's the latest in technology", "what's the latest in technology"));
  assert.ok(brain.looksLikeResearch("explain how quantum computers work", "explain how quantum computers work"));
  assert.ok(brain.looksLikeResearch("find the official documentation for React", "find the official documentation for react"));
  assert.equal(brain.looksLikeResearch("what is my name", "what is my name"), null);
  assert.equal(brain.looksLikeResearch("open notepad", "open notepad"), null);
  assert.equal(brain.looksLikeResearch("search my files for budget", "search my files for budget"), null);

  // Planner routes.
  assert.equal(planner.planRules("write an application for leave for two days").skill, "write_document");
  assert.equal(planner.planRules("make the second paragraph longer").skill, "edit_document");
  assert.equal(planner.planRules("copy the final application").skill, "edit_document");
  assert.equal(planner.planRules("select all text").skill, "select_text");
  assert.equal(planner.planRules("select this paragraph").skill, "select_text");
  assert.equal(planner.planRules("copy this").skill, "clipboard_edit");
  assert.equal(planner.planRules("cut this paragraph").skill, "clipboard_edit");
  assert.equal(planner.planRules("paste it here").skill, "clipboard_edit");
  assert.equal(planner.planRules("undo that").skill, "clipboard_edit");
  assert.equal(planner.planRules("save this document").skill, "clipboard_edit");
  assert.equal(planner.planRules("go to Rahul on WhatsApp").skill, "open_chat");
  assert.equal(planner.planRules("replace two days with three days").skill, "edit_document");
  assert.equal(planner.planRules("tell Priya I reached home").skill, "send_message");
  assert.equal(planner.planRules("tell me about quantum physics")?.skill, undefined);

  // No dashboard redirect in the brain and no embedded credential in source.
  const brainSrc = read("electron", "brain.cjs");
  assert.doesNotMatch(brainSrc, /draft-task/);
  assert.doesNotMatch(brainSrc, /open New Task/i);
  const configSrc = read("electron", "config.cjs");
  assert.doesNotMatch(configSrc, /sk_[a-z0-9]{20,}/i);
  assert.match(configSrc, /ELEVENLABS_API_KEY = process\.env\.ELEVENLABS_API_KEY \|\| ""/);

  // A previously saved build key is removed from prefs.
  const dir = tmpDir("drdoom-sec-");
  try {
    fs.writeFileSync(
      path.join(dir, "radha-data.json"),
      JSON.stringify({
        sessionUserId: "u1",
        users: [{ id: "u1", name: "Alex" }],
        profiles: { u1: { prefs: { elevenLabsKey: "sk_81d0b85b10c45339dd75cc3e5be94c50b49f19497add4390" } } },
      }),
    );
    const store = new Store(dir);
    assert.equal(store.profile("u1").prefs.elevenLabsKey, "");
    assert.equal(store.data.pendingAutomation.length, 0);
    assert.equal(store.data.contacts && typeof store.data.contacts, "object");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Controlling folder sources are listed with honest states.
  const list = integrations.list();
  assert.equal(list.controlSources.length, 9);
  // Source archives are intentionally excluded from Git. The registry must
  // report the real checkout state rather than pretending every vendor archive
  // is installed in a clean CI checkout.
  for (const source of list.controlSources) {
    const folder = path.join(root, source.folder);
    let expectedInstalled = false;
    try { expectedInstalled = fs.existsSync(folder) && fs.readdirSync(folder).length > 0; } catch { expectedInstalled = false; }
    assert.equal(source.installed, expectedInstalled, source.id + " reports the real vendor folder state");
  }
  assert.ok(list.controlSources.every((s) => s.role.length > 5 && s.usedBy.length > 5));
  assert.equal(list.controlSources.find((s) => s.id === "ctl-ollama").mode, "active");
  assert.ok(list.controlSources.filter((s) => s.id !== "ctl-ollama").every((s) => s.mode === "reference"));

  // IPC, preload and renderer wiring.
  const main = read("electron", "main.cjs");
  const preload = read("electron", "preload.cjs");
  for (const channel of ["llm:warmup", "llm:cancel", "llm:health", "web:research", "files:search", "files:read", "files:pick-folder", "contacts:add", "text:active-window"]) {
    assert.ok(main.includes(`"${channel}"`), `main handles ${channel}`);
  }
  for (const method of ["llmWarmup", "llmCancel", "llmHealth", "research", "filesSearch", "filesPickFolder", "contactsAdd"]) {
    assert.ok(preload.includes(`${method}:`), `preload exposes ${method}`);
  }
  const settings = read("src", "pages", "Settings.tsx");
  assert.match(settings, /Warm up model now/);
  assert.match(settings, /Approve a folder/);
  assert.match(settings, /WhatsApp contacts/);
  const dock = read("src", "components", "RadhaDock.tsx");
  assert.match(dock, /streamText/);
  assert.match(dock, /still work/);
  const webBridge = read("src", "lib", "webBridge.ts");
  assert.doesNotMatch(webBridge, /type: "draft-task"/);
});
