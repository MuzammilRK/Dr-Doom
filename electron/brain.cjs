const { webSearch } = require("./web.cjs");
const automation = require("./automation.cjs");
const persona = require("./persona.cjs");

const NAV_WORDS = [
  { page: "home", words: ["home", "dashboard"] },
  { page: "new-task", words: ["new task", "start a task", "create a task"] },
  { page: "monitor", words: ["monitor", "progress", "running task"] },
  { page: "intelligence", words: ["intelligence", "task intelligence", "verification report"] },
  { page: "reliability", words: ["reliability", "performance", "diagnostics"] },
  { page: "analysis", words: ["analysis", "analytics", "charts", "track record"] },
  { page: "vault", words: ["vault"] },
  { page: "agents", words: ["agent lounge", "agents", "lounge"] },
  { page: "files", words: ["files", "downloads"] },
  { page: "history", words: ["history", "logs", "audit"] },
  { page: "settings", words: ["settings", "preferences"] },
];

function smallTalk(text, profile) {
  const t = text.toLowerCase();
  const name = profile?.prefs?.callMe || "there";
  if (/^(hi|hello|hey|namaste|good (morning|evening|afternoon))\b/.test(t)) {
    return `Hello ${name}. I am here. What should we work on?`;
  }
  if (/how are you/.test(t)) return "I am running well. All agents are calm and ready. How are you feeling today?";
  if (/who are you|what are you|your name/.test(t)) {
    return persona.identityAnswer();
  }
  if (/thank/.test(t)) return "You are welcome. I will keep the files in your library.";
  if (/what can you do|help me|capabilities/.test(t)) {
    return "I can read your files, plan work, run seven agents, make reports and slides, verify them, search the web and track your progress in Analysis. You can also just talk to me.";
  }
  if (/time|date/.test(t) && t.length < 30) {
    return `It is ${new Date().toLocaleString()}.`;
  }
  return null;
}

/**
 * Victor's conversation brain. Uses the connected model when a key exists.
 * Otherwise it answers from local rules and can start real tasks/searches.
 */
async function reply(store, userId, text) {
  const profile = store.profile(userId);
  const prefs = profile.prefs;
  const clean = String(text || "").trim();
  if (!clean) return { reply: "I am listening." };
  const lower = clean.toLowerCase();

  // Navigation commands
  for (const item of NAV_WORDS) {
    if (item.words.some((w) => lower === w || lower === `open ${w}` || lower === `go to ${w}` || lower === `show me ${w}` || lower === `show ${w}`)) {
      return { reply: `Opening ${item.page.replace("-", " ")}.`, action: { type: "navigate", page: item.page } };
    }
  }

  if (/^(stop|stop now|halt|cancel|stop everything)$/.test(lower)) {
    return { reply: "Stopped. The camera is off and no more steps will run.", action: { type: "stop" } };
  }

  // Camera and gesture commands. These work by voice and match the hand controls.
  if (/^(?:turn on|start|open|wake|switch on)(?: the)? camera$/.test(lower) || lower === "camera on") {
    return { reply: "Camera on. The light shows when I am looking. Show your hand to move around.", action: { type: "camera", on: true } };
  }
  if (/^(?:turn off|stop|close|sleep|switch off)(?: the)? camera$/.test(lower) || lower === "camera off" || lower === "vision off") {
    return { reply: "Camera off. I am not looking any more.", action: { type: "camera", on: false } };
  }
  if (/^(?:use|start|turn on|enable)(?: my)? hands?$/.test(lower) || /^(?:gesture|hands) mode(?: on)?$/.test(lower)) {
    return { reply: "Gesture mode is on. Swipe to change screens and show a victory sign to scroll.", action: { type: "gestures", on: true } };
  }
  if (/^(?:pause|stop|turn off|disable)(?: the)? (?:gestures?|hands?)$/.test(lower) || lower === "gesture mode off") {
    return { reply: "Gesture mode paused. I will still answer your voice.", action: { type: "gestures", on: false } };
  }
  if (/^(?:look at this|what do you see|what is this|what's this|take a look|see this)\b/.test(lower)) {
    return { reply: "Let me have a look.", action: { type: "look" } };
  }
  const scrollMatch = lower.match(/^scroll (down|up|a bit down|a bit up)$/);
  if (scrollMatch) {
    const down = scrollMatch[1].includes("down");
    return { reply: down ? "Scrolling down." : "Scrolling up.", action: { type: "scroll", delta: down ? 320 : -320 } };
  }
  if (/^(?:next|forward)(?: screen| page)?$/.test(lower)) {
    return { reply: "Next screen.", action: { type: "gesture-next" } };
  }
  if (/^(?:previous|back|go back)(?: screen| page)?$/.test(lower)) {
    return { reply: "Back one screen.", action: { type: "gesture-prev" } };
  }

  const themeMatch = lower.match(/(dark|light) mode/);
  if (themeMatch && clean.split(/\s+/).length <= 5) {
    return {
      reply: `Switching to ${themeMatch[1]} mode.`,
      action: { type: "theme", theme: themeMatch[1] },
    };
  }

  // System control. A real skill runs here, or waits for your yes.
  const action = await automation.handle(store, userId, clean);
  if (action.status !== "unknown") {
    return { reply: action.reply, action: { type: "automation", status: action.status }, auto: action };
  }

  const searchMatch = clean.match(/^(?:search|look up|google|find online|search the web)(?: for)?\s+(.+)/i);
  if (searchMatch) {
    const result = await webSearch(searchMatch[1]);
    if (!result.ok || !result.results.length) {
      return { reply: "I could not reach the web just now. The manual search box still works." };
    }
    const lines = result.results.slice(0, 3).map((r, i) => `${i + 1}. ${r.title}. ${r.snippet}`);
    return {
      reply: `Here is what I found for ${searchMatch[1]}. ${lines.join(" ")}`,
      sources: result.results.slice(0, 3),
      action: { type: "sources", sources: result.results.slice(0, 3) },
    };
  }

  // Task creation intent
  if (/^(please\s+)?(read|analy[sz]e|summari[sz]e|make|create|prepare|write|generate|build|turn)\b/i.test(clean) ||
      /report|slides|presentation|questions|notes/i.test(clean) && clean.split(/\s+/).length > 3) {
    return {
      reply: "Understood. I need the source files for that. I will open New Task and put your words in the box. Drop your files there, then say start.",
      action: { type: "draft-task", instruction: clean },
    };
  }

  // Small talk first
  const talk = smallTalk(clean, profile);
  if (talk) return { reply: talk };

  // Connected model
  const key = prefs.llmKey || process.env.OPENAI_API_KEY;
  if (key) {
    const base = (prefs.llmBaseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
    const model = prefs.llmModel || process.env.OPENAI_MODEL || "gpt-4o-mini";
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          temperature: 0.6,
          messages: [
            {
              role: "system",
              content: persona.systemPrompt(
                "You can start tasks, open screens and search the web. Never claim you did something you did not do. " +
                  `The user's name is ${prefs.callMe || "friend"} and they prefer ${prefs.responseStyle} answers.`,
              ),
            },
            { role: "user", content: clean },
          ],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const answer = data?.choices?.[0]?.message?.content;
        if (answer) {
          store.addUsage("tokens", data.usage?.total_tokens ?? 300, { kind: "chat" });
          store.save();
          return { reply: String(answer).trim() };
        }
      }
    } catch {
      // fall through to the local answer
    }
  }

  return {
    reply:
      "I did not catch a task in that. You can ask me to read a file, make a report, search the web, or open Analysis. " +
      "I can also just talk, if you prefer.",
  };
}

module.exports = { reply };
