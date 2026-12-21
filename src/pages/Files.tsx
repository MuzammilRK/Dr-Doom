import { useMemo, useState } from "react";
import { Download, FolderOpen, Search } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader, timeAgo } from "../components/UI";

export function Files() {
  const { data, tasks, toast, navigate } = useApp();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");

  const files = useMemo(() => {
    return (data?.files || []).filter((f) => {
      const matchKind = kind === "all" || f.kind === kind;
      const matchQuery = !query || f.name.toLowerCase().includes(query.toLowerCase());
      return matchKind && matchQuery;
    });
  }, [data?.files, kind, query]);

  const kinds = Array.from(new Set((data?.files || []).map((f) => f.kind)));

  const open = async (path: string) => {
    const res = await window.radha.openFile(path);
    if (!res.ok) toast(res.error || "Could not open the file.", "error");
  };

  return (
    <>
      <PageHeader
        eyebrow="Files"
        title="Everything Victor made for you"
        lead="Reports, slides, question sets and notes are saved on this PC. Open them or show them in Explorer."
        actions={
          <div className="row">
            <div style={{ position: "relative" }}>
              <Search size={15} style={{ position: "absolute", left: 12, top: 12, color: "var(--muted)" }} />
              <input className="input" style={{ paddingLeft: 34, width: 220 }} placeholder="Search files…" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <Button variant="primary" onClick={() => navigate("new-task")}>New task</Button>
          </div>
        }
      />

      <div className="grid cols-4">
        {[
          { label: "Files", value: data?.files.length || 0 },
          { label: "Verified", value: (data?.files || []).filter((f) => f.verified).length },
          { label: "Reports", value: (data?.files || []).filter((f) => f.kind === "pdf" || f.kind === "docx").length },
          { label: "Slides", value: (data?.files || []).filter((f) => f.kind === "pptx").length },
        ].map((s) => (
          <Card key={s.label} hover>
            <div className="stat">
              <span className="stat-value">{s.value}</span>
              <span className="stat-label">{s.label}</span>
            </div>
          </Card>
        ))}
      </div>

      <Card>
        <div className="row wrap" style={{ marginBottom: 10 }}>
          <div className="card-title" style={{ margin: 0 }}>Library</div>
          <div className="spacer" />
          <Chip tone={kind === "all" ? "orange" : ""} onClick={() => setKind("all")}>All</Chip>
          {kinds.map((k) => (
            <Chip key={k} tone={kind === k ? "orange" : ""} onClick={() => setKind(k)}>{k.toUpperCase()}</Chip>
          ))}
        </div>

        <div className="list">
          {files.map((file) => {
            const task = tasks.find((t) => t.id === file.taskId);
            return (
              <div key={file.id} className="list-row">
                <div className={`file-icon ${file.kind}`}>{file.kind.toUpperCase().slice(0, 4)}</div>
                <div className="grow">
                  <div className="title">{file.label} · {file.name}</div>
                  <div className="sub">
                    {Math.max(1, Math.round(file.size / 1024))} KB · {timeAgo(file.createdAt)}
                    {task ? ` · ${task.instruction.slice(0, 44)}` : ""}
                  </div>
                </div>
                {file.verified && <Chip tone="teal">verified</Chip>}
                <Button variant="ghost" size="sm" onClick={() => open(file.path)}><Download size={13} /> Open</Button>
                <button className="win-btn" title="Show in folder" onClick={() => window.radha.revealFile(file.path)}>
                  <FolderOpen size={16} />
                </button>
              </div>
            );
          })}
          {!files.length && <div className="empty">No files yet. Run a task and Victor will place the results here.</div>}
        </div>
      </Card>
    </>
  );
}
