import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Languages,
  Mic,
  MicOff,
  MousePointer2,
  Play,
  Radio,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  Volume2,
} from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader, Switch } from "../components/UI";
import { bridge } from "../lib/bridge";
import {
  listMicrophones,
  runMicTest,
  snapshot as micNow,
  subscribeMicStatus,
  type MicDevice,
  type MicManagerSnapshot,
  type MicSettings,
} from "../lib/audio/micManager";
import { runWakeTest } from "../lib/wakeTest";
import {
  runVoicePointerAction,
  setVoicePointerSettings,
  snapshot as pointerNow,
  subscribeVoicePointer,
  toggleVoicePointer,
  type VoicePointerSnapshot,
} from "../lib/voicePointer";
import { recordVoiceSample, type VoiceSample } from "../lib/audio/voiceProfile";
import type { VadMetrics } from "../lib/audio/vadCore.mjs";
import { subscribeTelemetry, telemetrySnapshot, type VoiceTelemetry } from "../lib/audio/telemetry";
import { languageCode, startDictation } from "../lib/voice";
import type { AudioStatus } from "../lib/types";

const LANGUAGES = [
  "English",
  "Hindi",
  "Telugu",
  "Tamil",
  "Marathi",
  "Bengali",
  "Gujarati",
  "Kannada",
  "Malayalam",
  "Punjabi",
  "Urdu",
  "Spanish",
  "French",
  "German",
];

const DECISION_TEXT: Record<string, { label: string; tone: "teal" | "sun" | "coral" }> = {
  match: { label: "Matches your voice profile", tone: "teal" },
  uncertain: { label: "Not sure it is you", tone: "sun" },
  none: { label: "Does not match your voice profile", tone: "coral" },
  skipped: { label: "Voice profile is off or not enrolled", tone: "sun" },
};

function EngineRow({ name, ok, detail }: { name: string; ok?: boolean; detail: string }) {
  return (
    <div className="check-row">
      <div>
        <strong style={{ fontSize: 13 }}>{name}</strong>
        <div className="hint">{detail}</div>
      </div>
      <Chip tone={ok ? "teal" : "coral"}>{ok ? "ready" : "not ready"}</Chip>
    </div>
  );
}

function Metric({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div style={{ padding: "10px 12px", border: "1px solid var(--line, #e6e8ee)", borderRadius: 12 }}>
      <div className="hint" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.06em" }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2 }}>{value}</div>
      {note && <div className="hint" style={{ fontSize: 11 }}>{note}</div>}
    </div>
  );
}

