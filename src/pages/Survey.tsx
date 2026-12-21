import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check, SkipForward, Volume2 } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button } from "../components/UI";
import { speak } from "../lib/voice";
import type { SurveyAnswers } from "../lib/types";

type Question = {
  key: keyof SurveyAnswers;
  title: string;
  help: string;
  kind: "text" | "choice";
  options?: { value: string; label: string; emoji: string; hint?: string }[];
  placeholder?: string;
};

const QUESTIONS: Question[] = [
  {
    key: "callMe",
    title: "What should I call you?",
    help: "I use this in greetings and reports. You can change it later.",
    kind: "text",
    placeholder: "For example, Aadhya",
  },
  {
    key: "userType",
    title: "Which of these sounds like you?",
    help: "This sets my examples and the agents I wake first.",
    kind: "choice",
    options: [
      { value: "Student", label: "Student", emoji: "🎓" },
      { value: "Professional", label: "Professional", emoji: "💼" },
      { value: "Creator", label: "Creator", emoji: "🎨" },
      { value: "Explorer", label: "Just exploring", emoji: "🧭" },
    ],
  },
  {
    key: "purpose",
    title: "What will you use me for most?",
    help: "I will put these shortcuts on your Home screen.",
    kind: "choice",
    options: [
      { value: "Study notes", label: "Study and notes", emoji: "📚" },
      { value: "Reports", label: "Reports and slides", emoji: "📊" },
      { value: "Research", label: "Research and summaries", emoji: "🔎" },
      { value: "Everyday", label: "Everyday tasks", emoji: "🌤️" },
    ],
  },
  {
    key: "language",
    title: "Which language do you prefer?",
    help: "I will use it for text and voice.",
    kind: "choice",
    options: [
      { value: "English", label: "English", emoji: "🇬🇧" },
      { value: "Hindi", label: "हिन्दी", emoji: "🇮🇳" },
      { value: "Telugu", label: "తెలుగు", emoji: "🪷" },
      { value: "Spanish", label: "Español", emoji: "🇪🇸" },
    ],
  },
  {
    key: "answerStyle",
    title: "How much detail do you want?",
    help: "This shapes the length of my answers and reports.",
    kind: "choice",
    options: [
      { value: "Short", label: "Short and direct", emoji: "⚡" },
      { value: "Detailed", label: "Detailed", emoji: "📖" },
      { value: "Balanced", label: "A balance of both", emoji: "⚖️" },
    ],
  },
  {
    key: "tone",
    title: "Which tone feels right?",
    help: "My voice and words follow this. I stay honest in every tone.",
    kind: "choice",
    options: [
      { value: "Warm", label: "Warm and friendly", emoji: "🌻" },
      { value: "Professional", label: "Professional", emoji: "🕶️" },
      { value: "Playful", label: "Playful", emoji: "🎈" },
    ],
  },
  {
    key: "learnStyle",
    title: "How do you learn best?",
    help: "I will build explanations in this shape.",
    kind: "choice",
    options: [
      { value: "Examples", label: "With examples", emoji: "🧩" },
      { value: "Visuals", label: "With visuals and charts", emoji: "📈" },
      { value: "Steps", label: "Step by step", emoji: "🪜" },
    ],
  },
  {
    key: "format",
    title: "Which file do you usually need?",
    help: "This is my default output format.",
    kind: "choice",
    options: [
      { value: "PDF", label: "PDF", emoji: "📄" },
      { value: "PPTX", label: "Slides", emoji: "🖥️" },
      { value: "DOCX", label: "Word document", emoji: "📝" },
      { value: "MD", label: "Markdown", emoji: "⌨️" },
    ],
  },
  {
    key: "theme",
    title: "Light or dark?",
    help: "You can also follow Windows later in Settings.",
    kind: "choice",
    options: [
      { value: "light", label: "Warm light", emoji: "☀️" },
      { value: "dark", label: "Deep dark", emoji: "🌙" },
    ],
  },
  {
    key: "permissionLevel",
    title: "What may I do without asking?",
    help: "Risky actions always ask. This only sets the starting level.",
    kind: "choice",
    options: [
      { value: "auto", label: "Safe things only", emoji: "🟢", hint: "Read, search, create files" },
      { value: "ask", label: "Ask me first", emoji: "🟡", hint: "Recommended" },
      { value: "strict", label: "Ask for everything", emoji: "🔴" },
    ],
  },
  {
    key: "voiceId",
    title: "Pick my voice",
    help: "I am Victor, the AI assistant inside Dr Doom. The male Windows voice is the offline fallback.",
    kind: "choice",
    options: [
      { value: "cgSgspJ2msm6clMCkdW9", label: "Jessica — warm", emoji: "🗣️" },
      { value: "EXAVITQu4vr4xnSDxMaL", label: "Sarah — calm", emoji: "🎧" },
      { value: "hpp4J3VqNfWAUOO0d1Us", label: "Bella — bright", emoji: "✨" },
    ],
  },
  {
    key: "remember",
    title: "May I remember your preferences?",
    help: "I keep only what you approve, and you can delete it in Settings.",
    kind: "choice",
    options: [
      { value: "yes", label: "Yes, remember me", emoji: "💛" },
      { value: "no", label: "No, keep it for this session", emoji: "🔒" },
    ],
  },
];

