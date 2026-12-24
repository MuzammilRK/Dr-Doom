import { useEffect, useState } from "react";
import {
  Bot,
  Camera,
  Cpu,
  Database,
  FolderOpen,
  Globe,
  Hand,
  HardDrive,
  LogOut,
  Moon,
  MousePointer2,
  Palette,
  Play,
  Radio,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Users,
  Volume2,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader, Switch } from "../components/UI";
import { setTtsConnection, speak } from "../lib/voice";
import { bridge } from "../lib/bridge";
import { runMicTest } from "../lib/audio/micManager";
import { runWakeTest } from "../lib/wakeTest";
import {
  snapshot as pointerNow,
  subscribeVoicePointer,
  toggleVoicePointer,
  type VoicePointerSnapshot,
} from "../lib/voicePointer";
import type { BackgroundSettings, Contact, FileIndexStatus, LlmStatus, ModelHealth } from "../lib/types";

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
  const { data, savePrefs, refresh, signOut, requestApproval, toast, navigate, turnCamera } = useApp();
  const [cameraLive, setCameraLive] = useState(false);
  const prefs = data?.profile?.prefs;
  // The ElevenLabs key is never sent to the UI. Only a new draft and a mask.
  const [elevenKey, setElevenKey] = useState("");
  const [keyInfo, setKeyInfo] = useState<{ hasKey: boolean; mask: string; checked: boolean }>({ hasKey: !!prefs?.hasElevenLabsKey, mask: prefs?.elevenKeyMask || "", checked: false });
  const [keyRefresh, setKeyRefresh] = useState(0);
  const [keyBusy, setKeyBusy] = useState(false);
  const [cloudState, setCloudState] = useState<{ ok: boolean; reason: string; error: string; checked: boolean }>({ ok: false, reason: "", error: "", checked: false });
  const [elevenCheck, setElevenCheck] = useState<{ ok: boolean; message: string; bytes?: number } | null>(null);
  const [testingEleven, setTestingEleven] = useState(false);
  const [testingWake, setTestingWake] = useState(false);
  const [testingMic, setTestingMic] = useState(false);
  const [pointer, setPointer] = useState<VoicePointerSnapshot>(pointerNow());
  const [llmKey, setLlmKey] = useState(prefs?.llmKey || "");
  const [baseUrl, setBaseUrl] = useState(prefs?.llmBaseUrl || "https://api.openai.com/v1");
  const [model, setModel] = useState(prefs?.llmModel || "gpt-4o-mini");
  const [testing, setTesting] = useState(false);
  const [cloudVoices, setCloudVoices] = useState<CloudVoice[]>([]);
  const [winVoices, setWinVoices] = useState<WinVoice[]>([]);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [voiceError, setVoiceError] = useState("");
  const [provider, setProvider] = useState(prefs?.llmProvider || "auto");
  const [llmInfo, setLlmInfo] = useState<LlmStatus | null>(null);
  const [bg, setBg] = useState<BackgroundSettings | null>(null);
  const [searx, setSearx] = useState(prefs?.webSearxngUrl || "");
  const [keepAlive, setKeepAlive] = useState(prefs?.llmKeepAlive || "5m");
  const [fallbackModel, setFallbackModel] = useState(prefs?.llmFallbackModel || "");
  const [modelHealth, setModelHealth] = useState<ModelHealth | null>(null);
  const [warmMsg, setWarmMsg] = useState("");
  const [warming, setWarming] = useState(false);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [filesInfo, setFilesInfo] = useState<FileIndexStatus | null>(null);
  const [drives, setDrives] = useState<{ path: string; name: string; label: string; type: string; size: number; free: number; ready: boolean; approved?: boolean }[]>([]);
  const [indexing, setIndexing] = useState(false);

  useEffect(() => subscribeVoicePointer(setPointer), []);

  useEffect(() => {
    setLlmKey(prefs?.llmKey || "");
    setBaseUrl(prefs?.llmBaseUrl || "https://api.openai.com/v1");
    setModel(prefs?.llmModel || "gpt-4o-mini");
    setProvider(prefs?.llmProvider || "auto");
    setSearx(prefs?.webSearxngUrl || "");
    setKeepAlive(prefs?.llmKeepAlive || "5m");
    setFallbackModel(prefs?.llmFallbackModel || "");
  }, [prefs]);

  // Real local model detection and Windows background settings.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [info, bgRes, health, contactRes, fileRes, driveRes] = await Promise.all([
          bridge().llmStatus?.(),
          bridge().backgroundGet?.(),
          bridge().llmHealth?.(),
          bridge().contactsList?.(),
          bridge().filesStatus?.(),
          bridge().filesDrives?.(),
        ]);
        if (!alive) return;
        if (info) setLlmInfo(info);
        if (bgRes?.ok) setBg(bgRes.settings);
        if (health) setModelHealth(health);
        if (contactRes?.ok) setContacts(contactRes.contacts || []);
        if (fileRes) setFilesInfo(fileRes);
        if (driveRes?.ok) setDrives(driveRes.drives || []);
      } catch {
        /* preview bridge may not answer */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Secure key status and the real ElevenLabs voice list; the raw key never comes back.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const ks = await bridge().keyStatus?.();
        if (alive && ks) setKeyInfo({ hasKey: !!ks.hasKey, mask: ks.mask || "", checked: true });
      } catch {
        if (alive) setKeyInfo((prev) => ({ ...prev, checked: true }));
      }
      try {
        const [cloud, local] = await Promise.all([bridge().voices(), bridge().systemVoices()]);
        if (!alive) return;
        setCloudVoices(cloud.ok ? cloud.voices : []);
        setQuota(cloud.quota || null);
        setCloudState({
          ok: !!cloud.ok,
          reason: cloud.ok ? "connected" : cloud.reason || "unavailable",
          error: cloud.ok ? "" : cloud.error || (cloud.reason === "no-key" ? "No ElevenLabs API key is saved yet." : "Could not load the ElevenLabs voice list."),
          checked: true,
        });
        setVoiceError(cloud.ok ? "" : cloud.reason === "no-key" || cloud.reason === "desktop-only" ? "" : cloud.error || "Could not load the ElevenLabs voice list.");
        setWinVoices(local.ok ? local.voices : []);
      } catch {
        if (alive) {
          setVoiceError("Voice lists are not available in this window.");
          setCloudState((prev) => ({ ...prev, checked: true, error: "Voice lists are not available in this window." }));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [keyRefresh]);

  if (!prefs) return null;

  const save = async (patch: Record<string, unknown>, message?: string) => {
    await savePrefs(patch);
    if (message) toast(message, "ok");
  };

  const refreshModel = async () => {
    try {
      const [info, health] = await Promise.all([bridge().llmStatus?.(), bridge().llmHealth?.()]);
      if (info) setLlmInfo(info);
      if (health) setModelHealth(health);
    } catch {
      /* preview bridge */
    }
  };

  const warmup = async () => {
    setWarming(true);
    setWarmMsg("");
    try {
      const res = await bridge().llmWarmup?.({ model: model.trim() || undefined });
      setWarmMsg(res?.ok ? `${res.detail || "Model loaded."} (${res.ms ?? 0} ms)` : res?.error || "Warm-up failed.");
      await refreshModel();
    } catch {
      setWarmMsg("Warm-up is not available in this window.");
    } finally {
      setWarming(false);
    }
  };

  const loadFileInfo = async () => {
    try {
      const [st, dr] = await Promise.all([bridge().filesStatus?.(), bridge().filesDrives?.()]);
      if (st) setFilesInfo(st);
      if (dr?.ok) setDrives(dr.drives || []);
    } catch {
      /* preview bridge */
    }
  };

  const pickFolder = async () => {
    const res = await bridge().filesPickFolder?.();
    if (res?.ok) {
      toast("Folder approved. Victor will index it in the background.", "ok");
      void loadFileInfo();
    } else if (!res?.canceled) toast(res?.error || "Folder access is not available in this window.", "warn");
  };

  const removeFolder = async (folderPath: string) => {
    await bridge().filesRemoveApproved?.(folderPath);
    toast("Folder removed from approved access.", "ok");
    void loadFileInfo();
  };

  const approveDrive = async (drivePath: string) => {
    const res = await bridge().filesApprove?.(drivePath);
    if (!res?.ok) toast(res?.error || "That drive cannot be added.", "warn");
    else toast("Drive approved. Victor will index it in the background.", "ok");
    void loadFileInfo();
  };

  const rebuildIndex = async () => {
    setIndexing(true);
    try {
      const res = await bridge().filesRebuildIndex?.({ content: true });
      if (res) setFilesInfo(res);
      toast("File index rebuilt.", "ok");
      void loadFileInfo();
    } catch {
      toast("File indexing is not available in this window.", "warn");
    } finally {
      setIndexing(false);
    }
  };

  const addContact = async () => {
    const name = contactName.trim();
    const phone = contactPhone.trim();
    if (name.length < 2 || phone.replace(/\D/g, "").length < 8) {
      toast("Add a name and a phone number with country code.", "warn");
      return;
    }
    const res = await bridge().contactsAdd?.({ name, phone });
    if (!res?.ok) {
      toast(res?.error || "Contacts are not available in this window.", "warn");
      return;
    }
    setContactName("");
    setContactPhone("");
    const list = await bridge().contactsList?.();
    if (list?.ok) setContacts(list.contacts || []);
    toast("Contact saved on this PC.", "ok");
  };

  const removeContact = async (id: string) => {
    await bridge().contactsRemove?.(id);
    const list = await bridge().contactsList?.();
    if (list?.ok) setContacts(list.contacts || []);
    toast("Contact removed.", "ok");
  };

  const setBackground = async (patch: Partial<BackgroundSettings>) => {
    try {
      const res = await bridge().backgroundSet?.(patch);
      if (res?.ok) {
        setBg(res.settings);
        toast(res.warning || "Background settings saved.", res.warning ? "warn" : "ok");
      } else {
        toast("Background settings are not available in this window.", "warn");
      }
    } catch {
      toast("Background settings are not available in this window.", "warn");
    }
  };

  const saveKey = async () => {
    const key = elevenKey.trim();
    if (!key) {
      toast("Type the ElevenLabs API key first.", "warn");
      return;
    }
    setKeyBusy(true);
    try {
      const res = await bridge().keySet?.(key);
      if (!res?.ok) {
        toast(res?.error || "The secure key vault is not available in this window.", "error");
        return;
      }
      setElevenKey("");
      setKeyInfo({ hasKey: !!res.hasKey, mask: res.mask || "", checked: true });
      setElevenCheck(null);
      setKeyRefresh((n) => n + 1);
      await refresh();
      toast("ElevenLabs key saved in Windows secure storage.", "ok");
    } catch {
      toast("Could not save the ElevenLabs key.", "error");
    } finally {
      setKeyBusy(false);
    }
  };

  const clearKey = async () => {
    setKeyBusy(true);
    try {
      await bridge().keyClear?.();
      setElevenKey("");
      setKeyInfo({ hasKey: false, mask: "", checked: true });
      setElevenCheck(null);
      setCloudVoices([]);
      setQuota(null);
      setCloudState({ ok: false, reason: "no-key", error: "No ElevenLabs API key is saved yet.", checked: true });
      setKeyRefresh((n) => n + 1);
      await refresh();
      toast("ElevenLabs key removed from this PC.", "warn");
    } catch {
      toast("Could not remove the ElevenLabs key.", "error");
    } finally {
      setKeyBusy(false);
    }
  };

  const testEleven = async () => {
    if (testingEleven) return;
    setTestingEleven(true);
    setElevenCheck(null);
    try {
      const st = await bridge().elevenStatus?.({
        testSpeech: true,
        voiceId: prefs.voiceId,
        model: prefs.ttsModel || "eleven_multilingual_v2",
      });
      if (!st) {
        setElevenCheck({ ok: false, message: "ElevenLabs status is not available in this window." });
        return;
      }
      const message = st.ok
        ? st.message || `ElevenLabs connected. ${st.audioBytes || 0} bytes of test speech arrived.`
        : st.message || st.error || "ElevenLabs is not available.";
      setElevenCheck({ ok: !!st.ok, message, bytes: st.audioBytes });
      if (st.ok) {
        setTtsConnection({ connected: true, provider: "elevenlabs", message, voiceId: prefs.voiceId });
        toast(message, "ok");
      } else {
        setTtsConnection({
          connected: false,
          provider: prefs.voiceFallbackEnabled ? "windows" : "silent",
          reason: st.reason || "unavailable",
          message,
          voiceId: prefs.voiceId,
        });
        toast(message, "error");
      }
      // Refresh the voice list, quota and saved status after the check.
      setKeyRefresh((n) => n + 1);
    } catch (err) {
      const message = err instanceof Error ? err.message : "The ElevenLabs test failed.";
      setElevenCheck({ ok: false, message });
      toast(message, "error");
    } finally {
      setTestingEleven(false);
    }
  };

  const testVoice = async () => {
    if (testing) return;
    setTesting(true);
    const res = await speak("Hello. I am Victor. This is how I will sound when I talk with you.", {
      voiceId: prefs.voiceId,
      speed: prefs.voiceSpeed,
      fallbackEnabled: prefs.voiceFallbackEnabled === true,
    });
    setTesting(false);
    if (!res.ok && res.reason !== "cancelled") toast(res.error || "Victor could not speak through the selected voice.", "error");
  };

  const testWake = async () => {
    if (testingWake) return;
    if (prefs.alwaysListening) {
      toast("Turn off Always Listening in this window before the wake-word test.", "warn");
      return;
    }
    setTestingWake(true);
    try {
      const res = await runWakeTest({ sensitivity: prefs.wakeSensitivity ?? 0.6 });
      if (res.detected) toast(`Wake word detected: “${res.keyword || "Victor"}” in ${res.ms ?? 0} ms.`, "ok");
      else toast(res.error || "The wake word was not detected.", "error");
    } finally {
      setTestingWake(false);
    }
  };

  const testMic = async () => {
    if (testingMic) return;
    setTestingMic(true);
    try {
      const res = await runMicTest(
        3000,
        () => undefined,
        { deviceId: prefs.audioInputId || undefined, noiseSuppression: prefs.noiseSuppression !== false },
      );
      if (res.ok) {
        const sum = res.summary;
        toast(
          `Microphone works: ${res.settings?.label || "selected input"}${sum ? ` · ${Math.round(sum.speechRatio * 100)}% speech detected` : ""}.`,
          "ok",
        );
      } else {
        toast(res.error || "The microphone test failed.", "error");
      }
    } finally {
      setTestingMic(false);
    }
  };

  const cloudList = cloudVoices.length ? cloudVoices : MALE_VOICES;
  const knownVoice = cloudList.some((v) => v.id === prefs.voiceId) || winVoices.some((v) => v.id === prefs.voiceId);
  const isWindowsVoice = prefs.voiceId.startsWith("win:");
  const outOfCredits = !!quota && quota.remaining <= 0;
  const hasKey = keyInfo.checked ? keyInfo.hasKey : !!prefs.hasElevenLabsKey;
  const elevenLabel = isWindowsVoice
    ? "Windows offline voice selected"
    : outOfCredits
      ? "ElevenLabs unavailable: credits used up"
      : cloudState.ok
        ? "ElevenLabs connected"
        : !hasKey
          ? "ElevenLabs unavailable: no API key"
          : cloudState.checked
            ? "ElevenLabs unavailable"
            : "ElevenLabs key saved";
  const elevenTone: "teal" | "coral" | "sun" = isWindowsVoice
    ? "teal"
    : cloudState.ok && !outOfCredits
      ? "teal"
      : !hasKey
        ? "sun"
        : "coral";
  const providerChip = isWindowsVoice
    ? "Windows voice selected"
    : prefs.voiceFallbackEnabled
      ? cloudState.ok
        ? "ElevenLabs + fallback ready"
        : "Windows fallback active"
      : cloudState.ok
        ? "TTS: ElevenLabs streaming"
        : "TTS: local silent standby";
  const models = ["eleven_multilingual_v2", "eleven_turbo_v2_5", "eleven_flash_v2_5"];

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
            <label htmlFor="ttsModel">ElevenLabs model</label>
            <select
              id="ttsModel"
              className="select"
              value={prefs.ttsModel || "eleven_multilingual_v2"}
              onChange={(e) => save({ ttsModel: e.target.value }, "Speech model saved.")}
            >
              {models.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>
          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10, marginTop: 10 }}>
            <div className="field">
              <label htmlFor="v-stab">Stability · {(prefs.voiceStability ?? 0.42).toFixed(2)}</label>
              <input id="v-stab" type="range" min={0} max={1} step={0.05} value={prefs.voiceStability ?? 0.42} onChange={(e) => save({ voiceStability: Number(e.target.value) })} style={{ accentColor: "var(--orange)" }} />
            </div>
            <div className="field">
              <label htmlFor="v-sim">Similarity · {(prefs.voiceSimilarity ?? 0.78).toFixed(2)}</label>
              <input id="v-sim" type="range" min={0} max={1} step={0.05} value={prefs.voiceSimilarity ?? 0.78} onChange={(e) => save({ voiceSimilarity: Number(e.target.value) })} style={{ accentColor: "var(--orange)" }} />
            </div>
            <div className="field">
              <label htmlFor="v-style">Style · {(prefs.voiceStyle ?? 0.35).toFixed(2)}</label>
              <input id="v-style" type="range" min={0} max={1} step={0.05} value={prefs.voiceStyle ?? 0.35} onChange={(e) => save({ voiceStyle: Number(e.target.value) })} style={{ accentColor: "var(--orange)" }} />
            </div>
          </div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="eleven">ElevenLabs API key · secure vault</label>
            <input
              id="eleven"
              className={`input ${elevenKey.trim() ? "valid" : ""}`}
              type="password"
              autoComplete="off"
              placeholder={
                hasKey
                  ? `Saved (${keyInfo.mask || prefs.elevenKeyMask || "••••"}) — type a new key to replace`
                  : "sk_… (saved in Windows secure storage, never shown again)"
              }
              value={elevenKey}
              onChange={(e) => setElevenKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveKey();
              }}
            />
            <div className="row" style={{ marginTop: 8, gap: 8, flexWrap: "wrap" }}>
              <Button variant="primary" size="sm" onClick={() => void saveKey()} loading={keyBusy} disabled={!elevenKey.trim()}>
                Save key
              </Button>
              {hasKey && (
                <Button variant="ghost" size="sm" onClick={() => void clearKey()} disabled={keyBusy}>
                  <Trash2 size={13} /> Remove key
                </Button>
              )}
            </div>
            <span className="hint">
              The key stays in the main process and is never sent to this screen or written to logs. Only male voices are listed. Without a key Victor stays silent unless Windows fallback is turned on.
            </span>
          </div>
          <div className="row" style={{ marginTop: 14, gap: 8, flexWrap: "wrap" }}>
            <Button variant="ai" size="sm" onClick={() => void testEleven()} loading={testingEleven}>
              <Play size={13} /> {testingEleven ? "Checking ElevenLabs…" : "Test ElevenLabs"}
            </Button>
            <Button variant="ai" size="sm" onClick={() => void testVoice()} loading={testing}>
              <Play size={13} /> {testing ? "Speaking…" : "Test voice"}
            </Button>
            <Button variant="soft" size="sm" onClick={() => void testMic()} loading={testingMic}>
              <Play size={13} /> {testingMic ? "Testing mic…" : "Test microphone"}
            </Button>
            <Button variant="soft" size="sm" onClick={() => void testWake()} loading={testingWake}>
              <Play size={13} /> {testingWake ? "Say “Victor”…" : "Test wake word"}
            </Button>
          </div>
          <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: "wrap" }}>
            <Chip tone={elevenTone}>{elevenLabel}</Chip>
            <Chip tone={isWindowsVoice || prefs.voiceFallbackEnabled ? "sun" : cloudState.ok ? "teal" : ""}>{providerChip}</Chip>
          </div>
          {elevenCheck && (
            <div className="hint" style={{ marginTop: 8, color: elevenCheck.ok ? "var(--teal)" : "var(--coral)" }}>
              {elevenCheck.message}
            </div>
          )}
          {cloudState.error && hasKey && !cloudState.ok && !isWindowsVoice && (
            <div className="hint" style={{ marginTop: 6, color: "var(--coral)" }}>{cloudState.error}</div>
          )}
          {outOfCredits && (
            <span className="hint" style={{ color: "var(--coral)" }}>
              ElevenLabs credits are used up ({quota!.used.toLocaleString()} of {quota!.limit.toLocaleString()} used).
              {quota!.resetAt ? ` Free credits return on ${new Date(quota!.resetAt).toLocaleDateString()}.` : ""} Add credits, pick a Windows voice, or turn on Windows fallback.
            </span>
          )}
          <div className="row" style={{ marginTop: 14 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Windows fallback</div>
              <div className="hint">If ElevenLabs fails, read the reply with the offline Windows male voice. Off by default; when off, Victor stays silent and shows one clear error.</div>
            </div>
            <div className="spacer" />
            <Switch
              label="Windows fallback"
              on={prefs.voiceFallbackEnabled === true}
              onChange={(v) => save({ voiceFallbackEnabled: v }, v ? "Windows fallback on." : "Windows fallback off. Victor stays silent if ElevenLabs fails.")}
            />
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Always listen for “Victor”</div>
              <div className="hint">Local wake word, no credits. Turning it off stops background microphone capture. Ctrl+Alt+M mutes it.</div>
            </div>
            <div className="spacer" />
            <Switch
              label="Always listen"
              on={!!prefs.alwaysListening}
              onChange={(v) => {
                void save({ alwaysListening: v }, v ? "Always-listening on." : "Always-listening off. Microphone capture stopped.");
                window.dispatchEvent(new CustomEvent(v ? "victor:start-listening" : "victor:stop-listening"));
              }}
            />
          </div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="wake-sens">Wake-word sensitivity · {(prefs.wakeSensitivity ?? 0.6).toFixed(2)}</label>
            <input
              id="wake-sens"
              type="range"
              min={0.2}
              max={0.95}
              step={0.05}
              value={prefs.wakeSensitivity ?? 0.6}
              onChange={(e) => save({ wakeSensitivity: Number(e.target.value) })}
              style={{ accentColor: "var(--orange)" }}
            />
            <span className="hint">Higher catches a softer “Victor” but may accept similar words. Lower is stricter and ignores background speech more.</span>
          </div>
          <div className="row" style={{ marginTop: 14, gap: 10, flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 220px" }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Voice pointer</div>
              <div className="hint">
                {pointer.enabled
                  ? "Voice pointer on. Say move pointer up, click, scroll down, drag, release, stop pointer, or disable voice pointer."
                  : "Independent of the hand-gesture pointer. Activate it, then control the mouse by voice."}
              </div>
              {pointer.error && <div className="hint" style={{ color: "var(--coral)" }}>{pointer.error}</div>}
            </div>
            <Chip tone={pointer.enabled ? "teal" : pointer.activeController === "gesture" ? "orange" : ""}>
              {pointer.enabled ? (pointer.moving ? "voice pointer moving" : "voice pointer on") : pointer.activeController === "gesture" ? "gesture pointer active" : "voice pointer off"}
            </Chip>
            <Button variant={pointer.enabled ? "ghost" : "primary"} size="sm" onClick={() => void toggleVoicePointer(true)}>
              <MousePointer2 size={13} /> {pointer.enabled ? "Disable voice pointer" : "Activate voice pointer"}
            </Button>
          </div>
        </Card>

        <Card>
          <div className="card-title"><Bot size={15} color="var(--teal)" /> AI model (optional)</div>
          <div className="card-sub">Local Ollama, a local llama.cpp server, or any OpenAI-compatible model. Without a model Victor says so and never invents an answer.</div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="provider">Provider</label>
            <select
              id="provider"
              className="select"
              value={provider}
              onChange={(e) => {
                setProvider(e.target.value);
                void save({ llmProvider: e.target.value }, "Model provider saved.");
              }}
            >
              <option value="auto">Auto (local first)</option>
              <option value="ollama">Local Ollama</option>
              <option value="llamacpp">Local llama.cpp server</option>
              <option value="openai">OpenAI-compatible</option>
            </select>
          </div>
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
          {llmInfo && (
            <div className="hint" style={{ marginTop: 12 }}>
              {llmInfo.local?.ollama?.available
                ? `Ollama is running with ${llmInfo.local.ollama.models.length} model${llmInfo.local.ollama.models.length === 1 ? "" : "s"}.`
                : "Ollama is not running on 127.0.0.1:11434."}{" "}
              {llmInfo.local?.llamacpp?.available ? "The llama.cpp server is running." : "The llama.cpp server is not running."}{" "}
              This PC has {llmInfo.capabilities.totalMemGB} GB of RAM. Suggested local model: {llmInfo.capabilities.recommended}. For Ollama, run: ollama pull {llmInfo.capabilities.recommended}
            </div>
          )}
          {(llmInfo?.manager || modelHealth) && (
            <div className="hint" style={{ marginTop: 10 }}>
              Model manager: {(modelHealth?.manager?.state || llmInfo?.manager?.state) === "ready"
                ? `ready with ${modelHealth?.manager?.installed?.length ?? llmInfo?.manager?.installed?.length ?? 0} installed model(s).`
                : (modelHealth?.manager?.state || llmInfo?.manager?.state) === "model-missing"
                  ? `“${modelHealth?.manager?.wantedModel || llmInfo?.manager?.wantedModel}” is not installed. Installed: ${(modelHealth?.manager?.installed || llmInfo?.manager?.installed || []).join(", ") || "none"}. Commands, files and web research still work.`
                  : (modelHealth?.manager?.state || llmInfo?.manager?.state) === "no-models"
                    ? "Ollama is running but has no models. Run: ollama pull llama3.2:3b"
                    : "Ollama is not running. Start it, then warm the model. Victor still runs commands, files and web research without it."}
              {(modelHealth?.manager?.fallback || llmInfo?.manager?.fallback) ? ` Fallback model: ${modelHealth?.manager?.fallback || llmInfo?.manager?.fallback}.` : ""}
            </div>
          )}
          <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: "wrap" }}>
            <Button variant="primary" size="sm" onClick={() => void warmup()} loading={warming}>
              Warm up model now
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void refreshModel()}>
              Refresh model status
            </Button>
          </div>
          {warmMsg && <div className="hint" style={{ marginTop: 8 }}>{warmMsg}</div>}
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="keepalive">Keep model loaded (keep_alive)</label>
            <input id="keepalive" className="input" placeholder="5m, 30m or -1" value={keepAlive} onChange={(e) => setKeepAlive(e.target.value)} onBlur={() => save({ llmKeepAlive: keepAlive.trim() || "5m" }, "Keep-alive saved.")} />
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label htmlFor="fallback">Fallback model (optional, already installed)</label>
            <input id="fallback" className="input" placeholder="For example llama3.2:1b" value={fallbackModel} onChange={(e) => setFallbackModel(e.target.value)} onBlur={() => save({ llmFallbackModel: fallbackModel.trim() }, "Fallback model saved.")} />
          </div>
        </Card>

        <Card>
          <div className="card-title"><Globe size={15} color="var(--teal)" /> Web research</div>
          <div className="card-sub">Search uses DuckDuckGo and Wikipedia by default, and reads the top pages. Add your own SearXNG address for structured results. Research works without an AI model.</div>
          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="searx">SearXNG address (optional)</label>
            <input id="searx" className={`input ${!searx.trim() || /^https?:\/\//.test(searx.trim()) ? "valid" : ""}`} placeholder="http://127.0.0.1:8888" value={searx} onChange={(e) => setSearx(e.target.value)} onBlur={() => save({ webSearxngUrl: searx.trim() }, searx.trim() ? "SearXNG address saved." : "SearXNG address removed.")} />
          </div>
        </Card>

        <Card>
          <div className="card-title"><FolderOpen size={15} color="var(--orange)" /> File access</div>
          <div className="card-sub">Victor searches Desktop, Documents, Downloads, Pictures, Videos and Music, plus the folders and drives you approve here. Windows internals and credential stores stay closed.</div>
          <div className="hint" style={{ marginTop: 10 }}>
            {filesInfo?.ok
              ? `Indexed ${filesInfo.files} file(s), ${filesInfo.contentIndexed} with text content${filesInfo.builtAt ? ` · updated ${new Date(filesInfo.builtAt).toLocaleString()}` : ""}${filesInfo.building ? " · refreshing…" : ""}`
              : "File index status is not available in this window."}
          </div>
          <div className="list" style={{ marginTop: 10 }}>
            {(filesInfo?.roots || []).map((root) => (
              <div key={root.path} className="list-row">
                <div className="grow">
                  <div className="title">{root.name}</div>
                  <div className="sub">{root.path}</div>
                </div>
                <Chip tone={root.kind === "approved" ? "teal" : undefined}>{root.kind}</Chip>
                {root.kind === "approved" && (
                  <button className="icon-btn" title="Remove this folder" onClick={() => void removeFolder(root.path)}>
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: "wrap" }}>
            <Button variant="primary" size="sm" onClick={() => void pickFolder()}>
              <FolderOpen size={14} /> Approve a folder
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void rebuildIndex()} loading={indexing}>
              Rebuild file index
            </Button>
          </div>
          {drives.filter((d) => d.ready && d.type !== "optical").length > 0 && (
            <div className="list" style={{ marginTop: 12 }}>
              {drives.filter((d) => d.ready && d.type !== "optical").map((drive) => (
                <div key={drive.path} className="list-row">
                  <div className="grow">
                    <div className="title"><HardDrive size={12} /> {drive.name} {drive.label ? `· ${drive.label}` : ""}</div>
                    <div className="sub">{drive.type} · {Math.round((drive.free || 0) / 1024 ** 3)} GB free of {Math.round((drive.size || 0) / 1024 ** 3)} GB</div>
                  </div>
                  {drive.approved ? (
                    <Chip tone="teal">approved</Chip>
                  ) : (
                    <Button variant="ghost" size="sm" onClick={() => void approveDrive(drive.path)}>Approve drive</Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <div className="card-title"><Users size={15} color="var(--violet)" /> WhatsApp contacts</div>
          <div className="card-sub">Contacts are stored only on this PC. Victor uses them to open the exact chat and to prepare a draft for your approval. A phone number needs the country code.</div>
          <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            <input className="input" style={{ maxWidth: 200 }} placeholder="Name" value={contactName} onChange={(e) => setContactName(e.target.value)} />
            <input className="input" style={{ maxWidth: 220 }} placeholder="Phone, e.g. 919876543210" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
            <Button variant="primary" size="sm" onClick={() => void addContact()} disabled={!contactName.trim() || !contactPhone.trim()}>
              Add contact
            </Button>
          </div>
          <div className="list" style={{ marginTop: 10 }}>
            {contacts.length ? (
              contacts.map((contact) => (
                <div key={contact.id} className="list-row">
                  <div className="grow">
                    <div className="title">{contact.name}</div>
                    <div className="sub">+{contact.phone}</div>
                  </div>
                  <button className="icon-btn" title="Remove contact" onClick={() => void removeContact(contact.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            ) : (
              <div className="hint">No contacts saved yet.</div>
            )}
          </div>
        </Card>

        <Card>
          <div className="card-title"><Cpu size={15} color="var(--orange)" /> Windows background</div>
          <div className="card-sub">Always Listening and Keep running in the tray are separate. The wake word needs both. Ctrl+Alt+M mutes the microphone. Ctrl+Alt+X stops gestures and the mouse.</div>
          <div className="row" style={{ marginTop: 14 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Start with Windows</div>
              <div className="hint">Dr Doom opens when you sign in to Windows.</div>
            </div>
            <div className="spacer" />
            <Switch label="Start with Windows" on={!!bg?.startWithWindows} onChange={(v) => void setBackground({ startWithWindows: v })} />
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700 }}>Keep running in the tray</div>
              <div className="hint">The close button hides the window. Use the tray menu to quit fully. When this is off, closing the window stops the wake word.</div>
            </div>
            <div className="spacer" />
            <Switch label="Keep running in the tray" on={bg ? bg.closeToTray : true} onChange={(v) => void setBackground({ closeToTray: v })} />
          </div>
          {bg && !bg.closeToTray && prefs.alwaysListening && (
            <div className="hint" style={{ marginTop: 10, color: "#C2610F" }}>
              The wake word stops when you close the window. Turn on Keep running in the tray to keep listening.
            </div>
          )}
          {bg && bg.wakeWordAfterClose && (
            <div className="hint" style={{ marginTop: 10 }}>
              Victor keeps the microphone and the wake word ready after the window closes.
            </div>
          )}
          <div className="row" style={{ marginTop: 14, gap: 6 }}>
            <Chip tone="orange"><Radio size={12} /> Wake word: Hey Victor</Chip>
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
