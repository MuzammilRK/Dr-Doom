import { useCallback, useEffect, useState } from "react";
import { BookOpen, Brain, Database, Plus, Sparkles, Trash2 } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader } from "../components/UI";
import { bridge } from "../lib/bridge";
import type { IntegrationSource, MemoryState } from "../lib/types";

const MODE_TONE: Record<string, "teal" | "sun" | undefined> = {
  active: "teal",
  installed: "sun",
  reference: undefined,
};

export function Memory() {
  const { toast, navigate } = useApp();
  const [mem, setMem] = useState<MemoryState | null>(null);
  const [sources, setSources] = useState<IntegrationSource[]>([]);
  const [fact, setFact] = useState("");
  const [sample, setSample] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [res, src] = await Promise.all([bridge().memoryGet?.(), bridge().integrationsList?.()]);
      if (res?.ok) setMem(res);
      if (src?.ok) setSources([...(src.sources || []), ...(src.voiceSources || []), ...(src.controlSources || [])]);
    } catch {
      /* the browser preview has no memory backend */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const addFact = async () => {
    const text = fact.trim();
    if (!text) return;
    setBusy(true);
    const res = await bridge().memoryAdd?.({ text, kind: "preference" });
    setBusy(false);
    if (res?.ok) {
      setFact("");
      if (res.memory) setMem(res.memory);
      toast("Memory saved.", "ok");
    } else {
      toast(res?.error || "Memory is not available in this window.", "warn");
    }
  };

  const removeFact = async (id: string) => {
    const res = await bridge().memoryRemove?.(id);
    if (res?.ok && res.memory) setMem(res.memory);
    toast("Memory deleted.", "ok");
  };

  const addSample = async () => {
    const text = sample.trim();
    if (!text) return;
    setBusy(true);
    const res = await bridge().memoryAddSample?.(text);
    setBusy(false);
    if (res?.ok) {
      setSample("");
      if (res.memory) setMem(res.memory);
      toast("Writing sample saved.", "ok");
    } else {
      toast(res?.error || "Writing samples are not available in this window.", "warn");
    }
  };

  const clearFacts = async () => {
    if (!confirm("Delete every stored memory and writing sample?")) return;
    const res = await bridge().memoryClear?.();
    if (res?.ok && res.memory) setMem(res.memory);
    toast("Memory cleared.", "ok");
  };

  const clearHistory = async () => {
    if (!confirm("Clear the conversation history? Stored memories stay.")) return;
    const res = await bridge().conversationClear?.();
    if (res?.ok) {
      toast("Conversation history cleared.", "ok");
      void load();
    }
  };

  const style = mem?.style;

  return (
    <>
      <PageHeader
        eyebrow="My Memory"
        title="What Victor remembers"
        lead="Only what you told Victor to remember, the writing samples you added, and your conversation history. You can review and delete every item."
      />

      <div className="grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 18 }}>
        <Card accent="orange">
          <div className="card-title">
            <Brain size={15} color="var(--orange)" /> Approved memories
          </div>
          <div className="card-sub">Say “Victor, remember that …” or add one here. Victor uses these in conversation and drafts.</div>
          {mem && !mem.memoryEnabled && (
            <div className="hint" style={{ color: "var(--coral)", marginTop: 10 }}>
              Memory is turned off in Settings. Turn on “Remember my preferences” to save new items.
            </div>
          )}
          <div className="row" style={{ gap: 8, marginTop: 12 }}>
            <input
              className="input"
              placeholder="For example: I prefer short answers."
              value={fact}
              onChange={(e) => setFact(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void addFact();
              }}
            />
            <Button variant="primary" size="sm" onClick={() => void addFact()} loading={busy} disabled={!fact.trim()}>
              <Plus size={14} /> Add
            </Button>
          </div>
          <div className="list" style={{ marginTop: 12 }}>
            {mem?.facts?.length ? (
              mem.facts.map((item) => (
                <div key={item.id} className="list-row">
                  <div className="grow">
                    <div className="title">{item.text}</div>
                    <div className="sub">
                      {item.kind} · {item.source} · {new Date(item.createdAt).toLocaleDateString()}
                    </div>
                  </div>
                  <button className="icon-btn" title="Delete this memory" onClick={() => void removeFact(item.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            ) : (
              <div className="hint">No saved memories yet.</div>
            )}
          </div>
          {!!mem?.facts?.length && (
            <Button variant="ghost" size="sm" style={{ marginTop: 10 }} onClick={() => void clearFacts()}>
              <Trash2 size={13} /> Delete all memories
            </Button>
          )}
        </Card>

        <Card accent="violet">
          <div className="card-title">
            <Sparkles size={15} color="var(--violet)" /> Writing style
          </div>
          <div className="card-sub">Add messages you wrote. Victor learns your length, tone, greetings and punctuation for drafts.</div>
          <div className="field" style={{ marginTop: 12 }}>
            <textarea
              className="input"
              style={{ minHeight: 86, paddingTop: 10, resize: "vertical" }}
              placeholder="Paste a message or email you wrote…"
              value={sample}
              onChange={(e) => setSample(e.target.value)}
            />
          </div>
          <Button variant="ai" size="sm" onClick={() => void addSample()} loading={busy} disabled={sample.trim().length < 4}>
            <Plus size={13} /> Add writing sample
          </Button>
          {style && style.samples > 0 ? (
            <>
              <div className="row wrap" style={{ gap: 6, marginTop: 14 }}>
                <Chip tone="violet">{style.tone}</Chip>
                <Chip>{style.avgWords} words on average</Chip>
                <Chip>{style.contractions ? "uses contractions" : "no contractions"}</Chip>
                <Chip>{style.emoji ? "uses emoji" : "no emoji"}</Chip>
                <Chip>{style.samples} sample{style.samples > 1 ? "s" : ""}</Chip>
              </div>
              <div className="hint" style={{ marginTop: 10, whiteSpace: "pre-wrap" }}>
                {mem?.styleGuide}
              </div>
            </>
          ) : (
            <div className="hint" style={{ marginTop: 12 }}>No writing samples yet.</div>
          )}
        </Card>

        <Card>
          <div className="card-title">
            <Database size={15} color="var(--muted)" /> Conversation history
          </div>
          <div className="card-sub">
            Victor keeps the last turns so follow-up questions work. History is stored only when memory is on.
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Stored turns</div>
              <div className="hint">{mem?.conversationTurns || 0} messages in this account</div>
            </div>
            <div className="spacer" />
            <Button variant="ghost" size="sm" onClick={() => void clearHistory()}>
              <Trash2 size={13} /> Clear history
            </Button>
          </div>
          <Button variant="ghost" size="sm" style={{ marginTop: 10 }} onClick={() => navigate("settings")}>
            Open memory settings
          </Button>
        </Card>

        <Card>
          <div className="card-title">
            <BookOpen size={15} color="var(--teal)" /> Integrated sources
          </div>
          <div className="card-sub">Files unpacked from the new repositories into vendor/. Active means the app uses it at runtime.</div>
          <div className="list" style={{ marginTop: 10 }}>
            {sources.length ? (
              sources.map((src) => (
                <div key={src.id} className="list-row">
                  <div className="grow">
                    <div className="title">{src.name}</div>
                    <div className="sub">{src.role}</div>
                    <div className="sub">{src.usedBy}</div>
                  </div>
                  <Chip tone={MODE_TONE[src.mode]}>{src.mode}</Chip>
                </div>
              ))
            ) : (
              <div className="hint">Source list is not available in this window.</div>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}
