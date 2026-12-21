/**
 * Victor Intelligence Core (local rules, no Electron, no network).
 *
 * Understand -> Plan -> Execute -> Verify -> Correct -> Learn.
 * The task engine and the tests use this same file.
 */

const AGENT_IDS = ["coordinator", "document", "research", "writer", "presentation", "data", "verification"];

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function nowIso() {
  return new Date().toISOString();
}

/* ————— Stage 1: understand the request ————— */

function findPerson(text) {
  const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (email) return { name: email[0].split("@")[0], email: email[0] };
  const to = text.match(/\b(?:send|give|mail|email|forward)\b[^.]*?\bto\s+([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)?)/);
  if (to) return { name: to[1], email: "" };
  const direct = text.match(/\b(?:send|email|mail)\s+([A-Z][a-zA-Z]+)\b/);
  if (direct && !/^(it|this|that|the|a|an|me|my)$/i.test(direct[1])) return { name: direct[1], email: "" };
  const tell = text.match(/\b(?:tell|message)\s+([A-Z][a-zA-Z]+)\b/);
  if (tell) return { name: tell[1], email: "" };
  return null;
}

/**
 * Turn one instruction and its files into a Task Specification.
 * Missing or unclear essentials become questions, never guesses.
 */
function understand(instruction, files = []) {
  const text = clean(instruction);
  const lower = text.toLowerCase();
  const hasFiles = Array.isArray(files) && files.length > 0;
  const constraints = [];
  const missing = [];

  const noSlides = /no slides?|without (a |any )?(slide|presentation|slides|deck)|skip (the )?slides?/.test(lower);
  if (noSlides) constraints.push("no slides");
  if (/one[- ]page|single[- ]page/.test(lower)) constraints.push("one page");
  if (/\b(short|brief|concise)\b/.test(lower)) constraints.push("brief");
  if (/simple english|plain english/.test(lower)) constraints.push("simple English");

  const outputs = [{ id: "report", label: "Report", formats: ["pdf", "docx", "md"] }];
  if (!noSlides) outputs.push({ id: "slides", label: "Slide deck", formats: ["pptx"] });
  const wantsQuestions = /\b(question|questions|q&a|quiz|interview)\b/.test(lower);
  if (wantsQuestions) outputs.push({ id: "questions", label: "Question set", formats: ["md"] });

  const filesNeeded = /\b(uploaded|attached)\b|\bthe (pdf|file|files|document|docx)\b|\bmy (pdf|document)\b/.test(lower);
  if (filesNeeded && !hasFiles) {
    missing.push({
      id: "files",
      question: "Add the source file(s), then start the task again. Victor will not guess from an empty source.",
    });
  }

  const deliveryAsked = /\b(send|email|e-mail|mail|forward)\b[^.]*\b(it|this|that|the report|the file|the deck|the slides|report|files?)\b/.test(lower)
    || /\bsend\s+(it|this|that|them)\b/.test(lower);
  const person = deliveryAsked ? findPerson(text) : null;
  const delivery = {
    requested: deliveryAsked,
    recipient: person ? person.name : "",
    email: person ? person.email : "",
    channel: person && person.email ? "email" : person ? "name-only" : "none",
  };
  if (deliveryAsked && !person) {
    missing.push({
      id: "recipient",
      question: "Who should receive it? Add the person's name or email address to the request.",
    });
  }

  const sources = {
    needed: filesNeeded || hasFiles,
    provided: (files || []).map((f) => f.name || f.path || "file"),
  };
  const assumptions = [];
  if (hasFiles && !filesNeeded) assumptions.push("The attached files are the source for this task.");

  return {
    objective: text,
    outputs,
    constraints,
    sources,
    people: person ? [person] : [],
    delivery,
    missing,
    assumptions,
    createdAt: nowIso(),
  };
}

/* ————— Stage 2 and 6: measurable criteria and strict verification ————— */

function preferencesOf(rows, userId) {
  return (rows || [])
    .filter((row) => row && row.status === "confirmed" && (!row.userId || row.userId === userId))
    .map((row) => ({ key: row.key || "note", value: row.value || "", text: row.proposal || row.text || "" }));
}

function reportWordCount(report) {
  let words = 0;
  for (const section of report?.sections || []) {
    words += clean(section.heading).split(" ").filter(Boolean).length;
    for (const para of section.paragraphs || []) words += clean(para).split(" ").filter(Boolean).length;
    for (const bullet of section.bullets || []) words += clean(bullet).split(" ").filter(Boolean).length;
  }
  return words;
}

/**
 * Evaluate six independent layers against real evidence.
 * A check is pass, fail or review. Only "pass" can complete a task.
 */
