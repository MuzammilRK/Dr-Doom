import { useEffect, useState } from "react";
import {
  Bot,
  Camera,
  Database,
  Hand,
  LogOut,
  Moon,
  Palette,
  Play,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Volume2,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader, Switch } from "../components/UI";
import { speak } from "../lib/voice";
import { bridge } from "../lib/bridge";

type CloudVoice = { id: string; name: string; gender?: string };
type WinVoice = { id: string; name: string; gender?: string; language?: string };
type Quota = { tier: string; used: number; limit: number; remaining: number; resetAt: string | null };

const MALE_VOICES: CloudVoice[] = [
  { id: "onwK4e9ZLuTAKqWW03F9", name: "Daniel — clear and steady", gender: "male" },
  { id: "JBFqnCBsd6RMkjVDRZzb", name: "George — warm and calm", gender: "male" },
  { id: "nPczCjzI2devNBz1zQrb", name: "Brian — deep and confident", gender: "male" },
  { id: "pNInz6obpgDQGcFmaJgB", name: "Adam — firm and precise", gender: "male" },
];

const PERMISSIONS = [
  { action: "Read an uploaded file", level: "auto", note: "After you add the file" },
  { action: "Search the web and cite sources", level: "auto", note: "Read only" },
  { action: "Create reports, slides and notes", level: "auto", note: "New files only" },
  { action: "Open an allow-listed app", level: "ask", note: "You approve each time" },
  { action: "Open a web link for you", level: "ask", note: "You approve each time" },
  { action: "Send an email", level: "ask", note: "Not connected yet" },
  { action: "Delete files or change Windows settings", level: "never", note: "Victor refuses" },
  { action: "Read saved passwords or disable security", level: "never", note: "Victor refuses" },
];

