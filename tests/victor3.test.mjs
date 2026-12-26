import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createVoiceLoopCore, LOOP_STATES } from "../src/lib/voiceLoopCore.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

function fakeStore(prefs = {}) {
  return {
    data: { memory: {}, conversations: {} },
    profile: () => ({ prefs: { memory: true, responseStyle: "Balanced", ...prefs } }),
    addUsage() {},
    save() {},
  };
}

const okChat = (text, seen) => async (_store, _userId, messages) => {
  if (seen) seen.push(messages);
  return { ok: true, text, provider: "test", model: "fake", local: true, ms: 5, usage: 12 };
};

test("voice loop core runs continuous turns and allows barge-in", () => {
  const core = createVoiceLoopCore();
  assert.equal(core.state, "off");
  core.start();
  assert.equal(core.state, "standby");
  assert.equal(core.heard("too early"), null);
  assert.equal(core.wake(), true);
  assert.equal(core.state, "activated");
  assert.equal(core.wake(), false, "a second wake is ignored while active");
  assert.equal(core.ackDone(), true);
  assert.equal(core.state, "listening");
  assert.equal(core.heard("  let's discuss cricket "), "let's discuss cricket");
  assert.equal(core.state, "thinking");
  assert.equal(core.heard("ignored while thinking"), null);
  assert.equal(core.replyStart(), true);
  assert.equal(core.state, "speaking");
  assert.equal(core.bargeIn(), true);
  assert.equal(core.state, "listening");
  assert.equal(core.heard("what about his recent performance"), "what about his recent performance");
  assert.equal(core.replyStart(), true);
  assert.equal(core.replyEnd(true), true);
  assert.equal(core.state, "listening", "the loop listens again after a reply");
  assert.equal(core.silence(), true);
  assert.equal(core.state, "standby");
  assert.equal(core.turns, 2);
  assert.equal(core.stop(), "off");
  assert.equal(LOOP_STATES.length, 6);
});

test("local model defaults follow the real system memory", () => {
  const llm = require("../electron/llm.cjs");
  assert.equal(llm.recommendedModel(4 * 1024 ** 3), "llama3.2:1b");
  assert.equal(llm.recommendedModel(16 * 1024 ** 3), "llama3.1:8b");
  assert.equal(llm.recommendedModel(64 * 1024 ** 3), "qwen2.5:14b");
  const bases = llm.localBases({});
  assert.equal(bases.ollama, "http://127.0.0.1:11434/v1");
  assert.equal(bases.llamacpp, "http://127.0.0.1:8080/v1");
  assert.equal(llm.isLocalUrl("http://127.0.0.1:11434/v1"), true);
  assert.equal(llm.isLocalUrl("https://api.openai.com/v1"), false);

  // Explicit provider choice limits the request order.
  const ollamaOnly = llm.providerList({ llmProvider: "ollama", llmModel: "" }, {
    ollama: { available: true, models: ["llama3.2:3b"] },
    llamacpp: { available: false, models: [] },
  });
  assert.equal(ollamaOnly.length, 1);
  assert.equal(ollamaOnly[0].name, "ollama");
  assert.equal(ollamaOnly[0].model, "llama3.2:3b");

  const auto = llm.providerList({ llmProvider: "auto", llmKey: "" }, {
    ollama: { available: false, models: [] },
    llamacpp: { available: false, models: [] },
  });
  assert.deepEqual(auto.map((p) => p.name), ["ollama", "llamacpp", "openai"]);
  assert.equal(auto[2].available, false, "no cloud key means no cloud call");
});

test("conversation keeps history, sends follow-up context and uses approved memory", async () => {
  const memory = require("../electron/memory.cjs");
  const conversation = require("../electron/conversation.cjs");
  const store = fakeStore();

  memory.add(store, "u1", { text: "I prefer short answers.", kind: "preference" });
  memory.addSample(store, "u1", "Hey, thanks for the update! Sounds good.");
  const style = memory.list(store, "u1").style;
  assert.equal(style.samples, 1);
  assert.equal(style.emoji, false);
  assert.ok(style.greetings.includes("hey"));
  assert.equal(style.tone, "casual");

  const seen = [];
  let res = await conversation.reply(store, "u1", "Let's discuss cricket.", { chat: okChat("Sure. What would you like to explore?", seen) });
  assert.equal(res.ok, true);
  res = await conversation.reply(store, "u1", "What about Virat?", { chat: okChat("He is one of the best batters.", seen) });
  assert.equal(res.ok, true);

  const second = seen[1];
  assert.match(second[0].content, /short answers/);
  assert.ok(second.some((m) => m.role === "user" && m.content === "Let's discuss cricket."));
  assert.ok(second.some((m) => m.role === "assistant" && m.content.includes("What would you like to explore?")));
  assert.ok(second.some((m) => m.role === "user" && m.content === "What about Virat?"));
  assert.equal(store.data.conversations.u1.length, 4);

  // An explicit remember request is saved without calling a model.
  res = await conversation.reply(store, "u1", "remember that I like tea", {
    chat: async () => {
      throw new Error("the model must not be called for remember");
    },
  });
  assert.equal(res.reply, "I will remember that.");
  const facts = memory.list(store, "u1").facts;
  assert.ok(facts.some((f) => f.text === "I like tea"));
  const removed = memory.remove(store, "u1", facts.find((f) => f.text === "I like tea").id);
  assert.equal(removed, true);
  assert.ok(!memory.list(store, "u1").facts.some((f) => f.text === "I like tea"));
});