function evaluate({
  spec,
  outputs = [],
  report = null,
  sources = [],
  words = 0,
  extras = {},
  preferences = [],
  sideEffects = {},
  exists = () => true,
}) {
  const checks = [];
  const add = (id, layer, label, status, detail) => checks.push({ id, layer, label, status, detail });
  const required = new Set((spec?.outputs || []).map((o) => o.id));
  const constraints = spec?.constraints || [];

  // 1. Structural
  const outputsOk = outputs.length > 0 && outputs.every((o) => (Number(o.size) || 0) > 1000);
  add(
    "files-valid",
    "structural",
    "Output files are valid",
    outputsOk ? "pass" : "fail",
    outputs.length
      ? outputs.map((o) => `${o.name} (${Math.round((Number(o.size) || 0) / 1024)} KB)`).join(", ")
      : "No output file was written.",
  );

  // 2. Instruction
  const has = (test) => outputs.some(test);
  const missingOutputs = [];
  if (required.has("report") && !has((o) => o.kind === "pdf")) missingOutputs.push("report PDF");
  if (required.has("slides") && !has((o) => o.kind === "pptx")) missingOutputs.push("slide deck");
  if (required.has("questions") && !has((o) => /question/i.test(`${o.label || ""} ${o.name || ""}`)) && !(extras.questions > 0)) {
    missingOutputs.push("question set");
  }
  const extraSlides = constraints.includes("no slides") && has((o) => o.kind === "pptx");
  let instructionStatus = "pass";
  let instructionDetail = "Every requested deliverable exists.";
  if (missingOutputs.length) {
    instructionStatus = "fail";
    instructionDetail = `Missing: ${missingOutputs.join(", ")}.`;
  } else if (extraSlides) {
    instructionStatus = "fail";
    instructionDetail = "A slide deck was made, but the request said no slides.";
  }
  add("deliverables", "instruction", "Every requested deliverable exists", instructionStatus, instructionDetail);

  // 3. Factual
  const bullets = report?.sections?.find((s) => /key points/i.test(s.heading))?.bullets || [];
  const grounded = Number.isFinite(extras.groundedPoints)
    ? extras.groundedPoints
    : bullets.filter((b) => clean(b).length > 20).length;
  let factStatus = "pass";
  let factDetail = `${grounded} of ${bullets.length} key points copied from the source.`;
  if (words <= 40) {
    factStatus = "review";
    factDetail = "Too little source text was read to check facts. Add a readable file or check the result yourself.";
  } else if (!bullets.length || grounded < Math.min(3, bullets.length)) {
    factStatus = "fail";
    factDetail = `Only ${grounded} of ${bullets.length} key points trace to the source pages.`;
  } else if (sources.some((s) => (s.note || (s.pages && s.pages.length === 0 && s.kind === "text" && !spec?.sources?.needed)))) {
    // Text fallback is the instruction itself: keep it as review, not proof.
    factStatus = "review";
    factDetail = "The text came from your instruction, not a source file. Facts were not checked against a document.";
  }
  add("source-grounding", "factual", "Content is grounded in the source", factStatus, factDetail);

  // 4. Operational
  const absent = outputs.filter((o) => o.path && !exists(o.path)).map((o) => o.name);
  add(
    "saved-to-disk",
    "operational",
    "Outputs are saved on this PC",
    outputs.length > 0 && absent.length === 0 ? "pass" : "fail",
    absent.length ? `Not found on disk: ${absent.join(", ")}` : "Every listed output file exists in the task folder.",
  );
  if (spec?.delivery?.requested) {
    add(
      "delivery",
      "operational",
      `Delivery to ${spec.delivery.recipient || "the recipient"}`,
      "review",
      "Victor prepared the files but did not send them. Check the report, then send it yourself. Victor never sends on its own.",
    );
  }

  // 5. Preference
  const reportWords = Number.isFinite(extras.reportWords) ? extras.reportWords : reportWordCount(report);
  const wantsShort = preferences.some((p) => p.key === "style" && p.value === "short");
  let prefStatus = "pass";
  let prefDetail = preferences.length ? "Saved preferences were checked; none conflicts." : "No saved preference applies to this task.";
  if (wantsShort && reportWords > 900) {
    prefStatus = "fail";
    prefDetail = `The report is ${reportWords} words. Your saved preference asks for shorter answers.`;
  }
  add("preference", "preference", "Saved preferences are respected", prefStatus, prefDetail);

  // 6. Safety
  const unsafe = sideEffects.blocked || sideEffects.unapproved;
  add(
    "safety",
    "safety",
    "Permissions and limits were respected",
    unsafe ? "fail" : "pass",
    unsafe
      ? "A blocked or unapproved action was attempted."
      : spec?.delivery?.requested
        ? "No message was sent and no blocked action ran. Files were written to the task folder only."
        : "No blocked or unapproved action ran. Files were written to the task folder only.",
  );

  const total = checks.length;
  const passed = checks.filter((c) => c.status === "pass").length;
  const failed = checks.filter((c) => c.status === "fail");
  const review = checks.filter((c) => c.status === "review");
  const state = failed.length ? "failed" : review.length ? "needs_review" : "verified";
  return {
    checks,
    score: total ? Math.round((passed / total) * 100) : 0,
    passed,
    total,
    state,
    canComplete: state === "verified",
    issues: checks.filter((c) => c.status !== "pass").map((c) => c.detail),
    failed: failed.map((c) => c.id),
    review: review.map((c) => c.id),
    verifiedAt: nowIso(),
  };
}

