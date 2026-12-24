import { useEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, Check, CheckCircle2, Info, Loader2, ShieldAlert, X, XCircle } from "lucide-react";
import { useApp } from "../state/AppContext";

export function Button({
  children,
  variant = "soft",
  size,
  className = "",
  onClick,
  loading = false,
  disabled,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "soft" | "dark" | "danger" | "ai";
  size?: "sm" | "lg" | "icon";
  loading?: boolean;
}) {
  const handle = (e: React.MouseEvent<HTMLButtonElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--rx", `${e.clientX - rect.left}px`);
    el.style.setProperty("--ry", `${e.clientY - rect.top}px`);
    onClick?.(e);
  };
  return (
    <button
      type={type}
      className={`btn ${variant} ${size || ""} ${loading ? "is-loading" : ""} ${className}`}
      onClick={handle}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading ? "true" : undefined}
      {...rest}
    >
      {loading && <Loader2 className="spin btn-spinner" size={size === "sm" ? 13 : 15} aria-hidden="true" />}
      {children}
    </button>
  );
}

export function Card({
  children,
  className = "",
  hover = false,
  accent,
  style,
  ...rest
}: React.HTMLAttributes<HTMLDivElement> & {
  children: ReactNode;
  hover?: boolean;
  accent?: "orange" | "violet" | "green";
}) {
  return (
    <div
      className={`card ${hover ? "hover" : ""} ${accent ? `accent-${accent}` : ""} ${className}`}
      style={style}
      {...rest}
    >
      {children}
    </div>
  );
}

export function Chip({
  children,
  tone = "",
  onClick,
  selected = false,
  title,
}: {
  children: ReactNode;
  tone?: "" | "orange" | "teal" | "violet" | "coral" | "sun";
  onClick?: () => void;
  selected?: boolean;
  title?: string;
}) {
  return (
    <span
      className={`chip ${tone} ${onClick ? "clickable" : ""} ${selected ? "selected" : ""}`}
      onClick={onClick}
      title={title}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={(e) => {
        if (onClick && (e.key === "Enter" || e.key === " ")) onClick();
      }}
    >
      {children}
    </span>
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      className={`switch ${on ? "on" : ""}`}
      aria-label={label}
      aria-pressed={on}
      onClick={() => onChange(!on)}
    />
  );
}

export function Progress({ value }: { value: number }) {
  return (
    <div className="progress-track" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <div className="progress-fill" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function PageHeader({ eyebrow, title, lead, actions }: { eyebrow: string; title: string; lead?: string; actions?: ReactNode }) {
  return (
    <div className="row" style={{ alignItems: "flex-end", gap: 18, flexWrap: "wrap" }}>
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1 className="page-title" style={{ marginTop: 4 }}>{title}</h1>
        {lead && <p className="page-lead" style={{ marginTop: 6 }}>{lead}</p>}
      </div>
      <div className="spacer" />
      {actions}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Modal({
  open,
  onClose,
  children,
  labelledBy,
  busy = false,
  dismissible = true,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  labelledBy?: string;
  busy?: boolean;
  dismissible?: boolean;
}) {
  const reduced = useReducedMotion();
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  const busyRef = useRef(busy);
  const dismissibleRef = useRef(dismissible);
  closeRef.current = onClose;
  busyRef.current = busy;
  dismissibleRef.current = dismissible;

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusables = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ) || [],
      ).filter((el) => el.offsetParent !== null);

    const timer = window.setTimeout(() => {
      const first = focusables()[0];
      (first || panel)?.focus();
    }, 40);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyRef.current && dismissibleRef.current) {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const list = focusables();
      if (!list.length) {
        e.preventDefault();
        panel?.focus();
        return;
      }
      const index = list.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && index <= 0) {
        e.preventDefault();
        list[list.length - 1].focus();
      } else if (!e.shiftKey && index === list.length - 1) {
        e.preventDefault();
        list[0].focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      restoreRef.current?.focus?.();
    };
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: reduced ? 0 : 0.2, ease: "easeOut" } }}
          exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.17, ease: "easeIn" } }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && dismissible && !busy) onClose();
          }}
        >
          <motion.div
            ref={panelRef}
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby={labelledBy}
            tabIndex={-1}
            initial={{ opacity: 0, y: reduced ? 0 : 14, scale: reduced ? 1 : 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: reduced ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] } }}
            exit={{ opacity: 0, y: reduced ? 0 : 8, scale: reduced ? 1 : 0.97, transition: { duration: reduced ? 0 : 0.18, ease: [0.4, 0, 1, 1] } }}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const TOAST_ICONS = { ok: CheckCircle2, warn: AlertTriangle, error: XCircle, info: Info } as const;