export function Settings() {
  const { data, savePrefs, signOut, requestApproval, toast, navigate, turnCamera } = useApp();
  const [cameraLive, setCameraLive] = useState(false);
  const prefs = data?.profile?.prefs;
  const [elevenKey, setElevenKey] = useState(prefs?.elevenLabsKey || "");
  const [llmKey, setLlmKey] = useState(prefs?.llmKey || "");
  const [baseUrl, setBaseUrl] = useState(prefs?.llmBaseUrl || "https://api.openai.com/v1");
  const [model, setModel] = useState(prefs?.llmModel || "gpt-4o-mini");
  const [testing, setTesting] = useState(false);
  const [cloudVoices, setCloudVoices] = useState<CloudVoice[]>([]);
  const [winVoices, setWinVoices] = useState<WinVoice[]>([]);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [voiceError, setVoiceError] = useState("");

  useEffect(() => {
    setElevenKey(prefs?.elevenLabsKey || "");
    setLlmKey(prefs?.llmKey || "");
    setBaseUrl(prefs?.llmBaseUrl || "https://api.openai.com/v1");
    setModel(prefs?.llmModel || "gpt-4o-mini");
  }, [prefs]);

  // Load the real ElevenLabs voice list for this key and the offline Windows voices.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [cloud, local] = await Promise.all([bridge().voices(), bridge().systemVoices()]);
        if (!alive) return;
        setCloudVoices(cloud.ok ? cloud.voices : []);
        setQuota(cloud.quota || null);
        setVoiceError(cloud.ok ? "" : cloud.error || (cloud.reason === "no-key" ? "" : "Could not load the ElevenLabs voice list."));
        setWinVoices(local.ok ? local.voices : []);
      } catch {
        if (alive) setVoiceError("Voice lists are not available in this window.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [prefs?.elevenLabsKey]);

  if (!prefs) return null;

  const save = async (patch: Record<string, unknown>, message?: string) => {
    await savePrefs(patch);
    if (message) toast(message, "ok");
  };

  const testVoice = async () => {
    setTesting(true);
    await speak("Hello. I am Victor. This is how I will sound when I talk with you.", {
      voiceId: prefs.voiceId,
      speed: prefs.voiceSpeed,
      onFallback: (info) => toast(info?.message || "Using an offline Windows voice.", "warn"),
    });
    setTesting(false);
  };

  const cloudList = cloudVoices.length ? cloudVoices : MALE_VOICES;
  const knownVoice = cloudList.some((v) => v.id === prefs.voiceId) || winVoices.some((v) => v.id === prefs.voiceId);
  const isWindowsVoice = prefs.voiceId.startsWith("win:");
  const outOfCredits = !!quota && quota.remaining <= 0;

  return (
    <>
      <PageHeader eyebrow="Settings" title="Make Victor yours" lead="Changes apply at once and are saved on this PC. Keys never leave your computer except to the service you chose." />

      <div className="grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 18 }}>
        <Card>
          <div className="card-title"><Palette size={15} color="var(--orange)" /> Appearance</div>
          <div className="row" style={{ marginTop: 14 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Theme</div>
              <div className="hint">Dark mode swaps the surfaces, not the accent colors.</div>
            </div>
            <div className="spacer" />
            <div className="segmented">
              <button className={prefs.theme === "light" ? "active" : ""} onClick={() => save({ theme: "light" })}>
                <Sun size={13} /> Light
              </button>
              <button className={prefs.theme === "dark" ? "active" : ""} onClick={() => save({ theme: "dark" })}>
                <Moon size={13} /> Dark
              </button>
            </div>
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Reduce motion</div>
              <div className="hint">Turns off page and card animations.</div>
            </div>
            <div className="spacer" />
            <Switch label="Reduce motion" on={prefs.reduceMotion} onChange={(v) => save({ reduceMotion: v })} />
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Low graphics</div>
              <div className="hint">Rebuilds the 3D orb with fewer particles.</div>
            </div>
            <div className="spacer" />
            <Switch label="Low graphics" on={prefs.lowGraphics} onChange={(v) => save({ lowGraphics: v })} />
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Response style</div>
              <div className="hint">Used in reports and spoken answers.</div>
            </div>
            <div className="spacer" />
            <select className="select" style={{ width: 150 }} value={prefs.responseStyle} onChange={(e) => save({ responseStyle: e.target.value })}>
              <option>Short</option>
              <option>Balanced</option>
              <option>Detailed</option>
            </select>
          </div>
        </Card>

        <Card accent="violet">
          <div className="card-title"><Volume2 size={15} color="var(--violet)" /> Victor's voice</div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="voice">Voice</label>
            <select id="voice" className="select" value={prefs.voiceId} onChange={(e) => save({ voiceId: e.target.value })}>
              {winVoices.length > 0 && (
                <optgroup label="Windows offline voices (no credits)">
                  {winVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}{v.gender ? ` — ${v.gender.toLowerCase()}` : ""}{v.language ? ` (${v.language})` : ""}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label={cloudVoices.length ? "ElevenLabs voices (online)" : "ElevenLabs voices"}>
                {cloudList.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}{v.gender ? ` — ${v.gender}` : ""}
                  </option>
                ))}
              </optgroup>
              {!knownVoice && <option value={prefs.voiceId}>Current voice</option>}
            </select>
            {outOfCredits && (
              <span className="hint" style={{ color: "var(--coral)" }}>
                ElevenLabs credits are used up ({quota!.used.toLocaleString()} of {quota!.limit.toLocaleString()} used).
                {quota!.resetAt ? ` Free credits return on ${new Date(quota!.resetAt).toLocaleDateString()}.` : ""} Pick a Windows offline voice to hear a steady voice now.
              </span>
            )}
            {voiceError && <span className="hint" style={{ color: "var(--coral)" }}>{voiceError}</span>}
          </div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="speed">Speaking speed · {prefs.voiceSpeed.toFixed(1)}×</label>
            <input
              id="speed"
              type="range"
              min={0.7}
              max={1.3}
              step={0.05}
              value={prefs.voiceSpeed}
              onChange={(e) => save({ voiceSpeed: Number(e.target.value) })}
              style={{ accentColor: "var(--orange)" }}
            />
          </div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="eleven">ElevenLabs API key</label>
            <input
              id="eleven"
              className={`input ${elevenKey.trim() ? "valid" : ""}`}
              type="password"
              placeholder="sk_… (kept on this PC)"
              value={elevenKey}
              onChange={(e) => setElevenKey(e.target.value)}
              onBlur={() => save({ elevenLabsKey: elevenKey.trim() }, elevenKey ? "ElevenLabs key saved." : "Voice key removed.")}
            />
            <span className="hint">Only male voices are listed. Without a key, Victor uses the Windows male voice and still works.</span>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <Button variant="ai" size="sm" onClick={testVoice} loading={testing}>
              <Play size={13} /> {testing ? "Speaking…" : "Test voice"}
            </Button>
            <Chip tone={isWindowsVoice ? "teal" : outOfCredits ? "coral" : prefs.elevenLabsKey ? "teal" : "sun"}>
              {isWindowsVoice ? "Windows offline voice" : outOfCredits ? "ElevenLabs credits used up" : prefs.elevenLabsKey ? "ElevenLabs" : "Windows fallback"}
            </Chip>
          </div>
        </Card>

        <Card>
          <div className="card-title"><Bot size={15} color="var(--teal)" /> AI model (optional)</div>
          <div className="card-sub">Any OpenAI-compatible chat model. Without it, Victor uses the offline writer.</div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="base">Base URL</label>
            <input id="base" className={`input ${/^https?:\/\//.test(baseUrl.trim()) ? "valid" : ""}`} aria-invalid={baseUrl.trim() && !/^https?:\/\//.test(baseUrl.trim()) ? true : undefined} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} onBlur={() => save({ llmBaseUrl: baseUrl.trim() })} />
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="model">Model</label>
            <input id="model" className={`input ${model.trim() ? "valid" : ""}`} value={model} onChange={(e) => setModel(e.target.value)} onBlur={() => save({ llmModel: model.trim() })} />
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="llmkey">API key</label>
            <input
              id="llmkey"
              className={`input ${llmKey.trim() ? "valid" : ""}`}
              type="password"
              placeholder="sk-… (kept on this PC)"
              value={llmKey}
              onChange={(e) => setLlmKey(e.target.value)}
              onBlur={() => save({ llmKey: llmKey.trim() }, llmKey ? "Model key saved." : "Model key removed.")}
            />
          </div>
        </Card>

        <Card>
          <div className="card-title"><Camera size={15} color="var(--coral)" /> Camera and gestures</div>
          <div className="card-sub">
            Victor reads hand gestures on this PC with MediaPipe. The camera stays off until you turn it on.
          </div>
          <div className="cam-toggle-row" style={{ marginTop: 10 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Hand gestures</div>
              <div className="hint">Swipe, scroll and select with your hand.</div>
            </div>
            <div className="spacer" />
            <Switch
              label="Hand gestures"
              on={prefs.visionGestures !== false}
              onChange={(v) => save({ visionGestures: v })}
            />
          </div>
          <div className="cam-toggle-row">
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Start the camera with the app</div>
              <div className="hint">Off by default. You can always start it from the camera button.</div>
            </div>
            <div className="spacer" />
            <Switch
              label="Start camera with app"
              on={!!prefs.visionStartWithApp}
              onChange={(v) => save({ visionStartWithApp: v })}
            />
          </div>
          <div className="row" style={{ marginTop: 14, gap: 8, flexWrap: "wrap" }}>
            <Button
              variant="primary"
              size="sm"
              onClick={async () => {
                const res = await turnCamera(true);
                setCameraLive(res.ok);
                toast(res.ok ? "Camera on. Show your hand." : res.error || "The camera did not start.", res.ok ? "ok" : "error");
              }}
            >
              <Camera size={14} /> {cameraLive ? "Camera is on" : "Turn camera on"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void turnCamera(false);
                setCameraLive(false);
                toast("Camera off. No frame is kept.", "warn");
              }}
            >
              <Hand size={14} /> Camera off
            </Button>
            <Chip tone={prefs.visionGestures !== false ? "teal" : "sun"}>
              {prefs.visionGestures !== false ? "gestures ready" : "gestures paused"}
            </Chip>
          </div>
          <div className="hint" style={{ marginTop: 12 }}>
            Video is processed on this PC and is not recorded. A gesture never approves a risky action. “Look at this” sends one picture to your model, and only if you ask.
          </div>
        </Card>

        <Card accent="green">
          <div className="card-title"><ShieldCheck size={15} color="var(--green)" /> Permissions</div>
          <div className="segmented" style={{ marginTop: 12 }}>
            {[
              { id: "auto", label: "Safe only" },
              { id: "ask", label: "Ask first" },
              { id: "strict", label: "Ask always" },
            ].map((level) => (
              <button key={level.id} className={prefs.permissionLevel === level.id ? "active" : ""} onClick={() => save({ permissionLevel: level.id })}>
                {level.label}
              </button>
            ))}
          </div>
          <div style={{ marginTop: 12 }}>
            {PERMISSIONS.map((p) => (
              <div key={p.action} className="permission-row">
                <div>
                  <div style={{ fontWeight: 600 }}>{p.action}</div>
                  <div className="hint">{p.note}</div>
                </div>
                <span className={`tag ${p.level}`}>{p.level}</span>
              </div>
            ))}
          </div>
          <div className="field" style={{ marginTop: 16 }}>
            <label>Allow-listed apps (approval is asked every time)</label>
            <div className="row wrap" style={{ gap: 6 }}>
              {["notepad", "calculator", "paint", "explorer", "settings"].map((app) => (
                <Button
                  key={app}
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    requestApproval(
                      { type: "open_app", app },
                      `Victor will open ${app} on this PC. It will not change any file. Approve?`,
                    )
                  }
                >
                  Open {app}
                </Button>
              ))}
            </div>
            <span className="hint">Victor has no open admin shell. Only this fixed list can run, and every request is logged.</span>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Simulate one failure (demo)</div>
              <div className="hint">The slide step fails once, then recovers, to show the repair path.</div>
            </div>
            <div className="spacer" />
            <Switch label="Simulate recovery" on={prefs.simulateRecovery} onChange={(v) => save({ simulateRecovery: v })} />
          </div>
        </Card>

        <Card>
          <div className="card-title"><Sparkles size={15} color="var(--orange)" /> Memory and personalization</div>
          <div className="row" style={{ marginTop: 14 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Remember my preferences</div>
              <div className="hint">Short-term memory is always local to the current task.</div>
            </div>
            <div className="spacer" />
            <Switch label="Remember preferences" on={prefs.memory} onChange={(v) => save({ memory: v })} />
          </div>
          <div className="list" style={{ marginTop: 10 }}>
            {Object.entries(data?.profile?.survey || {})
              .filter(([k, v]) => k !== "completedAt" && v !== undefined && v !== "")
              .slice(0, 8)
              .map(([key, value]) => (
                <div key={key} className="list-row" style={{ padding: "8px 0" }}>
                  <div className="grow">
                    <div className="title" style={{ textTransform: "capitalize", fontSize: 12 }}>{key.replace(/([A-Z])/g, " $1")}</div>
                    <div className="sub">{String(value)}</div>
                  </div>
                  <Chip tone="teal">survey</Chip>
                </div>
              ))}
          </div>
          <Button variant="ghost" size="sm" style={{ marginTop: 12 }} onClick={() => navigate("analysis")}>
            See full profile
          </Button>
        </Card>

        <Card>
          <div className="card-title"><Database size={15} color="var(--muted)" /> Account and data</div>
          <div className="list" style={{ marginTop: 10 }}>
            <div className="list-row">
              <div className="grow">
                <div className="title">{data?.user?.name}</div>
                <div className="sub">{data?.user?.guest ? "Guest session" : data?.user?.email}</div>
              </div>
              <Chip>local account</Chip>
            </div>
            <div className="list-row">
              <div className="grow">
                <div className="title">Storage</div>
                <div className="sub">Tasks, files and logs stay in your Windows app data folder.</div>
              </div>
              <Chip tone="teal">{data?.files.length || 0} files</Chip>
            </div>
            <div className="list-row">
              <div className="grow">
                <div className="title">Voice audio</div>
                <div className="sub">Never saved by Victor. Only the voice service receives the text.</div>
              </div>
            </div>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <Button variant="ghost" size="sm" onClick={() => { if (confirm("Sign out of Victor on this PC?")) void signOut(); }}>
              <LogOut size={14} /> Sign out
            </Button>
            <Button variant="ghost" size="sm" onClick={() => toast("To delete all data, remove the Dr Doom app data folder.", "warn")}>
              <Trash2 size={14} /> Delete data
            </Button>
          </div>
        </Card>
      </div>

      <Card className="tint">
        <div className="row">
          <div>
            <div className="card-title">About</div>
            <div className="card-sub">Dr Doom v{data?.version} · Windows desktop · local engine · {data?.platform}</div>
          </div>
          <div className="spacer" />
          <Chip tone="orange">Seven agents</Chip>
          <Chip tone="violet">3D orb + VAULT</Chip>
          <Chip tone="teal">Approval first</Chip>
        </div>
      </Card>
    </>
  );
}