export function Voice() {
  const { data, savePrefs, toast, notify } = useApp();
  const prefs = data?.profile?.prefs;
  const [mic, setMic] = useState<MicManagerSnapshot>(micNow());
  const [pointer, setPointer] = useState<VoicePointerSnapshot>(pointerNow());
  const [testingWake, setTestingWake] = useState(false);
  const [wakeResult, setWakeResult] = useState("");
  const [testingEleven, setTestingEleven] = useState(false);
  const [elevenResult, setElevenResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [status, setStatus] = useState<AudioStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [testing, setTesting] = useState(false);
  const [metrics, setMetrics] = useState<VadMetrics | null>(null);
  const [micSettings, setMicSettings] = useState<MicSettings | null>(null);
  const [testSummary, setTestSummary] = useState<{ speechMs: number; totalMs: number; speechRatio: number; noiseFloorDb: number | null; speechSnrDb: number } | null>(null);
  const [samples, setSamples] = useState<VoiceSample[]>([]);
  const [recordingSample, setRecordingSample] = useState(false);
  const [saving, setSaving] = useState(false);
  const [enrollMsg, setEnrollMsg] = useState("");
  const [testingSpeech, setTestingSpeech] = useState(false);
  const [manualTranscript, setManualTranscript] = useState("");
  const [lastTranscribeMs, setLastTranscribeMs] = useState<number | null>(null);
  const [telemetry, setTelemetry] = useState<VoiceTelemetry>(telemetrySnapshot());

  const loadStatus = useCallback(async () => {
    try {
      const res = await bridge().audioStatus?.();
      if (res?.ok) {
        setStatus(res);
        setStatusError("");
      } else {
        setStatusError(res?.error || "Audio engines are not available in this window.");
      }
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Audio engines did not answer.");
    }
    try {
      setDevices((await listMicrophones()).filter((d) => !!d.deviceId));
    } catch {
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    const offTelemetry = subscribeTelemetry(setTelemetry);
    const offMic = subscribeMicStatus((snap) => {
      setMic(snap);
      if (snap.devices.length) setDevices(snap.devices);
    });
    const offPointer = subscribeVoicePointer(setPointer);
    return () => {
      offTelemetry();
      offMic();
      offPointer();
    };
  }, [loadStatus]);

  const microphoneActive = testing || recordingSample || testingSpeech;

  const save = async (patch: Record<string, unknown>, message?: string) => {
    await savePrefs(patch);
    if (message) toast(message, "ok");
  };

  const testMic = async () => {
    if (testing) return;
    setTesting(true);
    setMetrics(null);
    setMicSettings(null);
    setTestSummary(null);
    const res = await runMicTest(
      5000,
      (m, s) => {
        setMetrics(m);
        setMicSettings(s);
      },
      {
        deviceId: prefs?.audioInputId || undefined,
        noiseSuppression: prefs?.noiseSuppression !== false,
      },
    );
    setTesting(false);
    // After permission is granted, enumerateDevices returns real names.
    try {
      setDevices((await listMicrophones()).filter((d) => !!d.deviceId));
    } catch {
      /* ignore */
    }
    if (!res.ok) {
      const message = res.error || "The microphone test failed.";
      const isMicProblem = /microphone|plug one in|permission|busy|in use|disconnected/i.test(message);
      if (isMicProblem) notify("microphone-test-failed", message, "error", { sticky: true });
      else toast(message, "error");
      return;
    }
    setMicSettings(res.settings || null);
    setTestSummary(res.summary || null);
    setMetrics(res.metrics || null);
    toast("Microphone test finished. The values come from live audio.", "ok");
  };

  const recordSample = async () => {
    if (recordingSample || samples.length >= 3) return;
    setRecordingSample(true);
    setEnrollMsg("");
    const res = await recordVoiceSample({
      deviceId: prefs?.audioInputId || undefined,
      noiseSuppression: prefs?.noiseSuppression !== false,
    });
    setRecordingSample(false);
    if (!res.ok || !res.sample) {
      setEnrollMsg(res.error || "The voice sample failed.");
      toast(res.error || "The voice sample failed.", "error");
      return;
    }
    const next = [...samples, res.sample];
    setSamples(next);
    toast(`Voice sample ${next.length} recorded.`, "ok");
  };

  const saveProfile = async () => {
    if (samples.length < 2 || saving) return;
    setSaving(true);
    setEnrollMsg("");
    try {
      const res = await bridge().speakerEnroll?.({
        samples: samples.map((s) => s.audio),
        sampleRate: 16000,
      });
      if (res?.ok) {
        setSamples([]);
        setEnrollMsg(`Voice profile saved from ${res.samples} samples (consistency ${res.consistency}).`);
        toast("Voice profile saved on this PC.", "ok");
        await loadStatus();
      } else {
        const message = res?.error || "The voice profile was not saved.";
        setEnrollMsg(message);
        toast(message, "error");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "The voice profile was not saved.";
      setEnrollMsg(message);
      toast(message, "error");
    } finally {
      setSaving(false);
    }
  };

  const deleteProfile = async () => {
    if (!confirm("Delete your saved voice profile from this PC?")) return;
    try {
      const res = await bridge().speakerDelete?.();
      if (res?.ok) {
        setSamples([]);
        setEnrollMsg("Voice profile deleted.");
        toast("Voice profile deleted.", "warn");
        await loadStatus();
      } else {
        toast(res?.error || "The voice profile could not be deleted.", "error");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "The voice profile could not be deleted.", "error");
    }
  };

  const testSpeech = async () => {
    if (testingSpeech) return;
    setTestingSpeech(true);
    setManualTranscript("");
    const started = await startDictation(
      {
        onState: (state) => {
          if (state !== "recording" && state !== "processing") setTestingSpeech(false);
        },
        onFinal: async (text) => {
          setTestingSpeech(false);
          setManualTranscript(text);
          setLastTranscribeMs(null);
          try {
            const st = await bridge().speechStatus?.();
            if (st && typeof st.lastMs === "number") setLastTranscribeMs(st.lastMs);
          } catch {
            /* ignore */
          }
        },
        onError: (message) => {
          setTestingSpeech(false);
          toast(message, "error");
        },
      },
      languageCode(prefs?.language),
    );
    if (!started) setTestingSpeech(false);
  };

  const disableAlwaysListening = () => {
    void save({ alwaysListening: false }, "Always-listening is off. Microphone capture stopped.");
    window.dispatchEvent(new CustomEvent("victor:stop-listening"));
  };

  const testWake = async () => {
    if (testingWake) return;
    if (prefs?.alwaysListening) {
      toast("Turn off Always Listening in this window before the wake-word test.", "warn");
      return;
    }
    setTestingWake(true);
    setWakeResult("");
    try {
      const res = await runWakeTest({
        sensitivity: prefs?.wakeSensitivity ?? 0.6,
        onStatus: (text) => setWakeResult(text),
      });
      if (res.detected) {
        const msg = `Wake word “${res.keyword || "Victor"}” detected on the first clear attempt in ${res.ms ?? 0} ms.`;
        setWakeResult(msg);
        toast(msg, "ok");
      } else {
        const msg = res.error || "Wake word not detected.";
        setWakeResult(msg);
        toast(msg, "error");
      }
    } finally {
      setTestingWake(false);
    }
  };

  const testElevenLabs = async () => {
    if (testingEleven) return;
    setTestingEleven(true);
    setElevenResult(null);
    try {
      const st = await bridge().elevenStatus?.({
        testSpeech: true,
        voiceId: prefs?.voiceId,
        model: prefs?.ttsModel || "eleven_multilingual_v2",
      });
      if (!st) {
        const message = "ElevenLabs status is not available in this window.";
        setElevenResult({ ok: false, message });
        return;
      }
      const message = st.ok ? st.message || "ElevenLabs connected and test speech arrived." : st.message || st.error || "ElevenLabs is not available.";
      setElevenResult({ ok: !!st.ok, message });
      toast(message, st.ok ? "ok" : "error");
    } catch (err) {
      const message = err instanceof Error ? err.message : "The ElevenLabs test failed.";
      setElevenResult({ ok: false, message });
      toast(message, "error");
    } finally {
      setTestingEleven(false);
    }
  };

  const micLabel = (() => {
    if (mic.status === "ready") return `Microphone connected: ${mic.deviceLabel || mic.settings?.label || "selected input"}`;
    if (mic.status === "starting") return "Microphone starting…";
    if (["unavailable", "denied", "busy", "disconnected", "unsupported"].includes(mic.status)) return "Microphone disconnected";
    if (mic.devices.length > 0) return "Microphone available (not open)";
    return "No microphone found";
  })();
  const micReady = mic.status === "ready" || mic.devices.length > 0;

  const sensitivity = prefs?.speakerSensitivity ?? 0.5;
  const matchThreshold = (0.64 - 0.28 * sensitivity).toFixed(2);
  const speakerDecision = telemetry.speaker ? DECISION_TEXT[telemetry.speaker.decision] || DECISION_TEXT.skipped : null;
  const transcript = telemetry.transcript || manualTranscript;
  const devicesWithDefault = useMemo(() => {
    const rows = devices.filter((d) => d.deviceId);
    return rows;
  }, [devices]);

  if (!prefs) return null;

  return (
    <>
      <PageHeader
        eyebrow="Victor Voice Center"
        title="Listening for your voice"
        lead="Voice activity, noise suppression and voice focus run on this PC. Every number on this page comes from real audio, the local models or the saved voice profile."
        actions={
          <div className="row wrap" style={{ gap: 8 }}>
            <Chip tone={micReady ? "teal" : "coral"}>{micLabel}</Chip>
            <Chip tone={microphoneActive ? "coral" : ""}>{microphoneActive ? "Microphone active" : "Microphone idle"}</Chip>
            <Button variant="soft" size="sm" onClick={() => void loadStatus()}>
              <RotateCcw size={13} /> Check engines
            </Button>
          </div>
        }
      />

      {statusError && (
        <Card style={{ marginBottom: 18 }}>
          <div className="row">
            <AlertTriangle size={15} color="var(--coral)" />
            <span>{statusError}</span>
          </div>
        </Card>
      )}

      <div className="grid" style={{ gridTemplateColumns: "1.25fr 1fr", gap: 18 }}>
        <Card accent="violet">
          <div className="row">
            <div>
              <div className="card-title">
                <Mic size={15} color="var(--violet)" /> Microphone and live audio
              </div>
              <div className="card-sub">Pick the microphone, test it, and read live levels. Audio is never saved or uploaded.</div>
            </div>
            <div className="spacer" />
            {microphoneActive && <Chip tone="coral">active</Chip>}
          </div>

          <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="voice-mic">Microphone</label>
            <select
              id="voice-mic"
              className="select"
              value={prefs.audioInputId || ""}
              onChange={(e) => void save({ audioInputId: e.target.value }, "Microphone saved.")}
            >
              <option value="">Windows default microphone</option>
              {devicesWithDefault.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
            <span className="hint">
              {devicesWithDefault.some((d) => !/^Microphone \d+$/.test(d.label))
                ? "The list shows real microphone names from Windows."
                : "Press Test microphone once to allow access and show microphone names."}
            </span>
          </div>

          <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: "wrap" }}>
            <Button variant="ai" size="sm" onClick={() => void testMic()} loading={testing}>
              <Play size={13} /> {testing ? "Measuring for 5 seconds…" : "Test microphone"}
            </Button>
            <Button variant="soft" size="sm" onClick={() => void testWake()} loading={testingWake}>
              <Radio size={13} /> {testingWake ? "Say “Victor” now…" : "Test wake word"}
            </Button>
            <Button variant="soft" size="sm" onClick={() => void testSpeech()} loading={testingSpeech}>
              <Mic size={13} /> {testingSpeech ? "Listening… speak now" : "Test speech recognition"}
            </Button>
            {testingSpeech && (
              <Button variant="ghost" size="sm" onClick={() => setTestingSpeech(false)}>
                <MicOff size={13} /> Stop
              </Button>
            )}
          </div>

          {(wakeResult || elevenResult) && (
            <div className="hint" style={{ marginTop: 10, color: (elevenResult && !elevenResult.ok) ? "var(--coral)" : "var(--teal)" }}>
              {wakeResult && <div>{wakeResult}</div>}
              {elevenResult && <div>{elevenResult.message}</div>}
            </div>
          )}

          <div style={{ marginTop: 14 }}>
            <div className="row" style={{ marginBottom: 8 }}>
              <strong style={{ fontSize: 13 }}>Live audio diagnostics</strong>
              <div className="spacer" />
              <Chip tone={testing ? "coral" : ""}>{testing ? "Live" : metrics ? "Last test" : "Not measured yet"}</Chip>
            </div>
            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(128px, 1fr))", gap: 10 }}>
              <Metric label="Microphone level" value={metrics ? `${metrics.rmsDb.toFixed(1)} dB` : "—"} />
              <Metric label="Noise floor" value={metrics ? `${metrics.noiseFloorDb.toFixed(1)} dB` : "—"} note="learned from the room" />
              <Metric label="Signal to noise" value={metrics ? `${metrics.snrDb.toFixed(1)} dB` : "—"} />
              <Metric label="Speech confidence" value={metrics ? `${Math.round(metrics.probability * 100)}%` : "—"} note="adaptive VAD" />
              <Metric label="Voice activity" value={metrics ? (metrics.speech ? "Speech" : "Silence") : "—"} />
              <Metric label="Noise suppression" value={micSettings ? (micSettings.noiseSuppression ? "Active" : "Off") : "—"} note={micSettings ? "browser track setting" : undefined} />
            </div>
            {testSummary && (
              <div className="hint" style={{ marginTop: 8 }}>
                Last 5 second test: {testSummary.speechMs} ms of speech in {testSummary.totalMs} ms
                {testSummary.speechRatio !== undefined ? ` (${Math.round(testSummary.speechRatio * 100)}%)` : ""}. Speech SNR{" "}
                {testSummary.speechSnrDb.toFixed(1)} dB.
              </div>
            )}
            {micSettings && (
              <div className="hint" style={{ marginTop: 8 }}>
                Input: {micSettings.label}
                {micSettings.deviceFallback ? " (chosen microphone was missing, default used)" : ""} · {micSettings.sampleRate} Hz ·{" "}
                {micSettings.channelCount} channel{micSettings.channelCount === 1 ? "" : "s"} · echo cancellation{" "}
                {micSettings.echoCancellation ? "on" : "off"} · noise suppression requested{" "}
                {micSettings.requestedNoiseSuppression ? "on" : "off"} · capture path{" "}
                {micSettings.path === "worklet" ? "AudioWorklet" : "ScriptProcessor fallback"}.
                {micSettings.fallbackReason ? ` Fallback reason: ${micSettings.fallbackReason}` : ""}
              </div>
            )}
            {metrics?.voiced === false && metrics.probability > 0.2 && (
              <div className="hint" style={{ marginTop: 6, color: "var(--coral)" }}>
                This sound is loud but it does not look like a human voice, so Victor will not treat it as a command.
              </div>
            )}
          </div>

          <div style={{ marginTop: 16 }}>
            <div className="row">
              <strong style={{ fontSize: 13 }}>Recognised speech</strong>
              <div className="spacer" />
              <Chip tone={telemetry.transcript ? "teal" : ""}>{telemetry.transcript ? "measured" : "nothing yet"}</Chip>
            </div>
            <div className="hint" style={{ marginTop: 6 }}>
              {transcript || "Speak through Test speech recognition or say “Victor”. The verified transcript appears here."}
            </div>
            {lastTranscribeMs !== null && <div className="hint">Last transcription: {lastTranscribeMs} ms on this PC.</div>}
          </div>
        </Card>

        <Card>
          <div className="card-title">
            <Sparkles size={15} color="var(--orange)" /> Local engines
          </div>
          <div className="card-sub">Status comes from the real files and loaded engines on this PC.</div>
          <div className="check-list" style={{ marginTop: 8 }}>
            <EngineRow
              name="Speech recognition (speech to text)"
              ok={status?.stt?.ok}
              detail={status?.stt?.ok ? `${status.stt.model || "Whisper"} · ${status.stt.loaded ? "loaded" : "loads on first use"}` : status?.stt?.error || "not ready"}
            />
            <EngineRow
              name="Voice activity detection · Silero VAD"
              ok={status?.vad?.ok}
              detail={status?.vad?.ok ? `${status.vad.engine} · ${status.vad.model}` : status?.vad?.error || "not ready"}
            />
            <EngineRow
              name="Noise suppression · GTCRN"
              ok={status?.denoise?.ok}
              detail={status?.denoise?.ok ? `${status.denoise.engine} · ${status.denoise.model}` : status?.denoise?.error || "not ready"}
            />
            <EngineRow
              name="Speaker recognition · WeSpeaker CAM++"
              ok={status?.speaker?.ok}
              detail={
                status?.speaker?.ok
                  ? `${status.speaker.model} · ${status.speaker.enrolled ? "voice profile enrolled" : "no voice profile yet"}`
                  : status?.speaker?.error || "not ready"
              }
            />
            <EngineRow
              name="Wake word · sherpa-onnx keyword spotting"
              ok={status?.wake?.ok}
              detail={status?.wake?.ok ? `${status.wake.engine} · “${status.wake.wakeWord || "VICTOR"}”` : status?.wake?.error || "not ready"}
            />
          </div>

          <div style={{ marginTop: 14 }}>
            <div className="row">
              <strong style={{ fontSize: 13 }}>Last speaker check</strong>
              <div className="spacer" />
              {speakerDecision ? <Chip tone={speakerDecision.tone}>{speakerDecision.label}</Chip> : <Chip>Not measured yet</Chip>}
            </div>
            <div className="hint" style={{ marginTop: 4 }}>
              {telemetry.speaker
                ? `Score ${telemetry.speaker.score !== null ? telemetry.speaker.score.toFixed(2) : "n/a"} · measured ${new Date(telemetry.speaker.at).toLocaleTimeString()}${telemetry.speaker.reason ? ` · reason: ${telemetry.speaker.reason}` : ""}`
                : "Enroll your voice, then say a command. The real similarity score shows here."}
            </div>
          </div>
        </Card>

        <Card accent="green">
          <div className="card-title">
            <UserCheck size={15} color="var(--green)" /> Recognise my voice
          </div>
          <div className="card-sub">
            Record three short sentences from your normal position. Victor builds one local voice vector and uses it to ignore other speakers. This is a quality check, not a password. Sensitive actions still need approval in the app.
          </div>

          <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: "wrap" }}>
            <Chip tone={status?.speaker?.enrolled ? "teal" : "sun"}>
              {status?.speaker?.enrolled ? "voice profile saved" : "no voice profile"}
            </Chip>
            {status?.speaker?.enrolled && (
              <span className="hint">
                {status.speaker.samples || 0} samples · saved{" "}
                {status.speaker.updatedAt ? new Date(status.speaker.updatedAt).toLocaleString() : "on this PC"}
                {status.speaker.encrypted ? " · encrypted with Windows" : " · local file"}
              </span>
            )}
          </div>

          <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: "wrap" }}>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void recordSample()}
              loading={recordingSample}
              disabled={samples.length >= 3}
            >
              <Mic size={13} />
              {recordingSample
                ? "Listening… say one sentence"
                : samples.length >= 3
                  ? "Three samples ready"
                  : `Record sample ${samples.length + 1} of 3`}
            </Button>
            {samples.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setSamples([])}>
                Clear samples
              </Button>
            )}
            <Button variant="ai" size="sm" onClick={() => void saveProfile()} loading={saving} disabled={samples.length < 2}>
              <CheckCircle2 size={13} /> Save voice profile
            </Button>
            {status?.speaker?.enrolled && (
              <Button variant="danger" size="sm" onClick={() => void deleteProfile()}>
                <Trash2 size={13} /> Delete voice profile
              </Button>
            )}
          </div>

          {samples.length > 0 && (
            <div className="check-list" style={{ marginTop: 10 }}>
              {samples.map((sample, index) => (
                <div key={index} className="check-row">
                  <span>Sample {index + 1} · {Math.round(sample.speechMs / 100) / 10} s of speech</span>
                  <span className="hint">
                    SNR {sample.snrDb.toFixed(1)} dB{sample.clipping ? " · clipped" : ""}
                  </span>
                </div>
              ))}
            </div>
          )}
          {samples.length === 3 && <div className="hint" style={{ marginTop: 8 }}>All three samples are ready. Press Save voice profile.</div>}
          {enrollMsg && (
            <div className={`console-result ${enrollMsg.toLowerCase().includes("deleted") || enrollMsg.toLowerCase().includes("saved") ? "ok" : "fail"}`} style={{ marginTop: 10 }}>
              {enrollMsg.toLowerCase().includes("deleted") || enrollMsg.toLowerCase().includes("saved") ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
              <span>{enrollMsg}</span>
            </div>
          )}
          <div className="hint" style={{ marginTop: 10 }}>
            The voice profile stores one vector, not your recordings. Samples stay in memory until you press Save. Delete removes the profile file.
          </div>
        </Card>

        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <Card>
            <div className="card-title">
              <ShieldCheck size={15} color="var(--orange)" /> Voice focus and processing
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>Noise suppression</div>
                <div className="hint">Cleans captured audio with the local GTCRN model before recognition. If it is off, raw audio goes to Whisper.</div>
              </div>
              <div className="spacer" />
              <Switch
                label="Noise suppression"
                on={prefs.noiseSuppression !== false}
                onChange={(v) => void save({ noiseSuppression: v }, v ? "Noise suppression on." : "Noise suppression off.")}
              />
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>Voice focus</div>
                <div className="hint">When a voice profile exists, speech from another voice or an unsure match is not used for commands. Wake words from that voice are ignored too.</div>
              </div>
              <div className="spacer" />
              <Switch
                label="Voice focus"
                on={prefs.speakerRecognition !== false}
                onChange={(v) => void save({ speakerRecognition: v }, v ? "Voice focus on." : "Voice focus off. Every voice is accepted.")}
              />
            </div>
            <div className="field" style={{ marginTop: 14 }}>
              <label htmlFor="voice-sens">
                Speaker match sensitivity · {sensitivity.toFixed(2)} (match at score {matchThreshold})
              </label>
              <input
                id="voice-sens"
                type="range"
                min={0.2}
                max={0.95}
                step={0.05}
                value={sensitivity}
                disabled={!status?.speaker?.enrolled}
                onChange={(e) => void save({ speakerSensitivity: Number(e.target.value) })}
                style={{ accentColor: "var(--orange)" }}
              />
              <span className="hint">
                Higher accepts a wider match. Your own normal speech should score above the match value. Lower it if Victor rejects you; raise it if other voices pass.
              </span>
            </div>
          </Card>

          <Card accent="orange">
            <div className="row">
              <div>
                <div className="card-title">
                  <MousePointer2 size={15} color="var(--orange)" /> Voice pointer
                </div>
                <div className="card-sub">Independent from the hand-gesture pointer. Move, click, scroll and drag with your voice. The input arbiter keeps both controllers from fighting over the mouse.</div>
              </div>
              <div className="spacer" />
              <Chip tone={pointer.enabled ? "teal" : pointer.activeController === "gesture" ? "orange" : ""}>
                {pointer.enabled ? (pointer.moving ? "voice pointer moving" : "voice pointer on") : pointer.activeController === "gesture" ? "gesture pointer active" : "voice pointer off"}
              </Chip>
            </div>
            <div className="hint" style={{ marginTop: 8 }}>
              Controller in control: {pointer.activeController === "none" ? "none" : pointer.activeController === "voice" ? "voice pointer" : "hand gesture pointer"}.
              {pointer.error ? ` ${pointer.error}` : ""}
            </div>
            <div className="row" style={{ marginTop: 10, gap: 8, flexWrap: "wrap" }}>
              <Button variant={pointer.enabled ? "ghost" : "primary"} size="sm" onClick={() => void toggleVoicePointer(true)}>
                <MousePointer2 size={13} /> {pointer.enabled ? "Disable voice pointer" : "Activate voice pointer"}
              </Button>
              <Button variant="soft" size="sm" disabled={!pointer.enabled} onClick={() => void runVoicePointerAction({ type: "move", direction: "up" }, false)}>
                Move up
              </Button>
              <Button variant="soft" size="sm" disabled={!pointer.enabled} onClick={() => void runVoicePointerAction({ type: "move", direction: "down" }, false)}>
                Move down
              </Button>
              <Button variant="soft" size="sm" disabled={!pointer.enabled} onClick={() => void runVoicePointerAction({ type: "move", direction: "left" }, false)}>
                Move left
              </Button>
              <Button variant="soft" size="sm" disabled={!pointer.enabled} onClick={() => void runVoicePointerAction({ type: "move", direction: "right" }, false)}>
                Move right
              </Button>
              <Button variant="ghost" size="sm" disabled={!pointer.enabled} onClick={() => void runVoicePointerAction({ type: "stop" }, false)}>
                Stop pointer
              </Button>
            </div>
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="vp-speed">Pointer speed · {pointer.speed.toFixed(2)}×</label>
              <input
                id="vp-speed"
                type="range"
                min={0.25}
                max={3}
                step={0.05}
                value={pointer.speed}
                onChange={(e) => setVoicePointerSettings({ speed: Number(e.target.value) })}
                style={{ accentColor: "var(--orange)" }}
              />
            </div>
            <div className="field" style={{ marginTop: 10 }}>
              <label htmlFor="vp-step">Move distance · {pointer.stepPx} px</label>
              <input
                id="vp-step"
                type="range"
                min={20}
                max={600}
                step={10}
                value={pointer.stepPx}
                onChange={(e) => setVoicePointerSettings({ stepPx: Number(e.target.value) })}
                style={{ accentColor: "var(--orange)" }}
              />
            </div>
            <div className="field" style={{ marginTop: 10 }}>
              <label htmlFor="vp-smooth">Smooth move time · {pointer.smoothMs} ms</label>
              <input
                id="vp-smooth"
                type="range"
                min={60}
                max={800}
                step={20}
                value={pointer.smoothMs}
                onChange={(e) => setVoicePointerSettings({ smoothMs: Number(e.target.value) })}
                style={{ accentColor: "var(--orange)" }}
              />
            </div>
            <div className="field" style={{ marginTop: 10 }}>
              <label htmlFor="vp-scroll">Scroll step · {pointer.scrollStep}</label>
              <input
                id="vp-scroll"
                type="range"
                min={40}
                max={400}
                step={20}
                value={pointer.scrollStep}
                onChange={(e) => setVoicePointerSettings({ scrollStep: Number(e.target.value) })}
                style={{ accentColor: "var(--orange)" }}
              />
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>Priority against gesture pointer</div>
                <div className="hint">When both controllers are on, this one gets the mouse first. Release and stop always pass.</div>
              </div>
              <div className="spacer" />
              <select
                className="select"
                style={{ width: 150 }}
                value={pointer.priority}
                onChange={(e) => setVoicePointerSettings({ priority: e.target.value === "gesture" ? "gesture" : "voice" })}
                aria-label="Pointer priority"
              >
                <option value="voice">Voice pointer first</option>
                <option value="gesture">Gesture pointer first</option>
              </select>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>Spoken on/off feedback</div>
                <div className="hint">Say “Voice pointer on” or “Voice pointer off” when the pointer changes.</div>
              </div>
              <div className="spacer" />
              <Switch label="Voice pointer feedback" on={pointer.feedback} onChange={(v) => setVoicePointerSettings({ feedback: v })} />
            </div>
            <div className="hint" style={{ marginTop: 10 }}>
              Voice commands: “Victor, activate voice pointer”, “move pointer up”, “click”, “double click”, “right click”, “scroll down”, “drag”, “release”, “stop pointer”, “increase pointer speed”, “disable voice pointer”.
            </div>
          </Card>

          <Card>
            <div className="card-title">
              <Languages size={15} color="var(--teal)" /> Speech and listening
            </div>
            <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: "wrap" }}>
              <Button variant="ai" size="sm" onClick={() => void testElevenLabs()} loading={testingEleven}>
                <Volume2 size={13} /> {testingEleven ? "Checking ElevenLabs…" : "Test ElevenLabs"}
              </Button>
              <Chip tone={prefs.voiceFallbackEnabled ? "sun" : ""}>{prefs.voiceFallbackEnabled ? "Windows fallback on" : "Windows fallback off"}</Chip>
            </div>
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="voice-lang">Speech recognition language</label>
              <select
                id="voice-lang"
                className="select"
                value={prefs.language || "English"}
                onChange={(e) => void save({ language: e.target.value }, "Speech language saved.")}
              >
                {LANGUAGES.map((lang) => (
                  <option key={lang} value={lang}>
                    {lang}
                  </option>
                ))}
              </select>
              <span className="hint">The spoken language is never translated. If the model does not know a word, Victor asks again.</span>
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>Always listen for “Victor”</div>
                <div className="hint">Local wake word with speaker focus. Ctrl+Alt+M mutes the microphone from any window.</div>
              </div>
              <div className="spacer" />
              <Switch
                label="Always listen"
                on={!!prefs.alwaysListening}
                onChange={(v) => {
                  void save({ alwaysListening: v }, v ? "Always-listening on." : "Always-listening off.");
                  window.dispatchEvent(new CustomEvent(v ? "victor:start-listening" : "victor:stop-listening"));
                }}
              />
            </div>
            {prefs.alwaysListening && (
              <div className="row" style={{ marginTop: 10 }}>
                <Button variant="ghost" size="sm" onClick={disableAlwaysListening}>
                  <Radio size={13} /> Disable always-listening
                </Button>
              </div>
            )}
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="wake-sensitivity">Wake-word sensitivity · {(prefs.wakeSensitivity ?? 0.6).toFixed(2)}</label>
              <input
                id="wake-sensitivity"
                type="range"
                min={0.2}
                max={0.95}
                step={0.05}
                value={prefs.wakeSensitivity ?? 0.6}
                onChange={(e) => void save({ wakeSensitivity: Number(e.target.value) })
                }
                style={{ accentColor: "var(--orange)" }}
              />
              <span className="hint">Adjustable sensitivity with debounce: one clear “Victor” activates, and one utterance never fires twice.</span>
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>Restore voice defaults</div>
                <div className="hint">Default microphone, noise suppression on, voice focus on, middle sensitivity.</div>
              </div>
              <div className="spacer" />
              <Button
                variant="soft"
                size="sm"
                onClick={() => {
                  void save(
                    { audioInputId: "", noiseSuppression: true, speakerRecognition: true, speakerSensitivity: 0.5 },
                    "Voice settings restored.",
                  );
                }}
              >
                <RotateCcw size={13} /> Defaults
              </Button>
            </div>
            <div className="hint" style={{ marginTop: 12 }}>
              <Volume2 size={12} /> Victor's own speech is played on the speakers and stopped when you speak. Echo cancellation keeps it out of the microphone.
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
