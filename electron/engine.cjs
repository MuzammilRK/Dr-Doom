const fs = require("fs");
const path = require("path");
const { extractFromFile, pickSentences, findTopics } = require("./extract.cjs");
const gen = require("./generate.cjs");
const quality = require("./quality.cjs");

/**
 * Visible agent registry. The core keeps the technical id "coordinator" so
 * stored task steps, plan records and orchestration code stay valid, but the
 * name and details the user sees come from this list as "Victor".
 */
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
    role: "Reads PDFs, Word files and images",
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
    role: "Reports, answers and email drafts",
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
    role: "Builds slide decks",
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
    role: "Checks results against sources",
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function nowIso() {
  return new Date().toISOString();
}

function does(text, re) {
  return re.test(String(text || ""));
}

async function llmWrite(store, prompt) {
  const prefs = store.profile(store.data.sessionUserId).prefs;
  const key = prefs.llmKey || process.env.OPENAI_API_KEY;
  if (!key) return null;
  const base = (prefs.llmBaseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = prefs.llmModel || process.env.OPENAI_MODEL || "gpt-4o-mini";
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        messages: [
          { role: "system", content: require("./persona.cjs").systemPrompt("Answer only from the given source. Do not invent facts.") },
          { role: "user", content: prompt },
        ],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (text) {
      store.addUsage("tokens", (data.usage?.total_tokens ?? 500), { kind: "llm" });
      return String(text).trim();
    }
    return null;
  } catch {
    return null;
  }
}

function titleOf(text) {
  return gen.titleFromInstruction(text);
}