export function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    <div className="toast-stack" aria-live="polite" aria-atomic="false">
      <AnimatePresence initial={false}>
        {toasts.slice(-4).map((t) => {
          const tone = t.tone || "info";
          const Icon = TOAST_ICONS[tone] || Info;
          return (
            <motion.div
              key={t.id}
              className={`toast ${tone} ${t.sticky ? "sticky" : ""}`}
              role={tone === "error" ? "alert" : "status"}
              initial={{ opacity: 0, x: 22, scale: 0.98 }}
              animate={{ opacity: 1, x: 0, scale: 1, transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] } }}
              exit={{ opacity: 0, x: 16, scale: 0.98, transition: { duration: 0.18, ease: "easeIn" } }}
              layout
            >
              <Icon className="toast-ico" size={16} aria-hidden="true" />
              <span className="toast-text">{t.text}</span>
              <button
                type="button"
                className="toast-close"
                aria-label="Dismiss notification"
                title="Dismiss"
                onClick={() => dismissToast(t.id)}
              >
                <X size={13} />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

export function ApprovalModal() {
  const { approval, resolveApproval } = useApp();
  const [busy, setBusy] = useState(false);

  const decide = async (approved: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await resolveApproval(approved);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!approval}
      onClose={() => {
        if (!busy) void decide(false);
      }}
      busy={busy}
      labelledBy="approval-title"
    >
      {approval && (
        <>
          <div className="row" style={{ gap: 12, marginBottom: 10 }}>
            <span className="stat-icon sun">!</span>
            <h3 id="approval-title" style={{ margin: 0 }}>Victor needs your approval</h3>
          </div>
          <p>{approval.label}</p>
          <p style={{ marginTop: 8, fontSize: 12 }}>
            This action is on the allow list. Nothing runs until you approve.
          </p>
          <div className="actions">
            <Button variant="ghost" disabled={busy} onClick={() => void decide(false)}>
              <X size={15} /> Deny
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void decide(true)}>
              <Check size={15} /> Approve
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

export function AutoApprovalModal() {
  const { autoRequests, approveAuto, denyAuto } = useApp();
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const request = autoRequests[0];
  if (!request) return null;

  const deny = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setWord("");
      await denyAuto(request.id);
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (busy) return;
    const value = word;
    setBusy(true);
    try {
      setWord("");
      await approveAuto(request.id, value || "APPROVE");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={!!request} onClose={() => undefined} busy={busy} labelledBy="auto-approval-title" dismissible={false}>
      <div className="row" style={{ gap: 12, marginBottom: 10 }}>
        <span className="stat-icon sun">
          <ShieldAlert size={17} />
        </span>
        <div>
          <h3 id="auto-approval-title" style={{ margin: 0 }}>{request.title}</h3>
          <div className="hint">{request.level === "high" ? "High risk · a typed word is needed" : "Sensitive · one yes is enough"}</div>
        </div>
      </div>
      <p>{request.detail}</p>
      {request.needsWord && (
        <div className="field">
          <label htmlFor="approve-word">Type APPROVE to continue</label>
          <input
            id="approve-word"
            className="input"
            value={word}
            onChange={(e) => setWord(e.target.value)}
            placeholder="APPROVE"
            autoComplete="off"
            aria-invalid={!!word && word.trim().toUpperCase() !== "APPROVE" ? true : undefined}
            disabled={busy}
          />
        </div>
      )}
      <div className="actions">
        <Button variant="ghost" disabled={busy} onClick={() => void deny()}>
          <X size={15} /> Deny
        </Button>
        <Button
          variant="primary"
          loading={busy}
          disabled={request.needsWord && word.trim().toUpperCase() !== "APPROVE"}
          onClick={() => void approve()}
        >
          <Check size={15} /> Approve
        </Button>
      </div>
    </Modal>
  );
}

export const AGENT_COLORS: Record<string, string> = {
  coordinator: "#FFC53D",
  document: "#12B5A5",
  research: "#7C5CFF",
  writer: "#FF7A1A",
  presentation: "#FF5C6C",
  data: "#4EA8FF",
  verification: "#7ED957",
};

export function agentName(agents: { id: string; name: string }[], id: string) {
  return agents.find((a) => a.id === id)?.name || id;
}

export function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}
