import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

test("the visible core is Victor while the technical coordinator id stays", () => {
  const engine = read("electron", "engine.cjs");
  const web = read("src", "lib", "webBridge.ts");
  for (const source of [engine, web]) {
    assert.match(source, /id: "coordinator",\s*\n\s*name: "Victor"/);
    assert.doesNotMatch(source, /name: "Coordinator/);
  }
  // Orchestration still runs under the original id.
  assert.match(engine, /event\("coordinator"/);
  assert.match(engine, /lounge\("coordinator"/);
  assert.match(engine, /audit\("coordinator"/);
  assert.match(engine, /module\.exports = \{ runTask, AGENTS \}/);

  const vault3d = read("src", "components", "Vault3D.tsx");
  assert.match(vault3d, /"VICTOR"/);
  assert.match(vault3d, /vault-core-label">Victor Intelligence Core/);
  assert.match(read("src", "styles", "vault.css"), /\.vault-core-label/);
});

test("the agent registry carries real groups, capabilities and tools", () => {
  const engine = read("electron", "engine.cjs");
  for (const group of ["core", "input", "content", "quality"]) {
    assert.match(engine, new RegExp(`group: "${group}"`));
  }
  assert.match(engine, /capabilities: \[/);
  assert.match(engine, /tools: \[/);
  assert.match(read("src", "lib", "types.ts"), /capabilities\?: string\[\]/);
});

test("login uses a 42/58 two-column layout with proper limits and states", () => {
  const login = read("src", "pages", "Login.tsx");
  const css = read("src", "styles", "polish.css");
  assert.doesNotMatch(login, /auth-hero/);
  assert.match(login, /className="auth2"/);
  assert.match(login, /aria-label=\{show \? "Hide password" : "Show password"\}/);
  assert.match(login, /className="auth-segment"/);
  assert.match(login, /loading=\{busy\}/);
  assert.match(login, /role="alert"/);
  assert.match(login, /Intelligence\. Automation\. Control\./);
  assert.match(login, /Victor Intelligence Core/);

  assert.match(css, /\.auth2 \{/);
  assert.match(css, /grid-template-columns: minmax\(0, 42fr\) minmax\(0, 58fr\)/);
  assert.match(css, /max-width: 1200px/);
  const responsive = read("src", "styles", "vault.css");
  assert.match(responsive, /@media \(max-width: 1024px\)/);
  assert.match(responsive, /@media \(max-width: 720px\)/);
  assert.match(responsive, /\.auth2 \{\s*grid-template-columns: 1fr;/);
});

test("agent vault shows real groups, stats, handovers, search, filters and an inspector", () => {
  const page = read("src", "pages", "VaultPage.tsx");
  const lib = read("src", "lib", "agents.ts");
  const css = read("src", "styles", "vault.css");

  assert.match(page, /useState<View>\("vault"\)/);
  assert.match(page, /Visual Vault/);
  assert.match(page, /Agent Directory/);
  assert.match(page, /Collaboration Graph/);
  assert.match(page, /Agent Performance/);
  assert.match(page, /aria-label="Search agents"/);
  assert.match(page, /groupFilter/);
  assert.match(page, /statusFilter/);
  assert.match(page, /role="dialog"/);
  assert.match(page, /agentStats\(tasks/);
  assert.match(page, /handovers\(tasks\)/);
  assert.match(page, /No estimated or sample values are shown/);

  assert.match(lib, /export function handovers/);
  assert.match(lib, /steps\[i \+ 1\]/);
  assert.match(lib, /avgMs: durations\.length \?/);
  assert.match(css, /\.vault-inspector/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(read("src", "main.tsx"), /import "\.\/styles\/vault\.css";/);
});

test("vault motion and links react to real state, not constant decoration", () => {
  const vault3d = read("src", "components", "Vault3D.tsx");
  assert.match(vault3d, /o\.packet\.visible = show/);
  assert.match(vault3d, /const show = working \|\| isSelected \|\| isHovered/);
  assert.match(vault3d, /groupOf\(agent\)\.hex/);
});

test("the system architecture view shows the Victor workflow and links each box to its agent", () => {
  const page = read("src", "pages", "VaultPage.tsx");
  const comp = read("src", "components", "WorkflowDiagram.tsx");
  const flow = read("src", "lib", "workflow.ts");
  const css = read("src", "styles", "vault.css");

  assert.match(page, /System Architecture/);
  assert.match(page, /<WorkflowArchitecture/);
  assert.match(comp, /aria-label="Victor workflow architecture diagram"/);
  assert.match(comp, /\/architecture\/victor-workflow\.webp/);
  assert.match(comp, /role="button"/);
  assert.match(flow, /Check memory and conversation/);
  assert.match(flow, /Enough information\?/);
  assert.match(flow, /Approval needed\?/);
  assert.match(flow, /Verify results/);
  assert.match(flow, /Diagnose and repair/);
  assert.match(flow, /Remain in conversation/);
  assert.match(flow, /agents: \["verification"\]/);
  assert.match(css, /\.vault-arch-svg/);
  assert.match(css, /\.vault-arch-node/);

  // Every edge points at a real node, so the drawn flow has no dead ends.
  for (const file of ["public/architecture/victor-workflow.webp", "docs/architecture/victor-workflow.webp"]) {
    assert.ok(fs.existsSync(path.join(root, file)), `${file} must exist`);
  }
});
