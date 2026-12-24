import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { bridge } from "../lib/bridge";
import { setSpeakDefaults, setTtsConnection, setVoiceInputConfig, speak, subscribeVoiceNotices } from "../lib/voice";
import { createNotificationManager } from "../lib/notifications.mjs";
import { micNoticeForMessage } from "../lib/audio/micCore.mjs";
import { configure as configureMic, initMicManager, subscribeMicNotices } from "../lib/audio/micManager";
import { disableVoicePointer, initVoicePointer, loadVoicePointerSettings } from "../lib/voicePointer";
import { DEFAULT_POINTER_SETTINGS } from "../lib/voicePointerCore.mjs";
import { cameraOn, captureFrame, setArmed, startCamera, stopCamera, toggleArmed } from "../lib/vision";
import { stopHandsFree } from "../lib/handsfree";
import type {
  AppData,
  ApprovalRequest,
  AutomationEntry,
  AutomationResult,
  DesktopAction,
  Page,
  Prefs,
  SkillInfo,
  SurveyAnswers,
  SystemCheck,
  Task,
} from "../lib/types";

export interface ChatMessage {
  id: string;
  role: "user" | "radha";
  text: string;
  ts: string;
  sources?: { title: string; url: string }[];
}

interface Toast {
  id: string;
  text: string;
  tone?: "ok" | "warn" | "error" | "info";
  sticky?: boolean;
}

interface AppContextValue {
  data: AppData | null;
  ready: boolean;
  page: Page;
  navigate: (page: Page) => void;
  setData: (data: AppData) => void;
  refresh: () => Promise<void>;
  savePrefs: (patch: Partial<Prefs>) => Promise<void>;
  saveSurvey: (survey: SurveyAnswers) => Promise<void>;
  signOut: () => Promise<void>;
  tasks: Task[];
  activeTask: Task | null;
  setActiveTaskId: (id: string | null) => void;
  draftInstruction: string;
  setDraftInstruction: (text: string) => void;
  toasts: Toast[];
  toast: (text: string, tone?: Toast["tone"]) => void;
  /** Raise one notification by id. The same id updates or stays as one row. */
  notify: (id: string, text: string, tone?: Toast["tone"], options?: { sticky?: boolean }) => void;
  /** Remove one notification after the problem is solved. */
  resolveNotice: (id: string) => void;
  /** The user closed the notification. */
  dismissToast: (id: string) => void;
  chat: ChatMessage[];
  addChat: (msg: Omit<ChatMessage, "id" | "ts">) => void;
  thinking: boolean;
  setThinking: (v: boolean) => void;
  /** Words that arrived while the model is still writing. */
  streamText: string;
  sendToRadha: (text: string) => Promise<string>;
  agentState: Record<string, string>;
  setAgentState: (agentId: string, state: string) => void;
  approval: { action: DesktopAction; label: string } | null;
  requestApproval: (action: DesktopAction, label: string) => void;
  resolveApproval: (approved: boolean) => Promise<void>;
  turnCamera: (on: boolean) => Promise<{ ok: boolean; error?: string }>;
  lookAtThis: (frame?: string) => Promise<void>;
  stopEverything: () => void;
  skills: SkillInfo[];
  systemCheck: SystemCheck | null;
  automation: AutomationEntry[];
  runAutomation: (text: string) => Promise<AutomationResult>;
  autoRequests: ApprovalRequest[];
  approveAuto: (id: string, word?: string) => Promise<void>;
  denyAuto: (id: string) => Promise<void>;
  refreshSystem: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<AppData | null>(null);
  const [ready, setReady] = useState(false);
  const [page, setPage] = useState<Page>("home");
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [draftInstruction, setDraftInstruction] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [thinking, setThinking] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [agentState, setAgentStateMap] = useState<Record<string, string>>({});
  const [approval, setApproval] = useState<{ action: DesktopAction; label: string } | null>(null);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [systemCheck, setSystemCheck] = useState<SystemCheck | null>(null);
  const [autoRequests, setAutoRequests] = useState<ApprovalRequest[]>([]);

  const notificationsRef = useRef(createNotificationManager());
  const syncToasts = useCallback(() => {
    setToasts(
      notificationsRef.current.list().map((n) => ({
        id: n.id,
        text: n.text,
        tone: n.tone as Toast["tone"],
        sticky: n.sticky,
      })),
    );
  }, []);

