import type { RadhaBridge, RadhaEvent } from "./bridge";
import type { AppData, LoungeMessage, OutputFile, PlanStep, Prefs, RadhaAction, Task } from "./types";

/**
 * Browser demo backend.
 *
 * The desktop app talks to the Electron engine. When the UI is opened in a
 * plain browser (the preview), this small stand-in keeps the same shape so
 * every screen works. It runs only in the browser and saves nothing.
 */

const DEMO_SKILLS = [
  { id: "open_app", title: "Open an app", level: "safe" as const, args: ["app"], examples: ["Open Calculator"] },
  { id: "open_website", title: "Open a website", level: "safe" as const, args: ["site"], examples: ["Open YouTube"] },
  { id: "play_media", title: "Play a video or song", level: "safe" as const, args: ["name"], examples: ["Play my holiday video"] },
  { id: "create_folder", title: "Create a folder", level: "safe" as const, args: ["name"], examples: ["Make a folder called Project Alpha"] },
  { id: "screenshot", title: "Take a screenshot", level: "safe" as const, args: [], examples: ["Take a screenshot"] },
  { id: "trim_video", title: "Trim a video", level: "sensitive" as const, args: ["file", "start"], examples: ["Trim the first 10 seconds off the clip"] },
  { id: "send_email", title: "Write an email", level: "sensitive" as const, args: ["to", "subject"], examples: ["Email priya@example.com the report"] },
  { id: "delete_file", title: "Delete files to the Recycle Bin", level: "high" as const, args: ["name"], examples: ["Delete the old drafts"] },
];

// Mirrors the engine registry. The core keeps id "coordinator" but shows as Victor.
const AGENTS = [
  {
    id: "coordinator",
    name: "Victor",
    role: "Plans, assigns, tracks and recovers",
    group: "core",
    capabilities: [
      "Turns your request into a plan",
      "Assigns each step to one agent",
      "Asks for a missing detail instead of guessing",
      "Validates the plan before any step runs",
      "Retries or repairs a failed step",
    ],
    tools: ["Plan builder", "Plan validator", "Local task store"],
  },
  {
    id: "document",
    name: "Document",
    role: "Reads files, runs OCR, finds the facts",
    group: "input",
    capabilities: [
      "Copies your files into the task folder",
      "Reads the text layer of a PDF",
      "Runs local OCR when a page has no text",
      "Keeps page numbers for the evidence list",
    ],
    tools: ["PDF reader", "Local OCR", "Word reader"],
  },
  {
    id: "research",
    name: "Research",
    role: "Finds topics and cites the source",
    group: "input",
    capabilities: [
      "Groups the source into topics",
      "Ranks the topics by weight",
      "Gives evidence lines with page numbers",
    ],
    tools: ["Topic finder", "Evidence lines"],
  },
  {
    id: "data",
    name: "Data",
    role: "Calculations and charts",
    group: "input",
    capabilities: ["Reads spreadsheet values", "Adds totals and differences"],
    tools: ["Sheet reader"],
  },
  {
    id: "writer",
    name: "Writer",
    role: "Writes the report in your voice",
    group: "content",
    capabilities: [
      "Drafts the report from the source only",
      "Writes Markdown, PDF and Word files",
      "Uses the connected AI model when a key is set",
      "Follows your saved answer style",
    ],
    tools: ["Markdown writer", "PDF writer", "Word writer", "Optional AI model"],
  },
  {
    id: "presentation",
    name: "Presentation",
    role: "Builds slides and layouts",
    group: "content",
    capabilities: [
      "Builds the deck from the approved report",
      "Puts one idea on each slide",
      "Keeps the source note on the slide",
    ],
    tools: ["Slide builder"],
  },
  {
    id: "verification",
    name: "Verification",
    role: "Checks every claim against the source",
    group: "quality",
    capabilities: [
      "Checks each claim against the source",
      "Scores the result out of 100",
      "Lists gaps and the evidence used",
      "Blocks a weak result before you see it",
    ],
    tools: ["Source comparison", "Verification score", "Evidence list"],
  },
];

const now = () => new Date().toISOString();
const ago = (mins: number) => new Date(Date.now() - mins * 60000).toISOString();

const listeners = new Set<(event: RadhaEvent) => void>();
const emit = (event: RadhaEvent) => listeners.forEach((fn) => fn(event));