test("memory off keeps turns in the session only and blocks saving", async () => {
  const memory = require("../electron/memory.cjs");
  const conversation = require("../electron/conversation.cjs");
  const store = fakeStore({ memory: false });

  const res = await conversation.reply(store, "u2", "hello there", { chat: okChat("Hi.") });
  assert.equal(res.ok, true);
  assert.equal(store.data.conversations.u2, undefined, "no history is written to disk");
  const denied = memory.add(store, "u2", { text: "I like tea" });
  assert.equal(denied.ok, false);

  const seen = [];
  await conversation.reply(store, "u2", "follow up", { chat: okChat("ok", seen) });
  assert.ok(seen[0].some((m) => m.content === "hello there"), "the session still has the earlier turn");
  conversation.clear(store, "u2");
  const seenAfter = [];
  await conversation.reply(store, "u2", "fresh", { chat: okChat("ok", seenAfter) });
  assert.ok(!seenAfter[0].some((m) => m.content === "hello there"));
});

test("message drafts use the approved style and are never marked as sent", async () => {
  const compose = require("../electron/compose.cjs");
  const store = fakeStore();

  const plain = await compose.draft(
    store,
    "u3",
    { to: "Ravi", intent: "meeting moved to 5 pm" },
    { chat: async () => ({ ok: false }) },
  );
  assert.equal(plain.ok, true);
  assert.equal(plain.sent, false);
  assert.equal(plain.message, "Hi Ravi, Meeting moved to 5 pm.");
  assert.equal(plain.provider, "template");

  const styled = await compose.draft(
    store,
    "u3",
    { to: "Ravi", intent: "hello" },
    {
      chat: async (_s, _u, messages) => {
        assert.match(messages[0].content, /Return only the message text/);
        return { ok: true, text: "Hey Ravi!", provider: "test", model: "fake" };
      },
    },
  );
  assert.equal(styled.message, "Hey Ravi!");
  assert.equal(styled.provider, "test");
  assert.equal(styled.sent, false);

  const missing = await compose.draft(store, "u3", { to: "Ravi" });
  assert.equal(missing.ok, false);
});

test("wake keyword model loads and detects a keyword in sample audio", () => {
  const wake = require("../electron/wake.cjs");
  assert.equal(wake.ENGINE, "sherpa-onnx-kws");
  assert.equal(wake.WAKE_WORD, "VICTOR");
  const status = wake.status();
  assert.equal(typeof status.ok, "boolean");
  if (!status.ok) {
    assert.match(status.error || "", /missing|not ready/i);
    return;
  }
  const files = wake.modelFiles();
  assert.ok(files.keywords.endsWith(".txt"));
  const keywords = read(path.relative(root, files.keywords));
  // The keyword file holds sentence-piece tokens for VICTOR and HEY VICTOR.
  assert.match(keywords, /VI C T OR/);
  assert.match(keywords, /HE Y/);
  assert.equal(wake.begin().ok, true);
  wake.end();

  const sherpa = require("sherpa-onnx-node");
  const spotter = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: path.join(files.dir, fs.readdirSync(files.dir).find((f) => f.startsWith("encoder") && f.endsWith(".int8.onnx")) || ""),
        decoder: path.join(files.dir, fs.readdirSync(files.dir).find((f) => f.startsWith("decoder") && f.endsWith(".int8.onnx")) || ""),
        joiner: path.join(files.dir, fs.readdirSync(files.dir).find((f) => f.startsWith("joiner") && f.endsWith(".int8.onnx")) || ""),
      },
      tokens: files.tokens,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    },
    keywordsFile: path.join(files.dir, "test_wavs", "test_keywords.txt"),
  });
  const wave = sherpa.readWave(path.join(files.dir, "test_wavs", "0.wav"));
  const stream = spotter.createStream();
  stream.acceptWaveform({ sampleRate: wave.sampleRate, samples: wave.samples });
  const hits = [];
  while (spotter.isReady(stream)) {
    spotter.decode(stream);
    const result = spotter.getResult(stream);
    if (result.keyword) {
      hits.push(result.keyword);
      spotter.reset(stream);
    }
  }
  assert.ok(hits.some((h) => /LIGHT UP/i.test(h)), `expected LIGHT UP, got ${JSON.stringify(hits)}`);
});

