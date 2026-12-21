import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

test("design tokens keep the white, orange, violet and green hierarchy and target timings", () => {
  const theme = read("src", "styles", "theme.css");
  const css = theme.toLowerCase();
  assert.match(css, /--bg: #f7f8fa/);
  assert.match(css, /--card: #ffffff/);
  assert.match(css, /--ink: #242936/);
  assert.match(css, /--orange: #ef862f/);
  assert.match(css, /--orange-deep: #db7222/);
  assert.match(css, /--violet: #7957b5/);
  assert.match(css, /--green: #36986b/);
  assert.match(css, /--line: #e6e8ed/);

  // Target timings from the brief.
  const timing = (name) => Number(theme.match(new RegExp(`--dur-${name}:\\s*(\\d+)ms`))?.[1]);
  assert.ok(timing("press") >= 90 && timing("press") <= 140, "press timing");
  assert.ok(timing("hover") >= 140 && timing("hover") <= 180, "hover timing");
  assert.ok(timing("popup-open") >= 200 && timing("popup-open") <= 260, "popup open timing");
  assert.ok(timing("popup-close") >= 160 && timing("popup-close") <= 220, "popup close timing");
  assert.ok(timing("page") >= 180 && timing("page") <= 240, "page timing");
  assert.ok(timing("card") >= 250 && timing("card") <= 350, "card timing");
  assert.ok(timing("task") >= 350 && timing("task") <= 500, "task timing");
  assert.ok(timing("toast") >= 180 && timing("toast") <= 220, "toast timing");
  assert.ok(timing("sidebar") >= 200 && timing("sidebar") <= 260, "sidebar timing");
});

test("polish stylesheet covers button states, popups, cards, tasks, orb and reduced motion", () => {
  const css = read("src", "styles", "polish.css");
  assert.match(css, /\.btn:hover:not\(:disabled\)/);
  assert.match(css, /\.btn:active:not\(:disabled\)/);
  assert.match(css, /\.btn\.is-loading/);
  assert.match(css, /\.btn\.ai\b/);
  assert.match(css, /\.card\.accent-violet/);
  assert.match(css, /\.card\.accent-green/);
  assert.match(css, /\.nav-active-bg/);
  assert.match(css, /\.orb-reactive\.listening/);
  assert.match(css, /\.orb-reactive\.thinking/);
  assert.match(css, /\.orb-reactive\.speaking/);
  assert.match(css, /\.orb-reactive\.paused/);
  assert.match(css, /\.step\.done \.step-mark/);
  assert.match(css, /\.task-done-card/);
  assert.match(css, /\.task-failed-card/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /:root\[data-motion="reduced"\]/);
  assert.match(read("src", "main.tsx"), /import "\.\/styles\/polish\.css";/);
});

test("UI primitives expose loading buttons and an accessible animated modal", () => {
  const ui = read("src", "components", "UI.tsx");
  assert.match(ui, /loading\?: boolean/);
  assert.match(ui, /aria-busy=\{loading \|\| undefined\}/);
  assert.match(ui, /disabled=\{disabled \|\| loading\}/);
  assert.match(ui, /role="dialog"/);
  assert.match(ui, /aria-modal="true"/);
  assert.match(ui, /e\.key === "Escape"/);
  assert.match(ui, /e\.key !== "Tab"/);
  assert.match(ui, /restoreRef\.current\?\.focus/);
  assert.match(ui, /aria-live="polite"/);
  assert.match(ui, /TOAST_ICONS/);
  assert.match(ui, /dismissible=\{false\}/);
});

test("page transitions respect the motion setting and stay inside the target range", () => {
  const app = read("src", "App.tsx");
  assert.match(app, /MotionConfig reducedMotion=\{reduced \? "always" : "user"\}/);
  assert.match(app, /duration: reduced \? 0 : 0\.21/);
  assert.match(app, /useReducedMotion/);
});

test("orb reacts to real voice states and tasks animate only on real status", () => {
  const orb = read("src", "components", "Orb.tsx");
  assert.match(orb, /data-state=\{state\}/);
  assert.match(orb, /orb-reactive \$\{state\}/);
  assert.match(orb, /orb-wave/);

  const dock = read("src", "components", "RadhaDock.tsx");
  assert.match(dock, /orbSignal\.state = "activated"/);
  assert.match(dock, /orbSignal\.state = "paused"/);
  assert.match(dock, /loading=\{thinking\}/);

  const monitor = read("src", "pages", "Monitor.tsx");
  const doneIndex = monitor.indexOf('task.status === "completed"');
  const doneCard = monitor.indexOf("task-done-card");
  assert.ok(doneIndex > -1 && doneCard > doneIndex, "completion card is gated by completed status");
  const failedIndex = monitor.indexOf('task.status === "failed"');
  const failedCard = monitor.indexOf("task-failed-card");
  assert.ok(failedIndex > -1 && failedCard > failedIndex, "failure card is gated by failed status");
  assert.match(monitor, /task\.verification\.score/);
});

test("inputs, sidebar and key pages use the shared accent classes", () => {
  const settings = read("src", "pages", "Settings.tsx");
  assert.match(settings, /input \$\{elevenKey\.trim\(\) \? "valid" : ""\}/);
  assert.match(settings, /aria-invalid=/);
  assert.match(settings, /variant="ai"/);

  const sidebar = read("src", "components", "Sidebar.tsx");
  assert.match(sidebar, /layoutId="nav-active-bg"/);
  assert.match(sidebar, /layoutId="nav-active-bar"/);

  const pages = ["Home.tsx", "Monitor.tsx", "Settings.tsx", "NewTask.tsx", "Agents.tsx", "Intelligence.tsx", "Commands.tsx", "Automation.tsx"];
  const joined = pages.map((p) => read("src", "pages", p)).join("\n");
  assert.match(joined, /accent="orange"/);
  assert.match(joined, /accent="violet"/);
  assert.match(joined, /accent="green"/);
});