function makeTask(instruction: string, status: Task["status"], ageMins: number): Task {
  const plan: { objective: string; steps: PlanStep[] } = {
    objective: instruction,
    steps: [
      { id: "s1", agentId: "coordinator", title: "Break the request into steps", detail: "Read the instruction and pick the agents.", status: status === "completed" ? "done" : "done", startedAt: ago(ageMins), endedAt: ago(ageMins - 0.2) },
      { id: "s2", agentId: "document", title: "Read the source files", detail: "Extract text and run OCR where the page has no text.", status: status === "completed" ? "done" : "done", startedAt: ago(ageMins - 0.3), endedAt: ago(ageMins - 1) },
      { id: "s3", agentId: "research", title: "Add outside facts", detail: "Search the web and keep only cited pages.", status: status === "completed" ? "done" : "done", startedAt: ago(ageMins - 1.1), endedAt: ago(ageMins - 1.8) },
      { id: "s4", agentId: "writer", title: "Write the report", detail: "Short sections, plain English, no invented facts.", status: status === "completed" ? "done" : "running", startedAt: ago(ageMins - 2), endedAt: status === "completed" ? ago(ageMins - 3) : null },
      { id: "s5", agentId: "presentation", title: "Build the slides", detail: "One idea per slide with the source note.", status: status === "completed" ? "done" : "pending", startedAt: status === "completed" ? ago(ageMins - 3.1) : null, endedAt: status === "completed" ? ago(ageMins - 3.4) : null },
      { id: "s6", agentId: "verification", title: "Verify against the source", detail: "Check each claim, score the result, list gaps.", status: status === "completed" ? "done" : "pending", startedAt: status === "completed" ? ago(ageMins - 3.5) : null, endedAt: status === "completed" ? ago(ageMins - 3.9) : null },
    ],
  };
  const outputs: OutputFile[] =
    status === "completed"
      ? [
          { id: `f-${instruction.slice(0, 4)}-1`, taskId: "t1", userId: "demo", label: "Report", name: "Victor report.pdf", path: "C:\\Victor\\report.pdf", kind: "pdf", size: 184320, createdAt: ago(ageMins - 4), verified: true },
          { id: `f-${instruction.slice(0, 4)}-2`, taskId: "t1", userId: "demo", label: "Slides", name: "Victor slides.pptx", path: "C:\\Victor\\slides.pptx", kind: "pptx", size: 940032, createdAt: ago(ageMins - 4), verified: true },
        ]
      : [];
  return {
    id: `t-${Math.random().toString(36).slice(2, 8)}`,
    userId: "demo",
    userName: "Alex",
    instruction,
    files: [],
    status,
    createdAt: ago(ageMins),
    updatedAt: ago(Math.max(0, ageMins - 3)),
    completedAt: status === "completed" ? ago(ageMins - 4) : undefined,
    plan,
    outputs,
    verification:
      status === "completed"
        ? {
            score: 94,
            checks: [
              { id: "v1", label: "Every claim has a source", status: "pass", detail: "18 of 18 claims point to a page." },
              { id: "v2", label: "Completeness", status: "pass", detail: "All six requested sections are there." },
              { id: "v3", label: "Numbers match the sheet", status: "warn", detail: "One total is rounded. Check before you send." },
              { id: "v4", label: "Formatting", status: "pass", detail: "Headings, page numbers and captions are set." },
            ],
            evidence: ["audit.pdf p.1: Scanned page one of the audit.", "audit.pdf p.2: The warehouse roof needs repair."],
            issues: ["The total on page 4 is rounded to the nearest hundred."],
            verifiedAt: ago(ageMins - 4),
          }
        : null,
    recovery: 0,
    cancelled: false,
    sourceSummary: { words: 1840, files: ["audit.pdf"], ocrPages: 2 },
  };
}

