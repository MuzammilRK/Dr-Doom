const test = require("node:test");
const assert = require("node:assert/strict");
const q = require("../electron/quality.cjs");

const report = {
  sections: [
    { heading: "Overview", paragraphs: ["This report answers the request."] },
    {
      heading: "Key points",
      paragraphs: ["Main ideas."],
      bullets: [
        "The first point comes from page one of the source document.",
        "The second point comes from page two of the source document.",
        "The third point comes from page three of the source document.",
      ],
    },
  ],
};
const sources = [{ name: "audit.pdf", kind: "pdf", text: "word ".repeat(80), pages: [{ page: 1, text: "text" }] }];
const outputs = [
  { label: "Report", name: "Report_report.pdf", path: "C:/out/report.pdf", kind: "pdf", size: 4000 },
  { label: "Report (Word)", name: "Report_report.docx", path: "C:/out/report.docx", kind: "docx", size: 5000 },
  { label: "Report (Markdown)", name: "Report_report.md", path: "C:/out/report.md", kind: "md", size: 2000 },
  { label: "Slide deck", name: "Report_slides.pptx", path: "C:/out/slides.pptx", kind: "pptx", size: 9000 },
];

test("understanding splits a report request into clear outputs", () => {
  const spec = q.understand("Read the uploaded PDF, write a report and make a slide deck", [{ name: "a.pdf" }]);
  assert.deepEqual(spec.outputs.map((o) => o.id), ["report", "slides"]);
  assert.deepEqual(spec.missing, []);
  assert.equal(spec.sources.provided[0], "a.pdf");
});

test("no-slides wording becomes a constraint and removes the deck", () => {
  const spec = q.understand("Summarise the uploaded file with no slides", [{ name: "a.pdf" }]);
  assert.equal(spec.outputs.some((o) => o.id === "slides"), false);
  assert.ok(spec.constraints.includes("no slides"));
});

test("missing source files and missing recipient become questions", () => {
  const noFile = q.understand("Read the uploaded PDF and write a report", []);
  assert.equal(noFile.missing[0].id, "files");
  const sendNoName = q.understand("Prepare the report and send it");
  assert.equal(sendNoName.delivery.requested, true);
  assert.equal(sendNoName.missing[0].id, "recipient");
  const sendName = q.understand("Prepare the report and send it to Rahul");
  assert.equal(sendName.delivery.recipient, "Rahul");
  assert.deepEqual(sendName.missing, []);
});

test("the engine plan passes validation only when it covers the request", () => {
  const spec = q.understand("write a report and slides", []);
  const good = [
    { id: "s1", agentId: "writer", title: "Write the report" },
    { id: "s2", agentId: "presentation", title: "Build slides" },
    { id: "s3", agentId: "verification", title: "Verify" },
  ];
  assert.equal(q.validatePlan({ steps: good, spec }).ok, true);
  const noVerify = good.slice(0, 2);
  assert.match(q.validatePlan({ steps: noVerify, spec }).errors.join(" "), /verification/i);
  const robot = [{ id: "s1", agentId: "robot", title: "Do it" }, { id: "s2", agentId: "verification", title: "Verify" }];
  assert.match(q.validatePlan({ steps: robot, spec }).errors.join(" "), /Unknown agent/);
  const quiet = q.understand("write a report with no slides", []);
  assert.match(q.validatePlan({ steps: good, spec: quiet }).errors.join(" "), /no slides/i);
});

test("strict verification passes only when every check passes", () => {
  const spec = q.understand("write a report and slides", []);
  const res = q.evaluate({
    spec,
    outputs,
    report,
    sources,
    words: 400,
    extras: { groundedPoints: 3, reportWords: 120 },
    exists: () => true,
  });
  assert.equal(res.state, "verified");
  assert.equal(res.canComplete, true);
  assert.ok(res.checks.every((c) => c.status === "pass"));
  assert.ok(res.checks.some((c) => c.layer === "safety"));
  assert.ok(res.checks.some((c) => c.layer === "factual"));
});

test("a review item never completes, and never becomes a pass", () => {
  const spec = q.understand("write a report and send it to Rahul", []);
  const res = q.evaluate({ spec, outputs, report, sources, words: 400, extras: { groundedPoints: 3 }, exists: () => true });
  const delivery = res.checks.find((c) => c.id === "delivery");
  assert.equal(delivery.status, "review");
  assert.equal(res.state, "needs_review");
  assert.equal(res.canComplete, false);
  assert.ok(res.checks.some((c) => c.status === "review"));
});

