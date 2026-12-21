const fs = require("fs");
const path = require("path");
const { ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID } = require("./config.cjs");

const DEFAULT_PREFS = {
  theme: "light",
  responseStyle: "Detailed",
  defaultFormat: "PDF",
  language: "English",
  voiceId: ELEVENLABS_VOICE_ID,
  voiceSpeed: 1,
  permissionLevel: "ask",
  memory: true,
  reduceMotion: false,
  lowGraphics: false,
  elevenLabsKey: ELEVENLABS_API_KEY,
  visionGestures: true,
  visionStartWithApp: false,
  llmKey: "",
  llmBaseUrl: "https://api.openai.com/v1",
  llmModel: "gpt-4o-mini",
  freefallProvider: "",
  simulateRecovery: true,
};

class Store {
  constructor(dir) {
    this.dir = dir;
    // The data file name stays the same so existing installations keep their data.
    this.file = path.join(dir, "radha-data.json");
    this.data = this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return { ...this.defaults(), ...raw };
    } catch {
      return this.defaults();
    }
  }

  defaults() {
    return {
      users: [],
      sessionUserId: null,
      profiles: {},
      tasks: [],
      agentEvents: [],
      lounge: [],
      audit: [],
      lessons: [],
      usage: [],
      files: [],
      automation: [],
      reminders: [],
      feedback: [],
    };
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }

  currentUser() {
    return this.data.users.find((u) => u.id === this.data.sessionUserId) || null;
  }

  profile(userId) {
    if (!userId) userId = "local";
    if (!this.data.profiles[userId]) {
      this.data.profiles[userId] = { survey: {}, prefs: { ...DEFAULT_PREFS } };
    }
    const p = this.data.profiles[userId];
    p.prefs = { ...DEFAULT_PREFS, ...(p.prefs || {}) };
    // Earlier builds used shared library voices that this account cannot use,
    // or female voices. Victor now uses male voices only.
    const oldVoices = ["21m00Tcm4TlvDq8ikWAM", "MF3mGyEYCl7XYWbV9V6O", "pMsXgVXv3BLzUgSXRplE"];
    const femaleVoices = [
      "cgSgspJ2msm6clMCkdW9", "EXAVITQu4vr4xnSDxMaL", "hpp4J3VqNfWAUOO0d1Us", "Xb7hH8MSUJpSbSDYk0k2",
      "FGY2WhTYpPnrIDTdsKH5", "XrExE9yKIg1WjnnlVkGX", "SAz9YHcvj6GT2YYXdXww", "ThT5KcBeYPX3keUQqHPh",
      "XB0fDUnXU5powFXDhCwa", "pFZP5JQG7iQjIQuC4Bku", "Xb7hH8MSUJpSbSDYk0k2",
    ];
    if (oldVoices.includes(p.prefs.voiceId) || femaleVoices.includes(p.prefs.voiceId)) {
      p.prefs.voiceId = DEFAULT_PREFS.voiceId;
    }
    if (typeof p.prefs.voiceId === "string" && p.prefs.voiceId.startsWith("win:")) {
      const maleWin = ["win:Microsoft David", "win:Microsoft Mark", "win:Microsoft Ravi", "win:Microsoft George"];
      if (!maleWin.includes(p.prefs.voiceId)) p.prefs.voiceId = "win:Microsoft David";
    }
    // Old build keys were saved into prefs. Swap them for the current build key.
    // A key typed by the user is kept.
    const oldBuildKeys = [
      "sk_f4f21d057f1a4eddb9ad603415a8c35193ddcc9699f93bd5",
      "sk_51b6321ca1ecf5dc02ea828aa7ea4a46b2cdcdc548a2521e",
    ];
    if (oldBuildKeys.includes(p.prefs.elevenLabsKey)) {
      p.prefs.elevenLabsKey = ELEVENLABS_API_KEY;
    }
    p.survey = p.survey || {};
    return p;
  }

  addAudit(entry) {
    this.data.audit.unshift({
      id: `log-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`,
      ts: new Date().toISOString(),
      ...entry,
    });
    this.data.audit = this.data.audit.slice(0, 2000);
  }

  addUsage(kind, amount, meta = {}) {
    this.data.usage.unshift({
      id: `use-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      ts: new Date().toISOString(),
      kind,
      amount: Number(amount) || 0,
      ...meta,
    });
    this.data.usage = this.data.usage.slice(0, 5000);
  }
}

module.exports = { Store, DEFAULT_PREFS };