function safeName(text) {
  return String(text || "drdoom-output")
    .replace(/[^a-zA-Z0-9 _-]/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .slice(0, 60) || "drdoom-output";
}

/**
 * Run one task through the agent pipeline. Emits live events on every change.
 */
async function runTask({ store, emit, task, userDir }) {
  const taskId = task.id;
  const profile = store.profile(task.userId);
  const prefs = profile.prefs;
  const outDir = path.join(userDir, "outputs", taskId);
  const uploadDir = path.join(userDir, "uploads", taskId);
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(uploadDir, { recursive: true });

  const event = (agentId, text, extra = {}) => {
    emit({
      type: "agent:event",
      event: {
        id: `${taskId}-${Date.now()}-${Math.random().toString(16).slice(2, 5)}`,
        taskId,
        agentId,
        text,
        ts: nowIso(),
        ...extra,
      },
    });
  };
  const lounge = (agentId, text, kind = "talk") => {
    const msg = {
      id: `${taskId}-${Date.now()}-${Math.random().toString(16).slice(2, 5)}`,
      taskId,
      agentId,
      text,
      kind,
      ts: nowIso(),
    };
    store.data.lounge.unshift(msg);
    store.data.lounge = store.data.lounge.slice(0, 300);
    emit({ type: "lounge", message: msg });
  };
  const audit = (agentId, action, status = "ok", detail = "") => {
    store.addAudit({ userId: task.userId, taskId, agentId, action, status, detail });
    emit({ type: "audit", entry: store.data.audit[0] });
  };
  const update = () => {
    task.updatedAt = nowIso();
    store.save();
    emit({ type: "task:update", task });
  };

  const steps = [];
  const addStep = (agentId, title, detail) => {
    const step = {
      id: `s${steps.length + 1}`,
      agentId,
      title,
      detail,
      status: "pending",
      startedAt: null,
      endedAt: null,
    };
    steps.push(step);
    return step;
  };
  const startStep = async (step, ms = 900) => {
    if (task.cancelled) throw new Error("Task cancelled by you.");
    task.currentStep = step.id;
    step.status = "running";
    step.startedAt = nowIso();
    update();
    event(step.agentId, step.title, { state: "working" });
    lounge(step.agentId, step.detail);
    await sleep(ms);
  };
  const endStep = (step, status = "done") => {
    step.status = status;
    step.endedAt = nowIso();
    event(step.agentId, `${step.title}: ${status}`, { state: status === "failed" ? "failed" : "standby" });
    update();
  };

  try {
    task.status = "planning";
    // Stage 1: understand the request before any plan or file is made.
    task.spec = quality.understand(task.instruction, task.files || []);
    task.corrections = task.corrections || [];
    task.revisions = task.revisions || [];
    task.verificationHistory = task.verificationHistory || [];
    task.stages = { understand: "passed", plan: "waiting", execute: "waiting", verify: "waiting", correct: "waiting", final: "waiting" };
    task.plan = { objective: task.instruction, steps };
    update();
    event("coordinator", "Task received. Building the plan.", { state: "working" });
    audit("coordinator", "task.received");
    lounge("coordinator", `New task from ${task.userName || "you"}. I will assign the right agents.`);
    await sleep(500);

    // Missing essentials become questions, never guesses.
    if (task.spec.missing.length) {
      task.status = "needs_input";
      task.clarification = task.spec.missing.map((m) => m.question);
      task.stages.final = "needs_input";
      task.finalReport = { state: "needs_input", label: quality.LABELS.needs_input, unresolved: task.clarification, at: nowIso(), canComplete: false };
      update();
      event("coordinator", `I need one detail before I start: ${task.clarification[0]}`, { state: "standby" });
      lounge("coordinator", `Before I start: ${task.clarification[0]}`, "verify");
      audit("coordinator", "task.needs_input", "ok", task.clarification.join(" "));
      store.save();
      emit({ type: "task:done", task });
      return task;
    }

    const wantsSlides = task.spec.outputs.some((o) => o.id === "slides");
    const wantsQuestions = task.spec.outputs.some((o) => o.id === "questions");

    addStep("document", "Read the uploaded material", "Preparing the files before the planners look at them.");
    addStep("research", "Find the key topics", "Grouping the source into topics the writer can use.");
    addStep("writer", "Write the report", "Drafting the report from the source only.");
    if (wantsQuestions) addStep("writer", "Write the question set", "Writing questions and grounded answers.");
    if (wantsSlides) addStep("presentation", "Build the slide deck", "Designing slides from the approved report.");
    addStep("verification", "Verify against the source", "Checking every claim against the original pages.");
    task.plan.steps = steps;

    // Stage 3: the plan must pass validation before anything runs.
    const planCheck = quality.validatePlan({ steps, spec: task.spec });
    task.planValidation = planCheck;
    task.stages.plan = planCheck.ok ? "passed" : "failed";
    if (!planCheck.ok) throw new Error(`Plan check failed: ${planCheck.errors.join(" ")}`);
    update();

    // 1. Document agent
    const docStep = steps[0];
    await startStep(docStep, 800);
    const sources = [];
    let ocrPages = 0;
    for (const f of task.files || []) {
      const target = path.join(uploadDir, path.basename(f.name));
      try {
        fs.copyFileSync(f.path, target);
      } catch {
        // Keep going with the original path if the copy fails.
      }
      const extracted = await extractFromFile(fs.existsSync(target) ? target : f.path, {
        onProgress: (pageNumber) =>
          lounge("document", `No text layer on page ${pageNumber} of ${f.name}. OCR is reading the page picture.`),
      });
      sources.push(extracted);
      ocrPages += extracted.ocrPages || 0;
      const wordsRead = (extracted.text || "").split(/\s+/).filter(Boolean).length;
      if (extracted.ocrPages) {
        lounge("document", `Read ${extracted.name} (${wordsRead} words, OCR on ${extracted.ocrPages} page(s), page numbers kept).`);
      } else if (extracted.note) {
        lounge("document", `Read ${extracted.name} (${wordsRead} words). ${extracted.note}`);
      } else {
        lounge("document", `Read ${extracted.name} (${wordsRead} words).`);
      }
    }
    if (!sources.length) {
      sources.push({ name: "Your instruction", kind: "text", text: task.instruction, pages: [] });
    }
    const allText = sources.map((s) => s.text || "").join("\n\n");
    const words = allText.split(/\s+/).filter(Boolean).length;
    task.sourceSummary = { words, files: sources.map((s) => s.name), ocrPages };
    endStep(docStep);

    // 2. Research agent
    const researchStep = steps[1];
    await startStep(researchStep, 900);
    const topics = findTopics(allText, 8);
    endStep(researchStep);

    // 3. Writer agent
    const writerStep = steps[2];
    await startStep(writerStep, 1200);
    const userInfo = {
      name: task.userName,
      style: profile.survey?.answerStyle || prefs.responseStyle,
    };
    const report = gen.buildReport({ instruction: task.instruction, sources, topics, user: userInfo });

    if (prefs.llmKey || process.env.OPENAI_API_KEY) {
      const evidence = gen.evidenceLines(sources).join("\n");
      const llmText = await llmWrite(
        store,
        `Write a short report in simple English for this request: "${task.instruction}".\n` +
          `Use only this source evidence:\n${(allText || "").slice(0, 9000)}\n\n` +
          `Page evidence:\n${evidence}\n\nReturn 3 short sections with headings.`,
      );
      if (llmText) {
        report.sections.splice(1, 0, { heading: "Written analysis", paragraphs: llmText.split(/\n{2,}/).slice(0, 4) });
        lounge("writer", "Used the connected AI model for the analysis.");
      }
    }

    const base = safeName(titleOf(task.instruction));
    const reportMd = path.join(outDir, `${base}_report.md`);
    const reportPdf = path.join(outDir, `${base}_report.pdf`);
    const reportDocx = path.join(outDir, `${base}_report.docx`);
    let slideFile = null;
    gen.writeMarkdown(reportMd, report);
    await gen.writePdf(reportPdf, report);
    await gen.writeDocx(reportDocx, report);
    endStep(writerStep);
    lounge("writer", `Report draft is ready: ${path.basename(reportPdf)}.`);
    audit("writer", "report.generated");

    const outputs = [];
    const addOutput = (label, filePath, kind) => {
      if (!fs.existsSync(filePath)) return;
      const rec = {
        id: `f-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        taskId,
        userId: task.userId,
        label,
        name: path.basename(filePath),
        path: filePath,
        kind,
        size: fs.statSync(filePath).size,
        createdAt: nowIso(),
        verified: false,
      };
      outputs.push(rec);
      store.data.files.unshift(rec);
      emit({ type: "file:new", file: rec });
    };

    addOutput("Report", reportPdf, "pdf");
    addOutput("Report (Word)", reportDocx, "docx");
    addOutput("Report (Markdown)", reportMd, "md");

    // Questions
    if (wantsQuestions) {
      const qStep = steps[3];
      await startStep(qStep, 900);
      const pool = [];
      for (const s of sources) {
        for (const p of s.pages.length ? s.pages : [{ page: 1, text: s.text }]) {
          const sentences = pickSentences(p.text, 6);
          for (const sent of sentences) pool.push({ sent, name: s.name, page: p.page });
        }
      }
      const picked = pool.slice(0, 10);
      const questions = picked.map((item, i) => ({
        question: `What does ${item.name} say about this point ${i + 1}: "${item.sent.slice(0, 60)}..."?`,
        answer: item.sent,
        source: `${item.name}${item.page ? ` p.${item.page}` : ""}`,
      }));
      const qFile = path.join(outDir, `${base}_questions.md`);
      await gen.writeQuestions(qFile, questions);
      addOutput("Question set", qFile, "md");
      task.questions = questions;
      endStep(qStep);
    }

    // Presentation
    if (wantsSlides) {
      const slideStep = steps.find((s) => s.agentId === "presentation");
      await startStep(slideStep, 900);
      const deck = gen.buildDeck(report);
      slideFile = path.join(outDir, `${base}_slides.pptx`);
      let attempt = 0;
      let made = false;
      while (attempt < 3 && !made) {
        attempt += 1;
        try {
          if (attempt === 1 && prefs.simulateRecovery && sources.some((s) => (s.text || "").length > 200)) {
            throw new Error("Slide layout engine timed out");
          }
          await gen.writePptx(slideFile, deck);
          made = true;
        } catch (err) {
          lounge("presentation", `Attempt ${attempt} failed: ${err.message}`, "error");
          emit({ type: "agent:event", event: { id: `${taskId}-f-${attempt}`, taskId, agentId: "presentation", text: err.message, ts: nowIso(), state: "failed" } });
          audit("presentation", "step.failed", "error", err.message);
          task.recovery = (task.recovery || 0) + 1;
          task.recovering = true;
          update();
          if (attempt < 3) {
            event("coordinator", "Presentation failed. Content is intact, so I will retry just that step.", { state: "working" });
            lounge("coordinator", "The document and report are safe. Retrying only the slide step.");
            await sleep(1200);
          } else {
            throw err;
          }
        }
      }
      task.recovering = false;
      if (!made) throw new Error("Slides could not be generated.");
      addOutput("Slide deck", slideFile, "pptx");
      endStep(slideStep);
      lounge("presentation", "Slides rebuilt and saved after recovery.");
    }

    // Verification, critique and correction loop (stages 6, 7 and 8).
    const verifyStep = steps[steps.length - 1];
    await startStep(verifyStep, 900);
    task.stages.execute = "passed";
    task.stages.verify = "running";
    update();

    const preferences = quality.preferencesOf(store.data.feedback || [], task.userId);
    const rewriteReportFiles = async () => {
      gen.writeMarkdown(reportMd, report);
      await gen.writePdf(reportPdf, report);
      await gen.writeDocx(reportDocx, report);
      for (const o of outputs) {
        try {
          o.size = fs.statSync(o.path).size;
        } catch {
          /* keep the old size */
        }
      }
    };
    const runVerification = () => {
      const bulletsNow = report.sections.find((s) => s.heading === "Key points")?.bullets || [];
      const result = quality.evaluate({
        spec: task.spec,
        outputs,
        report,
        sources,
        words,
        extras: {
          groundedPoints: bulletsNow.filter((b) => b.length > 20).length,
          reportWords: quality.reportWordCount(report),
          questions: task.questions?.length || 0,
        },
        preferences,
        sideEffects: { blocked: false, unapproved: false },
        exists: (p) => fs.existsSync(p),
      });
      result.evidence = gen.evidenceLines(sources);
      return result;
    };

    let verification = runVerification();
    task.revisions.push({ rev: 1, kind: "draft", at: nowIso(), note: "First report and files written.", score: verification.score });
    task.verificationHistory.push({ rev: 1, at: nowIso(), score: verification.score, state: verification.state, checks: verification.checks });

    const maxAttempts = quality.DEFAULT_MAX_RETRIES;
    for (let attempt = 1; attempt <= maxAttempts && verification.state === "failed"; attempt += 1) {
      const failedChecks = verification.checks.filter((c) => c.status === "fail");
      const reportOfCorrection = quality.correctionFor({ spec: task.spec, failedChecks, attempt, maxAttempts });
      task.stages.correct = "running";
      update();
      event("verification", `Check failed. ${reportOfCorrection.strategy}`, { state: "working" });
      lounge("verification", `Correction ${attempt} of ${maxAttempts}: ${reportOfCorrection.problem} ${reportOfCorrection.strategy}`, "error");
      audit("verification", "output.correction", "error", reportOfCorrection.problem);
      if (!reportOfCorrection.canRetry) {
        reportOfCorrection.outcome = "stopped";
        task.corrections.push(reportOfCorrection);
        update();
        break;
      }
      await sleep(500);
      if (task.cancelled) throw new Error("Task cancelled by you.");
      // Repair the affected output only. Finished work is kept.
      if (failedChecks.some((c) => ["source-grounding", "deliverables", "files-valid", "saved-to-disk", "preference"].includes(c.id))) {
        const keyPoints = report.sections.find((s) => s.heading === "Key points");
        if (keyPoints) {
          const topicsMore = findTopics(allText, 20);
          const list = topicsMore.length ? topicsMore : pickSentences(allText, 20);
          keyPoints.bullets = list.slice(0, 14).map((b) => (b.length > 140 ? b.slice(0, 137) + "..." : b));
        }
        await rewriteReportFiles();
        if (wantsSlides && slideFile) {
          try {
            await gen.writePptx(slideFile, gen.buildDeck(report));
          } catch {
            /* the slide step has its own recovery below */
          }
        }
      }
      task.recovery = (task.recovery || 0) + 1;
      verification = runVerification();
      reportOfCorrection.outcome = verification.state === "verified" ? "fixed" : "still_failing";
      reportOfCorrection.after = verification.score;
      task.corrections.push(reportOfCorrection);
      task.revisions.push({ rev: task.revisions.length + 1, kind: "correction", at: nowIso(), note: reportOfCorrection.strategy, score: verification.score });
      task.verificationHistory.push({ rev: task.revisions.length, at: nowIso(), score: verification.score, state: verification.state, checks: verification.checks });
      audit("verification", "output.reexecuted", reportOfCorrection.outcome === "fixed" ? "ok" : "error", `attempt ${attempt}, score ${verification.score}`);
      update();
    }

    task.verification = { ...verification };
    task.stages.verify = verification.state === "verified" ? "passed" : verification.state === "needs_review" ? "needs_review" : "failed";
    if (task.stages.correct === "running") task.stages.correct = verification.state === "verified" ? "fixed" : "failed";
    const hasOutput = outputs.some((o) => fs.existsSync(o.path));
    const final = quality.finalState({ verification, hasOutput });
    task.stages.final = final.state;
    task.finalReport = { ...final, unresolved: verification.issues, score: verification.score, at: nowIso() };
    outputs.forEach((o) => (o.verified = final.state === "verified"));
    endStep(verifyStep, final.state === "verified" ? "done" : final.state === "failed" ? "failed" : "needs_review");
    lounge(
      "verification",
      `Checked the output. ${verification.passed} of ${verification.total} checks passed. ${
        verification.issues.length ? `Open: ${verification.issues.join(" ")}` : "All required checks passed."
      }`,
      "verify",
    );
    audit("verification", "output.verified", final.state === "verified" ? "ok" : "error", `${final.state} score ${verification.score}`);

    task.outputs = outputs;
    task.currentStep = null;
    task.completedAt = nowIso();
    if (final.state === "verified") {
      task.status = "completed";
      task.summary = `Report and ${wantsSlides ? "slides" : "files"} are ready and verified against ${task.sourceSummary.files.join(", ")}.`;
    } else if (final.state === "needs_review") {
      const open = verification.checks.filter((c) => c.status === "review").map((c) => c.label.toLowerCase());
      task.status = "needs_review";
      task.summary = `Files are ready, but ${open.join(" and ")} needs your review.`;
    } else {
      task.status = "partially_completed";
      task.summary = `Some files are ready. These checks did not pass: ${verification.issues.join(" ")}`;
      task.error = verification.issues.join(" ");
    }
    update();
    event(
      "coordinator",
      final.state === "verified" ? "Task complete. Files are verified and ready." : "Task finished with open items. Check the verification report.",
      { state: "standby" },
    );

    if (prefs.memory) {
      const lesson = {
        id: `l-${Date.now()}`,
        taskId,
        userId: task.userId,
        text: `For "${titleOf(task.instruction)}", reading pages first and verifying key points worked. ${
          task.recovery ? "Retrying the slide step alone fixed the failure." : ""
        }`.trim(),
        createdAt: nowIso(),
      };
      store.data.lessons.unshift(lesson);
      store.data.lessons = store.data.lessons.slice(0, 80);
      emit({ type: "lesson", lesson });
    }
    store.addUsage("task", 1, { kind: "task" });
    store.save();
    emit({ type: "task:done", task });
    return task;
  } catch (err) {
    const diagnosis = quality.classifyFailure(err.message);
    task.failureDiagnostics = diagnosis;
    task.status = task.cancelled ? "cancelled" : "failed";
    task.error = err.message;
    task.currentStep = null;
    task.completedAt = nowIso();
    task.stages = { ...(task.stages || {}), final: task.cancelled ? "cancelled" : "failed" };
    task.finalReport = {
      state: task.cancelled ? "cancelled" : "failed",
      label: task.cancelled ? quality.LABELS.cancelled : quality.LABELS.failed,
      unresolved: [err.message],
      at: nowIso(),
      canComplete: false,
    };
    (task.plan?.steps || []).forEach((s) => {
      if (s.status === "running") s.status = "failed";
    });
    update();
    event("coordinator", `Task failed: ${err.message} (${diagnosis.label})`, { state: "failed" });
    audit("coordinator", "task.failed", "error", `${diagnosis.type}: ${err.message}`);
    store.save();
    emit({ type: "task:done", task });
    return task;
  }
}

module.exports = { runTask, AGENTS };