test("a failed check fails the task even if the score is high", () => {
  const spec = q.understand("write a report and slides", []);
  const broken = outputs.map((o) => (o.kind === "pptx" ? { ...o, size: 10 } : o));
  const res = q.evaluate({ spec, outputs: broken, report, sources, words: 400, extras: { groundedPoints: 3 }, exists: () => true });
  assert.equal(res.state, "failed");
  assert.equal(res.canComplete, false);
  assert.ok(res.failed.includes("files-valid"));
});

test("little source text needs review, not a free pass", () => {
  const spec = q.understand("write a report", []);
  const res = q.evaluate({ spec, outputs, report, sources: [], words: 10, extras: { groundedPoints: 3 }, exists: () => true });
  assert.equal(res.checks.find((c) => c.id === "source-grounding").status, "review");
  assert.equal(res.state, "needs_review");
});

test("a saved shorter-answer preference is enforced", () => {
  const spec = q.understand("write a report", []);
  const prefs = q.preferencesOf([{ userId: "u1", status: "confirmed", key: "style", value: "short" }], "u1");
  const long = q.evaluate({
    spec, outputs, report, sources, words: 400,
    extras: { groundedPoints: 3, reportWords: 1400 }, preferences: prefs, exists: () => true,
  });
  assert.equal(long.checks.find((c) => c.id === "preference").status, "fail");
  const pending = q.preferencesOf([{ userId: "u1", status: "pending", key: "style", value: "short" }], "u1");
  assert.equal(pending.length, 0);
});

test("failures are classified before any retry", () => {
  assert.equal(q.classifyFailure("Permission denied by Windows").type, "permission");
  assert.equal(q.classifyFailure("fetch failed: network down").type, "tool");
  assert.equal(q.classifyFailure("It timed out").type, "timeout");
  assert.equal(q.classifyFailure("something odd").type, "unknown");
});

test("correction has a budget, and safety failures stop for the user", () => {
  const spec = q.understand("write a report", []);
  const first = q.correctionFor({ spec, failedChecks: [{ id: "source-grounding", label: "Facts", detail: "Missing points" }], attempt: 1 });
  assert.equal(first.canRetry, true);
  assert.equal(first.rootCause, "grounding");
  assert.match(first.strategy, /source/i);
  const last = q.correctionFor({ spec, failedChecks: [{ id: "source-grounding" }], attempt: 3, maxAttempts: 2 });
  assert.equal(last.canRetry, false);
  assert.equal(last.askUser, true);
  const unsafe = q.correctionFor({ spec, failedChecks: [{ id: "safety" }], attempt: 1 });
  assert.equal(unsafe.canRetry, false);
  assert.equal(unsafe.rootCause, "permission");
});

test("a correction becomes a suggestion, not an instant preference", () => {
  const p = q.proposePreference("This message is too long. I prefer shorter answers.");
  assert.equal(p.key, "style");
  assert.equal(p.value, "short");
  assert.equal(p.status, "pending");
  assert.equal(p.scope, "communication");
  assert.equal(q.proposePreference("   "), null);
});

test("final state names are honest", () => {
  assert.equal(q.finalState({ verification: { state: "verified" } }).state, "verified");
  assert.equal(q.finalState({ verification: { state: "needs_review" } }).state, "needs_review");
  assert.equal(q.finalState({ verification: { state: "failed" }, hasOutput: true }).state, "partially_completed");
  assert.equal(q.finalState({ verification: { state: "failed" }, hasOutput: false }).state, "failed");
  assert.equal(q.finalState({ verification: { state: "verified" }, cancelled: true }).state, "cancelled");
});

test("metrics are counts from real records", () => {
  const tasks = [
    { status: "completed", verification: { state: "verified" }, corrections: [] },
    { status: "completed", verification: { state: "verified" }, corrections: [{ scope: "verification", outcome: "fixed" }] },
    { status: "needs_review", verification: { state: "needs_review" }, corrections: [] },
  ];
  const m = q.metrics(tasks, [{ status: "confirmed" }]);
  assert.equal(m.verifiedRate, 67);
  assert.equal(m.firstPassRate, 50);
  assert.equal(m.correctionSuccessRate, 100);
  assert.equal(m.total, 3);
});