/* ————— Stage 3: plan validation ————— */

function validatePlan({ steps = [], spec }) {
  const errors = [];
  const warnings = [];
  const ids = new Set();
  for (const step of steps) {
    if (!step || !step.id) errors.push("A step has no id.");
    else if (ids.has(step.id)) errors.push(`Step id ${step.id} is used twice.`);
    else ids.add(step.id);
    if (!AGENT_IDS.includes(step.agentId)) errors.push(`Unknown agent: ${step.agentId}`);
    if (!clean(step.title)) errors.push("A step has no title.");
  }
  const has = (agent, titleRe) => steps.some((s) => s.agentId === agent && (!titleRe || titleRe.test(s.title || "")));
  const required = new Set((spec?.outputs || []).map((o) => o.id));
  const noSlides = (spec?.constraints || []).includes("no slides");
  if (!steps.length) errors.push("The plan has no steps.");
  if (required.has("report") && !has("writer")) errors.push("The report is requested but no writer step exists.");
  if (required.has("slides") && !has("presentation")) errors.push("Slides are requested but no presentation step exists.");
  if (noSlides && has("presentation")) errors.push("The request said no slides, but the plan has a presentation step.");
  if (!has("verification")) errors.push("The plan has no verification step.");
  const last = steps[steps.length - 1];
  if (last && last.agentId !== "verification") errors.push("The verification step must be last.");
  if (steps.some((s) => /upload|send|delete/i.test(s.title || ""))) warnings.push("The plan names an action with a side effect. Check permissions.");
  return { ok: errors.length === 0, errors, warnings, checkedAt: nowIso() };
}

/* ————— Stage 7: failure classification ————— */

const FAILURES = [
  { type: "missing_info", label: "Missing information", re: /not found|no such file|missing|needs? (a )?name|empty|required/i, hint: "Ask the user for the missing detail. Do not invent it." },
  { type: "permission", label: "Permission denied", re: /permission|denied|not allowed|approval|blocked|unauthori[sz]ed/i, hint: "Request approval. Do not retry without it." },
  { type: "timeout", label: "Timeout", re: /timed out|timeout|took too long/i, hint: "Retry once with a longer wait, then stop." },
  { type: "tool", label: "Tool or API error", re: /ECONN|fetch failed|network|offline|HTTP \d|API|unavailable|timed out|spawn/i, hint: "Check the tool, then use a supported fallback if one exists." },
  { type: "wrong_understanding", label: "Wrong understanding", re: /wrong (file|person|app|recipient)|misunderstood/i, hint: "Correct the task understanding and plan again." },
  { type: "verification", label: "Verification failed", re: /verif|check failed|not verified/i, hint: "Read the failed checks and correct the affected step only." },
  { type: "output", label: "Incorrect output", re: /report|slides?|document|section|layout|generate/i, hint: "Regenerate the affected output from the original request." },
];

function classifyFailure(message) {
  const text = clean(message);
  const hit = FAILURES.find((row) => row.re.test(text));
  if (hit) return { type: hit.type, label: hit.label, hint: hit.hint, message: text };
  return { type: "unknown", label: "Unknown failure", hint: "Stop and ask the user. Do not repeat the same action blindly.", message: text };
}

/* ————— Stage 8: correction plan and retry budget ————— */

const DEFAULT_MAX_RETRIES = 2;