  /** Central notification manager: one row per id, updated in place. */
  const notify = useCallback(
    (id: string, text: string, tone: Toast["tone"] = "info", options: { sticky?: boolean } = {}) => {
      const clean = String(text || "")
        .replace(/^Microphone:\s*Microphone:\s*/i, "Microphone: ")
        .trim();
      if (!clean) return;
      const key = id || `toast:${clean.slice(0, 100)}`;
      const res = notificationsRef.current.raise({ id: key, text: clean, tone, sticky: !!options.sticky });
      syncToasts();
      const row = res.notification;
      // Warnings and errors stay longer. Sticky rows wait for the user or recovery.
      if (row && !row.sticky) {
        const stamp = row.updatedAt;
        const life = tone === "error" || tone === "warn" ? 8000 : 4200;
        window.setTimeout(() => {
          const cur = notificationsRef.current.get(key);
          if (!cur || cur.sticky || cur.updatedAt !== stamp) return;
          if (notificationsRef.current.dismiss(key)) syncToasts();
        }, life);
      }
    },
    [syncToasts],
  );

  const resolveNotice = useCallback(
    (id: string) => {
      if (notificationsRef.current.resolve(id)) syncToasts();
    },
    [syncToasts],
  );

  const dismissToast = useCallback(
    (id: string) => {
      notificationsRef.current.dismiss(id);
      syncToasts();
    },
    [syncToasts],
  );

  const toast = useCallback(
    (text: string, tone: Toast["tone"] = "info") => {
      const clean = String(text || "").trim();
      if (!clean) return;
      const mic = micNoticeForMessage(clean);
      const key = mic ? mic.id : `toast:${clean.slice(0, 120)}`;
      notify(key, clean, tone);
    },
    [notify],
  );

  const applyData = useCallback((next: AppData) => {
    setData(next);
  }, []);

  const refresh = useCallback(async () => {
    const next = await bridge().bootstrap();
    setData(next);
  }, []);

  useEffect(() => {
    let mounted = true;
    bridge()
      .bootstrap()
      .then((next) => {
        if (!mounted) return;
        setData(next);
        setReady(true);
      })
      .catch(() => setReady(true));
    return () => {
      mounted = false;
    };
  }, []);

  // Live events from the task engine.
  useEffect(() => {
    const off = bridge().onEvent((event) => {
      if (event.type === "task:created" || event.type === "task:update" || event.type === "task:done") {
        setData((prev) => {
          if (!prev) return prev;
          const exists = prev.tasks.some((t) => t.id === event.task.id);
          const tasks = exists
            ? prev.tasks.map((t) => (t.id === event.task.id ? event.task : t))
            : [event.task, ...prev.tasks];
          return { ...prev, tasks };
        });
        if (event.type === "task:created") setActiveTaskId(event.task.id);
        if (event.type === "task:update") {
          const steps = event.task.plan?.steps || [];
          const running = steps.find((s) => s.status === "running");
          if (running) setAgentStateMap((prev) => ({ ...prev, [running.agentId]: "working" }));
        }
        if (event.type === "task:done") {
          setAgentStateMap((prev) => {
            const next = { ...prev };
            Object.keys(next).forEach((k) => (next[k] = "standby"));
            return next;
          });
        }
      }
      if (event.type === "agent:event") {
        if (event.event.state) {
          setAgentStateMap((prev) => ({ ...prev, [event.event.agentId]: event.event.state! }));
        }
      }
      if (event.type === "lounge") {
        setData((prev) => (prev ? { ...prev, lounge: [event.message, ...prev.lounge].slice(0, 300) } : prev));
      }
      if (event.type === "audit") {
        setData((prev) => (prev ? { ...prev, audit: [event.entry, ...prev.audit].slice(0, 500) } : prev));
      }
      if (event.type === "file:new") {
        setData((prev) => (prev ? { ...prev, files: [event.file, ...prev.files] } : prev));
      }
      if (event.type === "lesson") {
        setData((prev) => (prev ? { ...prev, lessons: [event.lesson, ...prev.lessons] } : prev));
      }
      if (event.type === "auto:done") {
        setData((prev) =>
          prev ? { ...prev, automation: [event.entry, ...(prev.automation || [])].slice(0, 200) } : prev,
        );
      }
      if (event.type === "auto:approval") {
        setAutoRequests((prev) => (prev.some((r) => r.id === event.request.id) ? prev : [...prev, event.request]));
      }
      if (event.type === "reminder:due") {
        toast(`Reminder: ${event.reminder.text}`, "warn");
      }
      if (event.type === "chat:delta" && event.delta) {
        setStreamText((prev) => `${prev}${event.delta}`);
      }
      if (event.type === "chat:reset") {
        setStreamText("");
      }
    });
    return off;
  }, [toast]);

