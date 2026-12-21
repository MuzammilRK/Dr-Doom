import { useState } from "react";
import { ArrowRight, GitBranch, Image as ImageIcon, Info, Workflow } from "lucide-react";
import { Card, Chip } from "./UI";
import type { AgentInfo } from "../lib/types";
import {
  WORKFLOW_EDGES,
  WORKFLOW_NODES,
  WORKFLOW_SIZE,
  workflowLinks,
  workflowNode,
} from "../lib/workflow";

/**
 * Victor workflow map. The flow comes from docs/architecture/victor-workflow.webp.
 * A click on a box shows what that step does and which registered agent runs it.
 */
export function WorkflowArchitecture({
  agents,
  onSelectAgent,
}: {
  agents: AgentInfo[];
  onSelectAgent: (id: string) => void;
}) {
  const [active, setActive] = useState<string | null>(null);
  const node = active ? workflowNode(active) || null : null;
  const links = node ? workflowLinks(node.id) : null;
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name || (id === "coordinator" ? "Victor" : id);

  const pick = (id: string) => setActive((cur) => (cur === id ? null : id));

  return (
    <div className="vault-arch">
      <Card accent="orange">
        <div className="card-title">
          <Workflow size={15} color="var(--orange)" /> Victor workflow
        </div>
        <div className="card-sub">
          The path of one request: understand it, plan it, check permissions, get approval, run the specialists, verify
          the result. Click a box to see its part. The lines that leave a box are highlighted.
        </div>

        <div className="vault-arch-scroll">
          <svg
            viewBox={`0 0 ${WORKFLOW_SIZE.w} ${WORKFLOW_SIZE.h}`}
            className="vault-arch-svg"
            role="img"
            aria-label="Victor workflow architecture diagram"
          >
            <defs>
              <marker id="arch-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" fill="var(--muted)" />
              </marker>
              <marker id="arch-arrow-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" fill="var(--orange)" />
              </marker>
            </defs>

            {WORKFLOW_EDGES.map((e, i) => {
              const hot = active !== null && (e.from === active || e.to === active);
              const dim = active !== null && !hot;
              return (
                <g key={`${e.from}-${e.to}-${i}`} className="vault-arch-edge-group">
                  <path
                    d={e.path}
                    fill="none"
                    stroke={hot ? "var(--orange)" : "var(--line-strong)"}
                    strokeWidth={hot ? 2.2 : 1.4}
                    opacity={dim ? 0.35 : 1}
                    markerEnd={hot ? "url(#arch-arrow-hot)" : "url(#arch-arrow)"}
                    className={hot ? "vault-arch-edge hot" : "vault-arch-edge"}
                  />
                  {e.label && e.labelAt && (
                    <g opacity={dim ? 0.4 : 1}>
                      <rect
                        x={e.labelAt[0] - e.label.length * 3.4 - 7}
                        y={e.labelAt[1] - 9}
                        width={e.label.length * 6.8 + 14}
                        height={18}
                        rx={9}
                        fill="var(--card)"
                        stroke={hot ? "var(--orange)" : "var(--line)"}
                      />
                      <text
                        x={e.labelAt[0]}
                        y={e.labelAt[1] + 3.5}
                        textAnchor="middle"
                        className="vault-arch-edge-label"
                        fill={hot ? "var(--orange-deep)" : "var(--muted)"}
                      >
                        {e.label}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {WORKFLOW_NODES.map((n) => {
              const [cx, cy, w, h] = n.box;
              const isSel = active === n.id;
              const dim = active !== null && !isSel && !links?.incoming.some((x) => x.id === n.id) && !links?.outgoing.some((x) => x.to === n.id);
              const kindClass = n.kind === "decision" ? "decision" : n.kind === "terminal" ? "terminal" : "step";
              // Split long labels over two lines for a steady box shape.
              const words = n.label.split(" ");
              const lines: string[] = [];
              let line = "";
              for (const word of words) {
                if (line && (line + " " + word).length > 17) {
                  lines.push(line);
                  line = word;
                } else {
                  line = line ? `${line} ${word}` : word;
                }
              }
              if (line) lines.push(line);
              return (
                <g
                  key={n.id}
                  className={`vault-arch-node ${kindClass} ${isSel ? "selected" : ""}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${n.label}: show step details`}
                  aria-pressed={isSel}
                  opacity={dim ? 0.45 : 1}
                  onClick={() => pick(n.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      pick(n.id);
                    }
                  }}
                >
                  <rect
                    x={cx - w / 2}
                    y={cy - h / 2}
                    width={w}
                    height={h}
                    rx={10}
                    fill={isSel ? "color-mix(in srgb, var(--orange) 16%, var(--card))" : "var(--card)"}
                    stroke={isSel ? "var(--orange)" : n.kind === "decision" ? "var(--violet)" : "var(--line-strong)"}
                    strokeWidth={isSel ? 2.2 : 1.4}
                    strokeDasharray={n.kind === "decision" ? "4 3" : undefined}
                  />
                  {lines.map((t, i) => (
                    <text
                      key={t}
                      x={cx}
                      y={cy + (i - (lines.length - 1) / 2) * 13 + 4}
                      textAnchor="middle"
                      className="vault-arch-label"
                    >
                      {t}
                    </text>
                  ))}
                </g>
              );
            })}
          </svg>
        </div>

        <div className="vault-arch-legend">
          <span><i className="arch-key step" /> Step</span>
          <span><i className="arch-key decision" /> Decision</span>
          <span><i className="arch-key terminal" /> Wait or end</span>
          <span className="hint">Victor runs the orange path. The verification agent runs “Verify results”.</span>
        </div>

        <details className="vault-details vault-arch-ref">
          <summary><ImageIcon size={13} /> Reference diagram (original image)</summary>
          <a href="/architecture/victor-workflow.webp" target="_blank" rel="noreferrer" className="vault-arch-ref-img">
            <img src="/architecture/victor-workflow.webp" alt="Victor workflow architecture reference diagram" loading="lazy" />
          </a>
          <div className="hint">The same flow as the diagram above. The app version uses the Dr Doom palette and links each box to its agent.</div>
        </details>
      </Card>

      <Card accent="violet">
        <div className="card-title">
          <Info size={15} color="var(--violet)" /> {node ? "Step details" : "How to read this map"}
        </div>
        {node && links ? (
          <div className="vault-arch-detail">
            <div className="row wrap" style={{ gap: 6 }}>
              <Chip tone={node.kind === "decision" ? "violet" : node.kind === "terminal" ? "sun" : "orange"}>
                {node.kind === "decision" ? "Decision" : node.kind === "terminal" ? "Wait or end" : "Step"}
              </Chip>
              {node.agents.map((id) =>
                id === "user" ? (
                  <Chip key={id} tone="teal">You</Chip>
                ) : (
                  <Chip key={id} tone="teal" selected onClick={() => onSelectAgent(id)}>
                    {nameOf(id)}
                  </Chip>
                ),
              )}
              {node.agents.length === 0 && <Chip tone="sun">Selected specialist agents</Chip>}
            </div>
            <h4>{node.label}</h4>
            <p className="card-sub">{node.description}</p>

            <div className="vault-arch-links">
              <div>
                <div className="eyebrow">Comes from</div>
                <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                  {links.incoming.length === 0 && <span className="hint">Start of the flow.</span>}
                  {links.incoming.map((n) => (
                    <Chip key={n.id} onClick={() => setActive(n.id)}>
                      {n.label}
                    </Chip>
                  ))}
                </div>
              </div>
              <div>
                <div className="eyebrow">Goes to</div>
                <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                  {links.outgoing.length === 0 && <span className="hint">End of the flow.</span>}
                  {links.outgoing.map((e) => (
                    <Chip key={e.to} onClick={() => setActive(e.to)}>
                      <ArrowRight size={11} /> {workflowNode(e.to)?.label}
                      {e.label ? ` (${e.label})` : ""}
                    </Chip>
                  ))}
                </div>
              </div>
            </div>

            <button className="btn ghost sm" onClick={() => setActive(null)} style={{ marginTop: 14 }}>
              Clear selection
            </button>
          </div>
        ) : (
          <div className="vault-arch-detail">
            <p className="card-sub">
              Victor (the coordinator) reads the request, builds the plan, checks permissions and asks for approval when
              it is needed. The selected specialists then run the task steps. The verification agent checks the result
              and repairs go back to the steps.
            </p>
            <ul className="vault-caps">
              <li>Click any box to see its job and the agent that runs it.</li>
              <li>Click an agent chip to open its full profile.</li>
              <li>The real handovers of your tasks are in the Collaboration Graph tab.</li>
            </ul>
            <div className="vault-verify-note">
              <GitBranch size={13} /> This map shows the flow. It does not show live progress. Live state is in the Visual Vault.
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