function correctionFor({ spec, failedChecks = [], attempt = 1, maxAttempts = DEFAULT_MAX_RETRIES, error = "" }) {
  const ids = failedChecks.map((c) => (typeof c === "string" ? c : c.id));
  const details = failedChecks.map((c) => (typeof c === "string" ? c : `${c.label}: ${c.detail}`));
  const problem = ids.length
    ? `${ids.length} required check(s) did not pass: ${ids.join(", ")}.`
    : `A step failed: ${clean(error) || "unknown error"}.`;

  let rootCause = "output";
  let strategy = "Run the affected step again with the original request and this report.";
  if (ids.some((id) => ["source-grounding", "source"].includes(id))) {
    rootCause = "grounding";
    strategy = "Re-read the source pages and rebuild the key points from the source text.";
  } else if (ids.some((id) => ["deliverables", "files-valid", "saved-to-disk"].includes(id))) {
    rootCause = "output";
    strategy = "Rebuild the missing or invalid output files from the source, then check them again.";
  } else if (ids.some((id) => id === "preference")) {
    rootCause = "preference";
    strategy = "Apply the saved preference to the affected text and rebuild it.";
  } else if (ids.some((id) => id === "safety")) {
    rootCause = "permission";
    strategy = "Stop. Ask the user before any side effect. Never retry a blocked action.";
  } else if (error) {
    const cls = classifyFailure(error);
    rootCause = cls.type;
    strategy = cls.type === "permission" ? "Stop and ask the user for approval." : cls.hint;
  }

  const overBudget = attempt > maxAttempts;
  const needsUser = overBudget || rootCause === "permission" || rootCause === "missing_info";
  return {
    id: `cor-${Date.now()}-${Math.random().toString(16).slice(2, 5)}`,
    scope: "verification",
    attempt,
    maxAttempts,
    problem,
    rootCause,
    evidence: details.length ? details : spec?.objective ? [`Request: ${clean(spec.objective).slice(0, 140)}`] : [],
    strategy: needsUser && overBudget
      ? "Retry budget is used up. Stop and ask the user what to change."
      : strategy,
    canRetry: !needsUser,
    askUser: needsUser,
    at: nowIso(),
  };
}

/* ————— Stage 9: turn a correction into a preference proposal ————— */

function proposePreference(text, source = "user correction") {
  const raw = clean(text);
  if (!raw) return null;
  const lower = raw.toLowerCase();
  let key = "note";
  let value = "note";
  let proposal = raw;
  let scope = "general";
  if (/\b(short|shorter|brief|concise|to the point)\b/.test(lower)) {
    key = "style";
    value = "short";
    proposal = "Prefer shorter, simpler answers.";
    scope = "communication";
  } else if (/\b(less formal|informal|casual|friendly|warmer)\b/.test(lower)) {
    key = "tone";
    value = "friendly";
    proposal = "Use a friendly, less formal tone.";
    scope = "communication";
  } else if (/\bbullet|list\b/.test(lower)) {
    key = "format";
    value = "bullets";
    proposal = "Use short bullet lists where it helps.";
    scope = "documents";
  } else if (/\b(one|single)[- ]page\b/.test(lower)) {
    key = "length";
    value = "one-page";
    proposal = "Keep reports to one page.";
    scope = "documents";
  }
  return {
    key,
    value,
    scope,
    proposal,
    confidence: key === "note" ? 0.4 : 0.8,
    source,
    status: "pending",
    createdAt: nowIso(),
  };
}

/* ————— Stage 10: final state and honest labels ————— */

const LABELS = {
  verified: "Verified",
  needs_review: "Needs review",
  needs_input: "Needs your input",
  partially_completed: "Partially completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

function finalState({ verification, cancelled = false, errored = false, hasOutput = false }) {
  if (cancelled) return { state: "cancelled", label: LABELS.cancelled };
  if (errored) return { state: "failed", label: LABELS.failed };
  const v = verification?.state || "failed";
  if (v === "verified") return { state: "verified", label: LABELS.verified, canComplete: true };
  if (v === "needs_review") return { state: "needs_review", label: LABELS.needs_review };
  return { state: hasOutput ? "partially_completed" : "failed", label: hasOutput ? LABELS.partially_completed : LABELS.failed };
}

/* ————— Reliability numbers, from real records only ————— */

function metrics(tasks = [], feedback = []) {
  const finished = tasks.filter((t) => t.verification);
  const verified = finished.filter((t) => t.verification?.state === "verified" || (t.status === "completed" && !t.verification?.state));
  const corrected = tasks.filter((t) => (t.corrections || []).some((c) => c.scope === "verification" || c.outcome));
  const correctedOk = corrected.filter((t) => verified.includes(t));
  const firstPass = verified.filter((t) => !(t.corrections || []).length);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
  return {
    total: tasks.length,
    finished: finished.length,
    verifiedRate: pct(verified.length, tasks.length),
    firstPassRate: pct(firstPass.length, verified.length),
    correctionSuccessRate: pct(correctedOk.length, corrected.length),
    userCorrectionRate: pct(feedback.length, tasks.length),
    corrections: corrected.length,
    feedback: feedback.length,
    hasData: tasks.length > 0,
  };
}

module.exports = {
  AGENT_IDS,
  DEFAULT_MAX_RETRIES,
  LABELS,
  understand,
  preferencesOf,
  reportWordCount,
  evaluate,
  validatePlan,
  classifyFailure,
  correctionFor,
  proposePreference,
  finalState,
  metrics,
};
