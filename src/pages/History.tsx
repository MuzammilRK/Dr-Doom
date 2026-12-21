import { useMemo, useState } from "react";
import { Archive, Download, Search, ShieldCheck } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader, agentName } from "../components/UI";

const PAGE_SIZE = 40;

export function History() {
  const { data } = useApp();
  const [query, setQuery] = useState("");
  const [agent, setAgent] = useState("all");
  const [status, setStatus] = useState("all");
  const [limit, setLimit] = useState(PAGE_SIZE);

  const entries = useMemo(() => {
    return (data?.audit || []).filter((entry) => {
      const matchQuery =
        !query ||
        entry.action.toLowerCase().includes(query.toLowerCase()) ||
        (entry.detail || "").toLowerCase().includes(query.toLowerCase());
      const matchAgent = agent === "all" || entry.agentId === agent;
      const matchStatus = status === "all" || entry.status === status;
      return matchQuery && matchAgent && matchStatus;
    });
  }, [data?.audit, query, agent, status]);

  const exportLog = () => {
    const rows = [["time", "agent", "action", "status", "detail"]].concat(
      entries.map((e) => [e.ts, e.agentId || "", e.action, e.status, e.detail || ""]),
    );
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `radha-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <PageHeader
        eyebrow="History"
        title="Every action, written down"
        lead="Each agent step, approval, denial and recovery is stored here. No passwords or voice audio are written to this log."
        actions={
          <Button variant="ghost" onClick={exportLog} disabled={!entries.length}>
            <Download size={14} /> Export CSV
          </Button>
        }
      />

      <div className="grid cols-4">
        {[
          { label: "Log entries", value: data?.audit.length || 0 },
          { label: "Approvals", value: (data?.audit || []).filter((a) => a.status === "ok" && a.action.startsWith("desktop")).length },
          { label: "Denials", value: (data?.audit || []).filter((a) => a.status === "denied").length },
          { label: "Errors", value: (data?.audit || []).filter((a) => a.status === "error").length },
        ].map((s) => (
          <Card key={s.label} hover>
            <div className="row">
              <span className="stat-icon"><ShieldCheck size={17} /></span>
              <div className="stat">
                <span className="stat-value">{s.value}</span>
                <span className="stat-label">{s.label}</span>
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Card>
        <div className="row wrap" style={{ marginBottom: 12 }}>
          <div style={{ position: "relative" }}>
            <Search size={14} style={{ position: "absolute", left: 12, top: 12, color: "var(--muted)" }} />
            <input className="input" style={{ paddingLeft: 33, width: 240 }} placeholder="Search actions…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <select className="select" style={{ width: 170 }} value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="all">All agents</option>
            {(data?.agents || []).map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
          <select className="select" style={{ width: 140 }} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">Any status</option>
            <option value="ok">OK</option>
            <option value="error">Error</option>
            <option value="denied">Denied</option>
          </select>
          <div className="spacer" />
          <Chip><Archive size={12} /> {entries.length} shown</Chip>
        </div>

        <div className="list">
          {entries.slice(0, limit).map((entry) => (
            <div key={entry.id} className="list-row">
              <span
                className="badge-dot"
                style={{
                  background: entry.status === "ok" ? "var(--teal)" : entry.status === "error" ? "var(--coral)" : "var(--sun)",
                  width: 9,
                  height: 9,
                }}
              />
              <div className="grow">
                <div className="title">{entry.action}</div>
                <div className="sub">
                  {new Date(entry.ts).toLocaleString()} · {entry.agentId ? agentName(data?.agents || [], entry.agentId) : "system"}
                  {entry.detail ? ` · ${entry.detail}` : ""}
                </div>
              </div>
              <Chip tone={entry.status === "ok" ? "teal" : entry.status === "error" ? "coral" : "sun"}>{entry.status}</Chip>
            </div>
          ))}
          {!entries.length && <div className="empty">No log entries match this filter.</div>}
        </div>

        {entries.length > limit && (
          <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
            <Button variant="ghost" size="sm" onClick={() => setLimit(limit + PAGE_SIZE)}>Show more</Button>
          </div>
        )}
      </Card>
    </>
  );
}
