import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Check, Eye, EyeOff, Lock, Mail, ShieldCheck, Sparkles, User } from "lucide-react";
import { bridge } from "../lib/bridge";
import { useApp } from "../state/AppContext";
import { Button } from "../components/UI";

const FEATURES = [
  { title: "A plan before the work", text: "Victor turns your request into steps and gives each one to the right agent." },
  { title: "Checked, not guessed", text: "Every claim is compared with your source before you see the result." },
  { title: "Local by default", text: "Your account, files and task history stay on this PC." },
  { title: "You hold the switch", text: "Anything that changes your PC asks for your approval first." },
];

function VictorCoreIllustration() {
  const reduced = useReducedMotion();
  return (
    <div className="aurora-core" aria-hidden="true">
      <div className={`aurora-ring ring-1 ${reduced ? "" : "spin"}`} />
      <div className={`aurora-ring ring-2 ${reduced ? "" : "spin-reverse"}`} />
      <div className={`aurora-ring ring-3 ${reduced ? "" : "spin"}`} />
      <div className="aurora-halo" />
      <svg viewBox="0 0 240 240" className="aurora-svg">
        <defs>
          <radialGradient id="aurora-glow" cx="50%" cy="48%" r="52%">
            <stop offset="0%" stopColor="#FFE3C4" />
            <stop offset="52%" stopColor="#EF862F" />
            <stop offset="100%" stopColor="#DB7222" />
          </radialGradient>
          <linearGradient id="aurora-violet" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#7954B1" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#7954B1" stopOpacity="0.15" />
          </linearGradient>
        </defs>
        <g className={reduced ? "" : "aurora-rotor"}>
          <circle cx="120" cy="120" r="96" fill="none" stroke="url(#aurora-violet)" strokeWidth="1.2" strokeDasharray="3 7" />
          <circle cx="216" cy="120" r="4.5" fill="#7954B1" />
          <circle cx="24" cy="120" r="3.5" fill="#EF862F" />
        </g>
        <g className={reduced ? "" : "aurora-rotor-slow"}>
          <ellipse cx="120" cy="120" rx="76" ry="30" fill="none" stroke="#EF862F" strokeOpacity="0.28" strokeWidth="1.3" />
          <ellipse cx="120" cy="120" rx="30" ry="76" fill="none" stroke="#7954B1" strokeOpacity="0.25" strokeWidth="1.2" />
        </g>
        <circle cx="120" cy="120" r="46" fill="url(#aurora-glow)" opacity="0.18" />
        <circle cx="120" cy="120" r="30" fill="none" stroke="#EF862F" strokeWidth="1.6" />
        <circle cx="120" cy="120" r="19" fill="url(#aurora-glow)" />
        <circle cx="120" cy="120" r="8" fill="#FFFFFF" opacity="0.92" />
      </svg>
      <div className="aurora-label">
        <ShieldCheck size={12} /> Victor Intelligence Core
      </div>
    </div>
  );
}

