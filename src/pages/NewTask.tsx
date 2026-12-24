import { useState } from "react";
import { motion } from "framer-motion";
import { FilePlus2, FolderOpen, Mic, Play, ShieldCheck, Sparkles, Trash2, X } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip } from "../components/UI";
import { languageCode, startDictation, stopDictation } from "../lib/voice";
import type { TaskFile } from "../lib/types";

const TEMPLATES = [
  "Read the uploaded PDF, find the key topics, write a detailed report and create a slide deck. Verify everything against the PDF.",
  "Summarize the uploaded document in one page and list the five most important points.",
  "Read the uploaded PDF and create 10 exam questions with detailed answers and page references.",
  "Compare the uploaded files and write a short report with the differences and a recommendation.",
];

export function NewTask() {
  const { draftInstruction, setDraftInstruction, navigate, setActiveTaskId, toast, tasks, setData, data } = useApp();
  const [files, setFiles] = useState<TaskFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [format, setFormat] = useState(data?.profile?.prefs?.defaultFormat || "PDF");

  const addFiles = async () => {
    const res = await window.radha.pickFiles();
    if (!res.ok) return;
    const seen = new Set(files.map((f) => f.path));
    setFiles([...files, ...res.files.filter((f) => !seen.has(f.path))]);
  };

  // Uses the same shared microphone manager and local speech engine as the dock.
  const dictate = () => {
    if (listening) {
      stopDictation();
      setListening(false);
      return;
    }
    void (async () => {
      const started = await startDictation(
        {
          onState: (state) => {
            if (state === "recording") setListening(true);
            if (state === "error" || state === "idle") setListening(false);
          },
          onFinal: (text) => {
            setDraftInstruction((draftInstruction ? draftInstruction + " " : "") + text);
            setListening(false);
          },
          onError: (msg) => {
            setListening(false);
            toast(msg.replace(/^Microphone:\s*/i, ""), "error");
          },
        },
        languageCode(data?.profile?.prefs?.language),
      );
      if (started) setListening(true);
    })();
  };

  const start = async () => {
    if (!draftInstruction.trim()) {
      toast("Tell Victor what to do first.", "warn");
      return;
    }
    setBusy(true);
    try {
      const res = await window.radha.startTask({ instruction: draftInstruction, files });
      if (!res.ok) {
        toast(res.error || "Could not start the task.", "error");
        return;
      }
      const created = res.task as import("../lib/types").Task;
      if (data) setData({ ...data, tasks: [created, ...data.tasks.filter((t) => t.id !== created.id)] });
      setActiveTaskId(created.id);
      setDraftInstruction("");
      setFiles([]);
      navigate("monitor");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="row" style={{ alignItems: "flex-end", flexWrap: "wrap" }}>
        <div>
          <div className="eyebrow">New task</div>
          <h1 className="page-title" style={{ marginTop: 4 }}>What should Victor do?</h1>
          <p className="page-lead" style={{ marginTop: 6 }}>
            Speak it or type it. Add files. Victor plans the work, wakes only the agents it needs, and asks before any risky action.
          </p>
        </div>
        <div className="spacer" />
        <Chip tone="teal"><ShieldCheck size={12} /> Approval first</Chip>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.5fr 1fr", gap: 18 }}>
        <Card accent="orange">
          <div className="row" style={{ marginBottom: 10 }}>
            <div className="card-title" style={{ margin: 0 }}><Sparkles size={15} color="var(--orange)" /> Instruction</div>
            <div className="spacer" />
            <Button variant={listening ? "primary" : "ghost"} size="sm" onClick={dictate}>
              <Mic size={14} /> {listening ? "Listening…" : "Speak"}
            </Button>
          </div>
          <textarea
            className="textarea"
            style={{ minHeight: 170, fontSize: 15 }}
            placeholder="For example: Read my uploaded PDF, write a report, create a slide deck and verify everything against the PDF."
            value={draftInstruction}
            onChange={(e) => setDraftInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void start();
            }}
          />
          <div className="row" style={{ marginTop: 8 }}>
            <span className="hint"><span className="kbd">Ctrl</span> + <span className="kbd">Enter</span> to start</span>
            <div className="spacer" />
            <span className="hint">{draftInstruction.trim().split(/\s+/).filter(Boolean).length} words</span>
          </div>

          <div style={{ marginTop: 18 }}>
            <div className="row" style={{ marginBottom: 8 }}>
              <div className="card-title" style={{ margin: 0 }}><FilePlus2 size={15} color="var(--teal)" /> Files</div>
              <div className="spacer" />
              <Button variant="ghost" size="sm" onClick={addFiles}>
                <FolderOpen size={14} /> Add files
              </Button>
            </div>
            {files.length === 0 ? (
              <button
                onClick={addFiles}
                style={{
                  width: "100%",
                  padding: "26px 16px",
                  borderRadius: 16,
                  border: "1.5px dashed var(--line-strong)",
                  background: "var(--bg-soft)",
                  color: "var(--muted)",
                  cursor: "pointer",
                  transition: "border-color .2s, color .2s",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.borderColor = "var(--orange)")}
                onMouseLeave={(e) => (e.currentTarget.style.borderColor = "var(--line-strong)")}
              >
                Drop PDF, Word, text or image files here, or click to browse. Scanned PDFs and photos are read with OCR on this computer.
              </button>
            ) : (
              <div className="list">
                {files.map((file) => (
                  <motion.div key={file.path} className="list-row" initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }}>
                    <div className="file-icon">{file.name.split(".").pop()?.toUpperCase().slice(0, 4)}</div>
                    <div className="grow">
                      <div className="title">{file.name}</div>
                      <div className="sub">{Math.max(1, Math.round(file.size / 1024))} KB</div>
                    </div>
                    <button className="win-btn" onClick={() => setFiles(files.filter((f) => f.path !== file.path))} aria-label="Remove">
                      <Trash2 size={15} />
                    </button>
                  </motion.div>
                ))}
              </div>
            )}
          </div>

          <div className="row" style={{ marginTop: 18 }}>
            <div className="field" style={{ flex: 1 }}>
              <label>Preferred output</label>
              <div className="row wrap" style={{ gap: 6 }}>
                {["PDF", "PPTX", "DOCX", "MD"].map((f) => (
                  <Chip key={f} tone="orange" selected={format === f} onClick={() => setFormat(f)}>{f}</Chip>
                ))}
              </div>
            </div>
            <Button variant="primary" size="lg" onClick={start} loading={busy} style={{ alignSelf: "flex-end" }}>
              <Play size={16} /> {busy ? "Starting…" : "Run with agents"}
            </Button>
          </div>
        </Card>

        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Card>
            <div className="card-title">Start from a template</div>
            <div className="card-sub">Click one to put it in the box.</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
              {TEMPLATES.map((t) => (
                <button key={t} className="option" onClick={() => setDraftInstruction(t)} style={{ fontSize: 12.5 }}>
                  <Sparkles size={14} color="var(--orange)" />
                  <span>{t.length > 78 ? t.slice(0, 75) + "…" : t}</span>
                </button>
              ))}
            </div>
          </Card>

          <Card accent="violet">
            <div className="card-title">What happens next</div>
            <ol style={{ margin: "10px 0 0", paddingLeft: 18, fontSize: 12.5, color: "var(--muted)", lineHeight: 1.9 }}>
              <li>Victor reads the goal and builds a plan.</li>
              <li>Document agent reads every page and keeps page numbers.</li>
              <li>Writer and Presentation agents make your files.</li>
              <li>Verification agent checks each claim against the source.</li>
              <li>If a step fails, Victor retries only that step.</li>
            </ol>
            <div className="hint" style={{ marginTop: 10 }}>
              {tasks.length ? `You have run ${tasks.length} task(s) so far.` : "This will be your first task."}
            </div>
          </Card>

          <Card>
            <div className="card-title"><ShieldCheck size={15} color="var(--teal)" /> Permission level</div>
            <div className="card-sub" style={{ marginBottom: 6 }}>
              {data?.profile?.prefs?.permissionLevel === "strict"
                ? "Everything asks first."
                : data?.profile?.prefs?.permissionLevel === "auto"
                ? "Safe actions run; risky actions still ask."
                : "Sensitive actions ask first."}
            </div>
            <Button variant="ghost" size="sm" onClick={() => navigate("settings")}>Change in Settings <X size={12} style={{ opacity: 0 }} /></Button>
          </Card>
        </div>
      </div>
    </>
  );
}