function seed(): AppData {
  const first = makeTask("Read the audit PDF and make a short report with slides.", "completed", 96);
  const second = makeTask("Compare the two budget sheets and find what changed this month.", "running", 2);
  const third = makeTask("Draft a one-page summary of the safety notes for the team.", "completed", 300);
  const lounge: LoungeMessage[] = [
    { id: "l1", taskId: first.id, agentId: "coordinator", text: "Plan is ready. Document Agent reads the file first.", kind: "talk", ts: ago(98) },
    { id: "l2", taskId: first.id, agentId: "document", text: "Two scanned pages read with local OCR. Confidence 91%.", kind: "talk", ts: ago(97) },
    { id: "l3", taskId: first.id, agentId: "verification", text: "Check done. 18 of 18 claims have a page. One rounded total.", kind: "verify", ts: ago(94) },
    { id: "l4", taskId: second.id, agentId: "coordinator", text: "Handing the sheet difference to Data Agent.", kind: "talk", ts: ago(1) },
  ];
  return {
    user: { id: "demo", name: "Alex", email: "alex@example.com" },
    profile: {
      survey: {
        callMe: "Alex",
        userType: "Founder",
        purpose: "Work and research",
        language: "English",
        answerStyle: "Balanced",
        tone: "Warm",
        learnStyle: "Examples first",
        format: "PDF",
        theme: "light",
        permissionLevel: "ask",
        remember: true,
        completedAt: ago(2000),
      },
      prefs: {
        theme: "light",
        responseStyle: "Balanced",
        defaultFormat: "PDF",
        language: "English",
        voiceId: "onwK4e9ZLuTAKqWW03F9",
        voiceSpeed: 1,
        permissionLevel: "ask",
        memory: true,
        reduceMotion: false,
        lowGraphics: false,
        elevenLabsKey: "",
        llmKey: "",
        llmBaseUrl: "https://api.openai.com/v1",
        llmModel: "gpt-4o-mini",
        simulateRecovery: true,
        visionGestures: true,
        visionStartWithApp: false,
        callMe: "Alex",
      },
    },
    tasks: [second, first, third],
    files: [...first.outputs, ...third.outputs],
    audit: [
      { id: "a1", ts: ago(1), agentId: "data", action: "agent.step", status: "ok", detail: "Reading budget.xlsx" },
      { id: "a2", ts: ago(96), agentId: "document", action: "ocr.pages", status: "ok", detail: "2 pages" },
      { id: "a3", ts: ago(120), action: "settings.updated", status: "ok", detail: "theme" },
    ],
    lounge,
    automation: [
      { id: "act1", ts: ago(4), action: "open_app", title: "Open an app", level: "safe" as const, status: "ok" as const, detail: "Spotify", ms: 420 },
      { id: "act2", ts: ago(9), action: "create_folder", title: "Create a folder", level: "safe" as const, status: "ok" as const, detail: "Project Alpha", ms: 90 },
      { id: "act3", ts: ago(22), action: "trim_video", title: "Trim a video", level: "sensitive" as const, status: "ok" as const, detail: "holiday.mp4 · 00:10", ms: 2100 },
      { id: "act4", ts: ago(37), action: "send_email", title: "Write an email", level: "sensitive" as const, status: "denied" as const, detail: "You said no", ms: 0 },
    ],
    usage: Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, ts: ago(i * 60), kind: i % 3 ? "voice" : "search", amount: 1 })),
    lessons: [{ id: "ls1", taskId: first.id, userId: "demo", text: "Keep reports to two pages for the audit.", createdAt: ago(90) }],
    feedback: [],
    agents: AGENTS,
    version: "1.0.0",
    platform: "browser-preview",
  };
}

let data = seed();
let contacts: import("./types").Contact[] = [];

function bootstrap(): AppData {
  return JSON.parse(JSON.stringify(data));
}

const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

function advance(taskId: string) {
  const task = data.tasks.find((t) => t.id === taskId);
  if (!task || !task.plan || task.status !== "running") return;
  const steps = task.plan.steps;
  const running = steps.find((s) => s.status === "running") || steps.find((s) => s.status === "pending");
  if (!running) {
    task.status = "completed";
    task.completedAt = now();
    task.verification = {
      score: 92,
      checks: [
        { id: "v1", label: "Every claim has a source", status: "pass", detail: "All numbers come from the two sheets." },
        { id: "v2", label: "Completeness", status: "pass", detail: "Both months compared." },
        { id: "v3", label: "Formatting", status: "warn", detail: "The table is wide. Check it on one page." },
      ],
      evidence: ["budget.xlsx row 12: travel down 18%", "budget.xlsx row 19: tools up 6%"],
      issues: ["The table needs a smaller font on page 2."],
      verifiedAt: now(),
    };
    const file: OutputFile = {
      id: `f-${Date.now()}`,
      taskId: task.id,
      userId: "demo",
      label: "Report",
      name: "Budget comparison.pdf",
      path: "C:\\Victor\\budget-comparison.pdf",
      kind: "pdf",
      size: 210944,
      createdAt: now(),
      verified: true,
    };
    task.outputs = [file];
    data.files = [file, ...data.files];
    emit({ type: "file:new", file });
    emit({ type: "task:update", task: JSON.parse(JSON.stringify(task)) });
    window.setTimeout(() => emit({ type: "task:done", task: JSON.parse(JSON.stringify(task)) }), 300);
    return;
  }
  running.status = "done";
  running.endedAt = now();
  const next = steps.find((s) => s.status === "pending");
  if (next) {
    next.status = "running";
    next.startedAt = now();
    task.currentStep = next.id;
    const message: LoungeMessage = {
      id: `l-${Date.now()}`,
      taskId: task.id,
      agentId: next.agentId,
      text: next.detail,
      kind: "talk",
      ts: now(),
    };
    data.lounge = [message, ...data.lounge];
    emit({ type: "lounge", message });
    emit({ type: "agent:event", event: { id: `e-${Date.now()}`, taskId: task.id, agentId: next.agentId, text: next.detail, ts: now(), state: "working" } });
  }
  task.updatedAt = now();
  emit({ type: "task:update", task: JSON.parse(JSON.stringify(task)) });
  window.setTimeout(() => advance(taskId), 2400);
}