export function Login() {
  const { setData, toast } = useApp();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const reduced = useReducedMotion();

  const validEmail = /\S+@\S+\.\S+/.test(email.trim());

  const submit = async () => {
    setError("");
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    if (!validEmail) {
      setError("Enter an email address with an @ sign.");
      return;
    }
    if (mode === "register" && !name.trim()) {
      setError("Tell Victor what to call you.");
      return;
    }
    if (mode === "register" && confirm && confirm !== password) {
      setError("The two passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const res = mode === "login" ? await bridge().login({ email, password }) : await bridge().register({ name, email, password });
      if (!res.ok) {
        setError(res.error || "Could not sign in.");
      } else if (res.data) {
        setData(res.data);
        toast(`Welcome, ${res.data.user?.name || "friend"}.`, "ok");
      }
    } catch {
      setError("The local engine did not answer. Restart the app.");
    } finally {
      setBusy(false);
    }
  };

  const guest = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await bridge().guest();
      if (res.data) {
        setData(res.data);
        toast("Guest session started. Nothing is sent anywhere.", "ok");
      }
    } catch {
      setError("The local engine did not answer. Restart the app.");
    } finally {
      setBusy(false);
    }
  };

  const switchMode = (next: "login" | "register") => {
    setMode(next);
    setError("");
    setConfirm("");
  };

  return (
    <div className="auth2">
      <motion.section
        className="auth2-brand"
        initial={{ opacity: 0, y: reduced ? 0 : 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduced ? 0 : 0.45, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="auth2-brand-top">
          <div className="brand-mark auth2-mark" aria-hidden="true" />
          <div>
            <div className="auth2-wordmark">Dr Doom</div>
            <div className="auth2-wordsub">Victor Intelligence Core</div>
          </div>
        </div>

        <div className="auth2-brand-copy">
          <span className="auth-badge"><Sparkles size={12} /> Desktop intelligence</span>
          <h1>Intelligence. Automation. Control.</h1>
          <p>
            Meet Victor — your personal AI assistant for tasks, applications, devices and everyday workflows.
            One voice, a team of agents, and a result you can check.
          </p>
        </div>

        <VictorCoreIllustration />

        <ul className="auth2-features">
          {FEATURES.map((f) => (
            <li key={f.title}>
              <span className="auth2-tick"><Check size={12} strokeWidth={3} /></span>
              <div>
                <strong>{f.title}</strong>
                <span>{f.text}</span>
              </div>
            </li>
          ))}
        </ul>
      </motion.section>

      <section className="auth2-panel">
        <motion.div
          className="auth2-card"
          initial={{ opacity: 0, y: reduced ? 0 : 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reduced ? 0 : 0.4, delay: reduced ? 0 : 0.08, ease: [0.22, 1, 0.36, 1] }}
        >
          <header>
            <div className="eyebrow">Windows desktop app</div>
            <h2>{mode === "login" ? "Welcome back" : "Create your account"}</h2>
            <p className="hint">
              {mode === "login"
                ? "Sign in to continue with Victor. Your password is checked on this PC."
                : "Your password is hashed on this PC. Victor never speaks it aloud."}
            </p>
          </header>

          <div className="auth-segment" role="tablist" aria-label="Sign in or create an account">
            <button role="tab" aria-selected={mode === "login"} className={mode === "login" ? "active" : ""} onClick={() => switchMode("login")}>
              Sign in
            </button>
            <button role="tab" aria-selected={mode === "register"} className={mode === "register" ? "active" : ""} onClick={() => switchMode("register")}>
              Create account
            </button>
            <span className={`auth-segment-thumb ${mode === "register" ? "right" : ""}`} aria-hidden="true" />
          </div>

          <div className="auth2-fields">
            {mode === "register" && (
              <div className="field">
                <label htmlFor="name">Display name</label>
                <div className="auth2-input">
                  <User size={15} aria-hidden="true" />
                  <input
                    id="name"
                    className="input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="What should Victor call you?"
                    autoComplete="name"
                  />
                </div>
              </div>
            )}

            <div className="field">
              <label htmlFor="email">Email</label>
              <div className={`auth2-input ${email && !validEmail ? "invalid" : ""} ${validEmail ? "valid" : ""}`}>
                <Mail size={15} aria-hidden="true" />
                <input
                  id="email"
                  className="input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submit()}
                  placeholder="you@example.com"
                  autoComplete="email"
                  type="email"
                  aria-invalid={email.length > 0 && !validEmail}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="password">Password</label>
              <div className="auth2-input">
                <Lock size={15} aria-hidden="true" />
                <input
                  id="password"
                  className="input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submit()}
                  placeholder={mode === "register" ? "At least 4 characters" : "Your password"}
                  type={show ? "text" : "password"}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                />
                <button
                  type="button"
                  className="auth2-eye"
                  onClick={() => setShow((v) => !v)}
                  aria-label={show ? "Hide password" : "Show password"}
                  aria-pressed={show}
                >
                  {show ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            {mode === "register" && (
              <div className="field">
                <label htmlFor="confirm">Confirm password</label>
                <div className={`auth2-input ${confirm && confirm !== password ? "invalid" : ""}`}>
                  <Lock size={15} aria-hidden="true" />
                  <input
                    id="confirm"
                    className="input"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && submit()}
                    placeholder="Type the password again"
                    type={show ? "text" : "password"}
                    autoComplete="new-password"
                    aria-invalid={Boolean(confirm && confirm !== password)}
                  />
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="auth2-error" role="alert">
              {error}
            </div>
          )}

          <Button variant="primary" size="lg" onClick={submit} loading={busy} style={{ width: "100%" }}>
            {mode === "login" ? "Sign in to Dr Doom" : "Create account"}
            {!busy && <ArrowRight size={16} />}
          </Button>

          <div className="auth2-divider"><span>or</span></div>

          <Button variant="ghost" onClick={guest} disabled={busy} style={{ width: "100%" }}>
            Continue as guest
          </Button>

          <p className="auth2-legal">
            <ShieldCheck size={13} /> A guest session keeps nothing after you sign out. Your files stay on this PC.
          </p>
        </motion.div>
      </section>
    </div>
  );
}