  // One microphone manager and one voice pointer controller for the whole app.
  useEffect(() => {
    void initMicManager();
    initVoicePointer();
  }, []);

  // All voice and microphone errors use the central notification manager.
  useEffect(() => {
    const offMic = subscribeMicNotices((notice) => {
      if (notice.resolve) resolveNotice(notice.id);
      else notify(notice.id, notice.text, notice.tone, { sticky: notice.sticky !== false });
    });
    const offVoice = subscribeVoiceNotices((notice) => {
      if (notice.resolve) resolveNotice(notice.id);
      else notify(notice.id, notice.text, notice.tone, { sticky: !!notice.sticky });
    });
    return () => {
      offMic();
      offVoice();
    };
  }, [notify, resolveNotice]);

  // Voice capture settings come from saved preferences.
  const voicePrefs = data?.profile?.prefs;
  useEffect(() => {
    setVoiceInputConfig({
      deviceId: voicePrefs?.audioInputId || undefined,
      noiseSuppression: voicePrefs?.noiseSuppression !== false,
      verifySpeaker: voicePrefs?.speakerRecognition !== false,
      speakerSensitivity: voicePrefs?.speakerSensitivity ?? 0.5,
    });
    configureMic({
      deviceId: voicePrefs?.audioInputId || undefined,
      noiseSuppression: voicePrefs?.noiseSuppression !== false,
    });
  }, [voicePrefs?.audioInputId, voicePrefs?.noiseSuppression, voicePrefs?.speakerRecognition, voicePrefs?.speakerSensitivity]);

  // One central TTS configuration for every spoken reply.
  useEffect(() => {
    setSpeakDefaults({
      voiceId: voicePrefs?.voiceId,
      speed: voicePrefs?.voiceSpeed,
      model: voicePrefs?.ttsModel,
      stability: voicePrefs?.voiceStability,
      similarity: voicePrefs?.voiceSimilarity,
      style: voicePrefs?.voiceStyle,
      fallbackEnabled: voicePrefs?.voiceFallbackEnabled === true,
    });
  }, [
    voicePrefs?.voiceId,
    voicePrefs?.voiceSpeed,
    voicePrefs?.ttsModel,
    voicePrefs?.voiceStability,
    voicePrefs?.voiceSimilarity,
    voicePrefs?.voiceStyle,
    voicePrefs?.voiceFallbackEnabled,
  ]);

  // Voice pointer controls are independent from the hand-gesture pointer.
  useEffect(() => {
    const saved = (voicePrefs?.voicePointer || {}) as Record<string, unknown>;
    loadVoicePointerSettings({
      ...DEFAULT_POINTER_SETTINGS,
      ...saved,
      priority: saved.priority || voicePrefs?.pointerPriority || "voice",
      feedback: voicePrefs?.voicePointerFeedback ?? saved.feedback ?? true,
    });
  }, [voicePrefs?.voicePointer, voicePrefs?.pointerPriority, voicePrefs?.voicePointerFeedback]);