function reply(text: string): { reply: string; action?: RadhaAction } {
  const t = text.toLowerCase().trim();
  if (/^(hi|hello|hey)\b/.test(t)) return { reply: "Hey. What should we work on?" };
  if (/camera on|start camera|turn on the camera/.test(t)) return { reply: "Camera on. Show your hand to move around.", action: { type: "camera", on: true } };
  if (/camera off|stop camera/.test(t)) return { reply: "Camera off. I am not looking any more.", action: { type: "camera", on: false } };
  if (/look at this|what do you see|what is this/.test(t)) return { reply: "Let me have a look.", action: { type: "look" } };
  if (/scroll down/.test(t)) return { reply: "Scrolling down.", action: { type: "scroll", delta: 320 } };
  if (/scroll up/.test(t)) return { reply: "Scrolling up.", action: { type: "scroll", delta: -320 } };
  if (t === "stop") return { reply: "Stopped.", action: { type: "stop" } };
  for (const [page, words] of [
    ["files", ["files"]],
    ["monitor", ["monitor", "running tasks"]],
    ["analysis", ["analysis"]],
    ["vault", ["vault"]],
    ["agents", ["agents", "lounge"]],
    ["settings", ["settings"]],
    ["home", ["home", "dashboard"]],
  ] as const) {
    if (words.some((w) => t === w || t === `open ${w}` || t === `go to ${w}` || t === `show ${w}`)) {
      return { reply: `Opening ${page}.`, action: { type: "navigate", page } };
    }
  }
  if (/dark mode|light mode/.test(t)) {
    return { reply: "Switching the theme.", action: { type: "theme", theme: t.includes("dark") ? "dark" : "light" } };
  }
  if (/^(read|make|write|create|summar|analyz)/.test(t)) {
    return { reply: "Writing, file reading and research run in the Windows app. In this preview I cannot open Notepad or read your files." };
  }
  return { reply: "This is the preview build, so I answer from a small local script. In the Windows app I run the full engine, plan the work and use my agents." };
}