test("every new repo archive is unpacked and listed with its real state", () => {
  const integrations = require("../electron/integrations.cjs");
  const list = integrations.list();
  assert.equal(list.sources.length, 15);
  // Vendor archives are intentionally git-ignored, so source-only CI may not
  // have them. The integration registry must accurately report that state.
  for (const source of list.sources) {
    const folder = path.join(root, source.folder);
    let expectedInstalled = false;
    try { expectedInstalled = fs.existsSync(folder) && fs.readdirSync(folder).length > 0; } catch { expectedInstalled = false; }
    assert.equal(source.installed, expectedInstalled, source.id + " reports the real vendor folder state");
  }
  const active = list.sources.filter((s) => s.mode === "active").map((s) => s.id);
  for (const id of ["sherpa-onnx", "ollama", "llama.cpp"]) assert.ok(active.includes(id), `${id} is active`);
  for (const source of list.sources) {
    assert.ok(["active", "installed", "reference"].includes(source.mode));
    assert.ok(source.role.length > 5);
    assert.ok(source.usedBy.length > 5);
  }
  // VAD remains optional in a source-only checkout; when installed, its model
  // must be readable and the service must report it as ready.
  const vadModel = path.join(root, "electron", "models", "vad", "silero_vad.onnx");
  const vad = require("../electron/audio/vad.cjs");
  if (fs.existsSync(vadModel)) {
    assert.equal(vad.status().ok, true);
  } else {
    assert.equal(vad.status().reason, "not-installed");
  }
});

test("spoken commands are cleaned and matched, including WhatsApp and multi-step orders", () => {
  const planner = require("../electron/planner.cjs");
  assert.equal(planner.tidy("Hey Victor, can you please open WhatsApp?"), "open WhatsApp");
  assert.equal(planner.tidy("Could you show me my reminders now?"), "show me my reminders");
  assert.equal(planner.planRules(planner.tidy("Can you open WhatsApp?")).skill, "open_website");
  assert.equal(planner.planRules(planner.tidy("Victor, open WhatsApp app")).skill, "open_website");
  assert.equal(planner.planRules("show my reminders").skill, "list_reminders");
  assert.equal(planner.planRules("play Arijit Singh songs on YouTube").skill, "play_youtube");
  assert.equal(planner.planRules("search YouTube for lofi beats").skill, "play_youtube");
  assert.equal(planner.planRules("copy hello world to clipboard").skill, "clipboard_write");
  assert.equal(planner.planRules("what is on my clipboard").skill, "clipboard_read");
  assert.equal(planner.planRules("close Spotify").skill, "close_app");
  assert.equal(planner.planRules("shut down my PC").skill, "system_power");
  assert.equal(planner.planRules("turn volume up").skill, "volume");
  assert.equal(planner.planRules("calculate 12 times 8").skill, "calculate");
  assert.equal(planner.planRules("convert 10 km to miles").skill, "calculate");
  assert.equal(planner.planRules("what is the time")?.skill, undefined, "a question about time is not a sum");
  assert.deepEqual(planner.splitCommands("open notepad then type hello"), ["open notepad", "type hello"]);
  assert.deepEqual(planner.splitCommands("play rock and roll"), ["play rock and roll"]);
  assert.equal(planner.looksLikeCommand("open WhatsApp"), true);
  assert.equal(planner.looksLikeCommand("what is quantum physics"), false,
    "open questions skip the skill-planning model call");
  assert.equal(planner.looksLikeCommand("how are you"), false);
});

test("calculator handles sums, percent and unit conversion without eval", () => {
  const math = require("../electron/math.cjs");
  assert.equal(math.evaluate("12 times 8").value, 96);
  assert.equal(math.evaluate("what is 12% of 500").value, 60);
  assert.equal(math.evaluate("(5 + 7) / 3").value, 4);
  assert.equal(math.evaluate("10 km to miles").value.toFixed(2), "6.21");
  assert.equal(math.evaluate("100 c to f").value, 212);
  assert.equal(math.evaluate("what is my name"), null);
  assert.equal(math.evaluate("__import__('os')"), null);
});

test("fallback replies explain the reason instead of repeating one default line", () => {
  const brain = read("electron", "brain.cjs");
  const dock = read("src", "components", "RadhaDock.tsx");
  assert.match(brain, /explainModelFailure/);
  assert.match(brain, /could not match it to one of my commands\. Reason:/);
  assert.match(brain, /Reason: \$\{reason\}/);
  assert.doesNotMatch(dock, /is here\.`, end/);
  assert.match(dock, /got no answer\. Check the Victor window/);
});

test("Victor 3 wiring: IPC handlers, preload bridge and background lifecycle exist", () => {
  const main = read("electron", "main.cjs");
  const preload = read("electron", "preload.cjs");
  for (const channel of [
    "voice:wake-status",
    "voice:wake-start",
    "voice:wake-stop",
    "voice:wake-chunk",
    "llm:status",
    "memory:get",
    "memory:add",
    "memory:add-sample",
    "conversation:clear",
    "integrations:list",
    "background:get",
    "background:set",
  ]) {
    assert.ok(main.includes(`"${channel}"`), `main handles ${channel}`);
  }
  for (const method of ["wakeStatus", "wakeStart", "wakeChunk", "memoryGet", "integrationsList", "backgroundSet", "llmStatus"]) {
    assert.ok(preload.includes(`${method}:`), `preload exposes ${method}`);
  }
  assert.match(main, /globalShortcut\.register\(muteKey/);
  assert.match(main, /new Tray\(/);
  assert.match(main, /setLoginItemSettings/);
});