  // Real ElevenLabs connection state at startup (no test speech, no key read).
  const ttsCheckKey = useRef("");
  useEffect(() => {
    const p = data?.profile?.prefs;
    if (!p) return;
    const key = `${data?.user?.id || "guest"}:${p.voiceId}:${p.hasElevenLabsKey ? "1" : "0"}:${p.ttsModel || ""}`;
    if (ttsCheckKey.current === key) return;
    ttsCheckKey.current = key;
    if ((p.voiceId || "").startsWith("win:")) {
      setTtsConnection({
        connected: false,
        provider: "windows-selected",
        reason: "windows-selected",
        message: "A Windows offline voice is selected.",
        voiceId: p.voiceId,
      });
      return;
    }
    let alive = true;
    void bridge()
      .elevenStatus?.({ testSpeech: false, voiceId: p.voiceId, model: p.ttsModel })
      .then((st) => {
        if (!alive || !st) return;
        if (st.ok) {
          setTtsConnection({ connected: true, provider: "elevenlabs", message: st.message || "", voiceId: p.voiceId });
        } else {
          setTtsConnection({
            connected: false,
            provider: p.voiceFallbackEnabled ? "windows" : "silent",
            reason: st.reason || st.state || "unavailable",
            message: st.message || st.error || "ElevenLabs is not connected.",
            voiceId: p.voiceId,
          });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [data?.user?.id, data?.profile?.prefs]);

  // Theme
  const theme = data?.profile?.prefs?.theme || "light";
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.motion = data?.profile?.prefs?.reduceMotion ? "reduced" : "full";
  }, [theme, data?.profile?.prefs?.reduceMotion]);

  const savePrefs = useCallback(
    async (patch: Partial<Prefs>) => {
      const res = await bridge().savePrefs(patch);
      if (res.ok && res.data) setData(res.data);
    },
    [],
  );

  const saveSurvey = useCallback(async (survey: SurveyAnswers) => {
    const res = await bridge().saveSurvey({ ...(survey as Record<string, unknown>) });
    if (res.ok && res.data) setData(res.data);
  }, []);

  const signOut = useCallback(async () => {
    const res = await bridge().logout();
    if (res.data) setData(res.data);
    setPage("home");
    setChat([]);
  }, []);

  const addChat = useCallback((msg: Omit<ChatMessage, "id" | "ts">) => {
    setChat((prev) => [...prev, { ...msg, id: `${Date.now()}-${Math.random()}`, ts: new Date().toISOString() }]);
  }, []);

  const setAgentState = useCallback((agentId: string, state: string) => {
    setAgentStateMap((prev) => ({ ...prev, [agentId]: state }));
  }, []);

  const requestApproval = useCallback((action: DesktopAction, label: string) => {
    setApproval({ action, label });
  }, []);

  const resolveApproval = useCallback(
    async (approved: boolean) => {
      if (!approval) return;
      const result = await bridge().desktopAction({ action: approval.action, approved });
      if (approved) {
        toast(result.ok ? `Approved. ${result.detail || "Done."}` : result.error || "Action failed.", result.ok ? "ok" : "error");
      } else {
        toast("Action denied. Nothing changed.", "warn");
      }
      setApproval(null);
      refresh();
    },
    [approval, refresh, toast],
  );

  const turnCamera = useCallback(
    async (on: boolean): Promise<{ ok: boolean; error?: string }> => {
      if (!on) {
        stopCamera();
        return { ok: true };
      }
      return startCamera();
    },
    [],
  );

  const stopEverything = useCallback(() => {
    void disableVoicePointer(false);
    stopHandsFree();
    stopCamera();
    void bridge().llmCancel?.();
    void bridge().autoStop();
    if (activeTaskId) void bridge().cancelTask(activeTaskId);
  }, [activeTaskId]);

  const lookAtThis = useCallback(
    async (frame?: string) => {
      const image = frame;
      if (!image) {
        toast("Start the camera first, then say “Victor, look at this”.", "warn");
        return;
      }
      toast("Sending one picture to your AI model…", "info");
      const res = await bridge().lookAt(image);
      if (!res.ok) {
        const reason =
          res.reason === "no-key"
            ? "Add a model key in Settings and I can explain what I see. The picture stayed on this PC."
            : res.error || "I could not read that picture.";
        addChat({ role: "radha", text: reason });
        toast(reason, "warn");
        return;
      }
      const answer = res.text || "I had a look, but I have nothing useful to say about it.";
      addChat({ role: "radha", text: answer });
      await speak(answer, {
        voiceId: data?.profile?.prefs?.voiceId,
        speed: data?.profile?.prefs?.voiceSpeed,
      });
    },
    [addChat, data?.profile?.prefs?.voiceId, data?.profile?.prefs?.voiceSpeed, toast],
  );

  const refreshSystem = useCallback(async () => {
    try {
      const [list, check, waiting] = await Promise.all([bridge().autoSkills(), bridge().autoCheck(), bridge().autoWaiting()]);
      if (list.ok) setSkills(list.skills);
      if (check.ok) setSystemCheck(check.system);
      if (waiting.ok) setAutoRequests(waiting.rows);
    } catch {
      /* the preview bridge may not answer every call */
    }
  }, []);

  useEffect(() => {
    if (!data?.user) return;
    void refreshSystem();
  }, [data?.user, refreshSystem]);

  const runAutomation = useCallback(
    async (text: string): Promise<AutomationResult> => {
      const clean = text.trim();
      if (!clean) return { ok: false, status: "failed", reply: "Say what you want me to do." };
      const res = await bridge().autoRun(clean);
      if (res.status === "needs-approval" && res.request) {
        setAutoRequests((prev) => (prev.some((r) => r.id === res.request!.id) ? prev : [...prev, res.request!]));
      }
      if (res.status === "done") toast(`Done. ${res.entry?.detail || res.reply}`.slice(0, 140), "ok");
      if (res.status === "failed") toast(res.reply, "error");
      if (res.status === "blocked") toast(res.reply, "warn");
      return res;
    },
    [toast],
  );

  const approveAuto = useCallback(
    async (id: string, word?: string) => {
      const res = await bridge().autoApprove({ id, word });
      setAutoRequests((prev) => prev.filter((r) => r.id !== id));
      toast(res.reply || (res.ok ? "Done." : "That did not work."), res.ok ? "ok" : "error");
    },
    [toast],
  );

  const denyAuto = useCallback(
    async (id: string) => {
      await bridge().autoDeny(id);
      setAutoRequests((prev) => prev.filter((r) => r.id !== id));
      toast("Denied. Nothing changed.", "warn");
    },
    [toast],
  );

  const sendToRadha = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return "";
      addChat({ role: "user", text: clean });
      setThinking(true);
      setStreamText("");
      let answer = "";
      let sources: { title: string; url: string }[] | undefined;
      try {
        const res = await bridge().reply(clean);
        answer = String(res.reply || "").trim();
        sources = res.sources;
        const action = res.action;
        if (action?.type === "navigate" && action.page) setPage(action.page as Page);
        if (res.auto?.request && res.auto.status === "needs-approval") {
          const req = res.auto.request;
          setAutoRequests((prev) => (prev.some((r) => r.id === req.id) ? prev : [...prev, req]));
        }
        if (action?.type === "theme" && action.theme) await savePrefs({ theme: action.theme });
        if (action?.type === "camera") {
          if (action.on) {
            const started = await startCamera();
            toast(started.ok ? "Camera on. Show your hand to move around." : started.error || "The camera did not start.", started.ok ? "ok" : "error");
          } else {
            stopCamera();
            toast("Camera off. No frame is kept.", "warn");
          }
        }
        if (action?.type === "gestures") {
          if (action.on === false) setArmed(false);
          else if (cameraOn()) toggleArmed();
          toast(action.on === false ? "Gesture mode paused." : "Gesture mode on.", "ok");
        }
        if (action?.type === "gesture-next" || action?.type === "gesture-prev") {
          toast(action.type === "gesture-next" ? "Next screen." : "Previous screen.", "ok");
        }
        if (action?.type === "scroll") {
          document.querySelector(".page-scroll")?.scrollBy({ top: (action.delta || 0) * 1.4, behavior: "smooth" });
        }
        if (action?.type === "look") {
          const frame = captureFrame();
          if (!frame) toast("Turn the camera on first, then ask me to look.", "warn");
          else void lookAtThis(frame);
        }
        if (action?.type === "stop") {
          stopEverything();
          toast("All agents and the camera stopped.", "warn");
        }
        if (action?.type === "start-task") {
          const draft = draftInstruction.trim();
          if (!draft) {
            answer = "There is no task draft to start yet. Tell me what to do first, or open New Task.";
          } else {
            const started = await bridge().startTask({ instruction: draft, files: [] });
            if (started.ok) {
              setPage("monitor");
              setDraftInstruction("");
              answer = "Task started. I am working on it now. Watch Monitor for progress.";
            } else {
              answer = started.error || "I could not start the task. Open New Task, add the files and start it there.";
            }
          }
        }
        if (!answer) {
          answer = "My engine returned an empty answer. Tell me again, or check the Victor window for the reason.";
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        answer = `I lost the connection to my engine. Reason: ${reason || "unknown error"}. Please try again.`;
      } finally {
        setThinking(false);
        setStreamText("");
      }
      addChat({ role: "radha", text: answer, sources });
      return answer;
    },
    [addChat, draftInstruction, lookAtThis, savePrefs, setDraftInstruction, stopEverything, toast],
  );

  const activeTask = useMemo(
    () => data?.tasks.find((t) => t.id === activeTaskId) || data?.tasks[0] || null,
    [data?.tasks, activeTaskId],
  );

  const value: AppContextValue = {
    data,
    ready,
    page,
    navigate: setPage,
    setData: applyData,
    refresh,
    savePrefs,
    saveSurvey,
    signOut,
    tasks: data?.tasks || [],
    activeTask,
    setActiveTaskId,
    draftInstruction,
    setDraftInstruction,
    toasts,
    toast,
    notify,
    resolveNotice,
    dismissToast,
    chat,
    addChat,
    thinking,
    setThinking,
    streamText,
    sendToRadha,
    agentState,
    setAgentState,
    approval,
    requestApproval,
    resolveApproval,
    turnCamera,
    lookAtThis,
    stopEverything,
    skills,
    systemCheck,
    automation: data?.automation || [],
    runAutomation,
    autoRequests,
    approveAuto,
    denyAuto,
    refreshSystem,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}