export function installWebBridge() {
  if (typeof window === "undefined" || window.radha) return;
  const bridge: RadhaBridge = {
    bootstrap: async () => bootstrap(),
    // Signing in again restores the demo account; sign out only clears the user.
    login: async () => {
      data = seed();
      return { ok: true, data: bootstrap() };
    },
    register: async () => {
      data = seed();
      return { ok: true, data: bootstrap() };
    },
    guest: async () => {
      data = seed();
      return { ok: true, data: bootstrap() };
    },
    logout: async () => {
      data = { ...bootstrap(), user: null };
      return { ok: true, data: bootstrap() };
    },
    saveSurvey: async (survey) => {
      if (data.profile) data.profile.survey = { ...data.profile.survey, ...survey, completedAt: now() };
      return { ok: true, data: bootstrap() };
    },
    savePrefs: async (patch) => {
      if (data.profile) data.profile.prefs = { ...data.profile.prefs, ...(patch as Partial<Prefs>) };
      return { ok: true, data: bootstrap() };
    },
    pickFiles: async () => ({ ok: false, files: [] }),
    startTask: async ({ instruction }) => {
      const task = { ...makeTask(instruction, "running", 0) };
      task.plan?.steps.forEach((s, i) => {
        s.status = i === 0 ? "running" : "pending";
        s.startedAt = i === 0 ? now() : null;
        s.endedAt = null;
      });
      data.tasks = [task, ...data.tasks];
      emit({ type: "task:created", task: JSON.parse(JSON.stringify(task)) });
      window.setTimeout(() => advance(task.id), 1800);
      return { ok: true, task };
    },
    cancelTask: async (taskId) => {
      const task = data.tasks.find((t) => t.id === taskId);
      if (task) {
        task.cancelled = true;
        task.status = "cancelled";
        emit({ type: "task:update", task: JSON.parse(JSON.stringify(task)) });
      }
      return { ok: true };
    },
    reply: async (text) => {
      await wait(420);
      return reply(text);
    },
    autoSkills: async () => ({ ok: true, skills: DEMO_SKILLS }),
    autoCheck: async () => ({ ok: true, system: { powershell: "preview", startApps: 186, ffmpeg: true, browser: { open: false, url: "" }, folders: 6 } }),
    autoRun: async (text: string) => ({
      ok: false,
      status: "failed" as const,
      reply: `The browser preview cannot control your PC. In the Windows app “${text}” would run as a real action.`,
    }),
    autoApprove: async () => ({ ok: false, status: "failed" as const, reply: "Not available in the preview." }),
    autoDeny: async () => ({ ok: true, reply: "Nothing changed." }),
    autoHistory: async () => ({ ok: true, rows: data.automation || [] }),
    autoWaiting: async () => ({ ok: true, rows: [] }),
    autoStop: async () => ({ ok: true }),
    commandPreview: async (text: string) => ({
      ok: true,
      understood: false,
      text,
      hint: "The browser preview cannot run commands. Use the Windows app.",
    }),
    commandRun: async (text: string) => ({
      ok: false,
      status: "failed" as const,
      reply: `The browser preview cannot control your PC. In the Windows app “${text}” would run as a real action.`,
    }),
    commandLibrary: async () => ({ ok: true, skills: DEMO_SKILLS, apps: { ok: true, apps: [], connectors: [], installedCount: 0 } }),
    reminders: async () => ({ ok: true, rows: [] }),
    feedbackSubmit: async ({ text, taskId }) => {
      const item = {
        id: `fb-${Date.now()}`,
        userId: "demo",
        taskId,
        text,
        key: "note",
        value: "note",
        scope: "general",
        proposal: text,
        confidence: 0.4,
        source: taskId ? `task ${taskId}` : "user correction",
        status: "pending" as const,
        createdAt: now(),
      };
      data.feedback = [item, ...(data.feedback || [])];
      return { ok: true, item };
    },
    feedbackConfirm: async ({ id, accept, remember }) => {
      const item = (data.feedback || []).find((r) => r.id === id);
      if (!item) return { ok: false, error: "Not found." };
      item.status = accept ? (remember === false ? "task-only" : "confirmed") : "dismissed";
      return { ok: true, item };
    },
    feedbackDelete: async (id) => {
      data.feedback = (data.feedback || []).filter((r) => r.id !== id);
      return { ok: true };
    },
    lookAt: async () => ({
      ok: false,
      reason: "no-key",
      error: "The browser preview has no AI model. In the Windows app, add a model key and Victor will explain the picture.",
    }),
    search: async (query) => ({
      ok: true,
      results: [
        { title: `Preview result for “${query}”`, snippet: "Web search runs in the Windows app.", url: "https://example.com" },
      ],
    }),
    research: async (query) => ({
      ok: false,
      query,
      error: "Live web research runs in the Windows app.",
      sources: [],
    }),
    llmHealth: async () => ({ ok: false, provider: "", model: "", state: "offline", error: "Model detection runs in the Windows app." }),
    llmWarmup: async () => ({ ok: false, error: "Ollama warm-up runs in the Windows app." }),
    llmCancel: async () => ({ ok: true, cancelled: 0 }),
    contactsList: async () => ({ ok: true, contacts: contacts }),
    contactsAdd: async ({ name, phone, aliases }) => {
      const clean = String(name || "").trim();
      const digits = String(phone || "").replace(/\D/g, "");
      if (clean.length < 2) return { ok: false, error: "Add a contact name." };
      if (digits.length < 8) return { ok: false, error: "Add a phone number with country code." };
      const contact = { id: `ct-${Date.now()}`, name: clean, phone: digits, aliases: aliases || [] };
      contacts.push(contact);
      return { ok: true, contact };
    },
    contactsRemove: async (id) => {
      const before = contacts.length;
      contacts = contacts.filter((c) => c.id !== id);
      return { ok: true, removed: before - contacts.length };
    },
    filesStatus: async () => ({
      ok: false,
      building: false,
      files: 0,
      contentIndexed: 0,
      builtAt: null,
      truncated: false,
      error: "File indexing runs in the Windows app.",
      roots: [],
    }),
    filesDrives: async () => ({ ok: false, drives: [] }),
    filesPickFolder: async () => ({ ok: false, error: "Folder access runs in the Windows app." }),
    filesApprove: async () => ({ ok: false, error: "Folder access runs in the Windows app." }),
    filesRemoveApproved: async () => ({ ok: false }),
    filesRebuildIndex: async () => ({ ok: false, building: false, files: 0, contentIndexed: 0, builtAt: null, truncated: false, roots: [] }),
    filesSearch: async (payload) => ({ ok: false, query: payload.query, files: [], error: "File search runs in the Windows app." }),
    filesRead: async () => ({ ok: false, error: "File reading runs in the Windows app." }),
    filesOpenPath: async () => ({ ok: false, error: "Opening files runs in the Windows app." }),
    textActiveWindow: async () => ({ process: "preview", title: "" }),
    speak: async () => ({ ok: false, reason: "no-key" }),
    speakStream: async (payload) => ({ ok: false, streamId: payload.streamId, reason: "desktop-only", error: "Streaming speech needs the Windows app." }),
    speakCancel: async () => ({ ok: true, cancelled: false }),
    elevenStatus: async () => ({
      ok: false,
      state: "unavailable",
      reason: "desktop-only",
      message: "ElevenLabs runs in the Windows app.",
      voices: [],
      quota: null,
      hasKey: false,
    }),
    keyStatus: async () => ({ ok: true, hasKey: false, mask: "" }),
    keySet: async () => ({ ok: false, error: "The secure key vault needs the Windows app." }),
    keyClear: async () => ({ ok: true, hasKey: false }),
    transcribe: async () => ({ ok: false, local: true, reason: "desktop-only", error: "Local speech input needs the Windows app." }),
    speechStatus: async () => ({ ok: false, local: true, reason: "desktop-only", error: "Local speech input needs the Windows app." }),
    audioStatus: async () => ({ ok: false, error: "Audio engines need the Windows app." }),
    speakerEnroll: async () => ({ ok: false, error: "A voice profile needs the Windows app." }),
    speakerVerify: async () => ({ ok: false, enrolled: false, decision: "skipped" as const, score: null }),
    speakerDelete: async () => ({ ok: false }),
    audioAnalyze: async () => ({ ok: false, error: "Audio analysis needs the Windows app." }),
    voices: async () => ({ ok: false, reason: "desktop-only", voices: [] }),
    systemVoices: async () => ({ ok: false, voices: [] }),
    desktopAction: async () => ({ ok: false, error: "The preview cannot open apps on your PC." }),
    allowedApps: async () => ["notepad", "calculator", "paint", "explorer", "settings"],
    pointerMove: () => undefined,
    pointerDown: async () => ({ ok: false, error: "The preview cannot move the system pointer." }),
    pointerUp: async () => ({ ok: false }),
    pointerReleaseAll: async () => ({ ok: false }),
    pointerClick: async () => ({ ok: false }),
    pointerDouble: async () => ({ ok: false }),
    pointerRight: async () => ({ ok: false }),
    pointerWheel: async () => ({ ok: false, error: "The preview cannot scroll the system pointer." }),
    pointerMoveBy: async () => ({ ok: false, error: "The preview cannot move the system pointer." }),
    pointerInfo: async () => ({
      ok: false,
      ready: false,
      running: false,
      screen: { width: 1920, height: 1080, scale: 1 },
      displays: 1,
      error: "The preview cannot move the system pointer. Use the Windows app.",
    }),
    pointerStop: async () => ({ ok: true }),
    revealFile: async () => ({ ok: false }),
    openFile: async () => ({ ok: false, error: "The preview cannot open files." }),
    openExternal: async (url) => {
      window.open(url, "_blank", "noopener");
    },
    minimize: async () => undefined,
    maximize: async () => undefined,
    close: async () => undefined,
    onEvent: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  window.radha = bridge;
}