export function Survey() {
  const { saveSurvey, data, toast } = useApp();
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string | boolean>>({});
  const [busy, setBusy] = useState(false);

  const question = QUESTIONS[step];
  const progress = ((step + 1) / QUESTIONS.length) * 100;
  const current = answers[question.key];

  const canContinue = question.kind === "choice" ? !!current : String(current || "").trim().length > 0;

  const setAnswer = (value: string | boolean) => {
    setAnswers((prev) => ({ ...prev, [question.key]: value }));
  };

  const next = async () => {
    if (step < QUESTIONS.length - 1) {
      setStep(step + 1);
      return;
    }
    await finish();
  };

  const finish = async (skipped = false) => {
    setBusy(true);
    const payload: Record<string, string | boolean> = { ...answers };
    if (payload.remember) payload.remember = payload.remember === "yes";
    if (payload.voiceId) payload.voiceId = String(payload.voiceId);
    await saveSurvey((skipped ? { callMe: answers.callMe || data?.user?.name } : payload) as SurveyAnswers);
    setBusy(false);
    toast("Personalization saved. Victor will use it from now on.", "ok");
  };

  const readAloud = () => {
    void speak(`${question.title} ${question.help}`);
  };

  const summary = useMemo(() => {
    const parts = [answers.callMe && `I will call you ${answers.callMe}.`];
    if (answers.answerStyle) parts.push(`${answers.answerStyle} answers.`);
    if (answers.format) parts.push(`${answers.format} by default.`);
    if (answers.theme) parts.push(`${answers.theme} theme.`);
    return parts.filter(Boolean).join(" ");
  }, [answers]);

  return (
    <div className="survey-shell">
      <div className="survey-card">
        <div className="survey-progress">
          {QUESTIONS.map((_, i) => (
            <i key={i} className={i < step ? "done" : i === step ? "now" : ""} />
          ))}
        </div>

        <div className="row" style={{ marginBottom: 10 }}>
          <span className="eyebrow">Personalization · question {step + 1} of {QUESTIONS.length}</span>
          <div className="spacer" />
          <Button variant="ghost" size="sm" onClick={readAloud}>
            <Volume2 size={14} /> Read aloud
          </Button>
        </div>

        <AnimatePresence mode="wait">
          <motion.div
            key={step}
            initial={{ opacity: 0, x: 26 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -22 }}
            transition={{ duration: 0.26, ease: "easeOut" }}
          >
            <h1 className="survey-q">{question.title}</h1>
            <p className="survey-help">{question.help}</p>

            {question.kind === "text" ? (
              <input
                className="input"
                autoFocus
                placeholder={question.placeholder}
                value={String(answers[question.key] || "")}
                onChange={(e) => setAnswer(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && canContinue && next()}
                style={{ fontSize: 17, padding: "16px 18px" }}
              />
            ) : (
              <div className="option-grid">
                {question.options?.map((option) => {
                  const picked = option.value === String(current);
                  return (
                    <motion.button
                      key={option.value}
                      className={`option ${picked ? "picked" : ""}`}
                      onClick={() => setAnswer(option.value)}
                      whileHover={{ scale: 1.015 }}
                      whileTap={{ scale: 0.97 }}
                    >
                      <span className="emoji">{option.emoji}</span>
                      <span>
                        {option.label}
                        {option.hint && <div className="hint" style={{ fontWeight: 500 }}>{option.hint}</div>}
                      </span>
                      {picked && <Check size={16} style={{ marginLeft: "auto", color: "var(--orange-deep)" }} />}
                    </motion.button>
                  );
                })}
              </div>
            )}
          </motion.div>
        </AnimatePresence>

        <div className="survey-foot">
          <Button variant="ghost" onClick={() => setStep(Math.max(0, step - 1))} disabled={step === 0}>
            <ArrowLeft size={15} /> Back
          </Button>
          <div className="spacer" />
          <button className="btn ghost" onClick={() => finish(true)} disabled={busy}>
            <SkipForward size={14} /> Skip all
          </button>
          <Button variant="primary" onClick={next} disabled={!canContinue || busy}>
            {step === QUESTIONS.length - 1 ? (busy ? "Saving…" : "Finish") : "Next"}
            {step === QUESTIONS.length - 1 ? <Check size={16} /> : <ArrowRight size={16} />}
          </Button>
        </div>

        {step === QUESTIONS.length - 1 && summary && (
          <motion.div
            className="card flat tint"
            style={{ marginTop: 16, padding: 12 }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
          >
            <div className="hint">Victor will remember: {summary}</div>
          </motion.div>
        )}

        <div className="hint" style={{ marginTop: 14, textAlign: "center" }}>
          {Math.round(progress)}% · you can change every answer later in Settings
        </div>
      </div>
    </div>
  );
}
