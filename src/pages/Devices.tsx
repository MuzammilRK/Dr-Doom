import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PlugZap, RefreshCw, Smartphone, Trash2, Wifi, WifiOff } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, Card, Chip, PageHeader, timeAgo } from "../components/UI";
import type { DevicesSnapshot, PairInvite } from "../lib/types";

const CAPABILITY_LABEL: Record<string, string> = {
  "device.status": "Device status",
  "app.open": "Open application",
  "app.list": "List applications",
  "contact.find": "Find contact",
  "call.dial": "Phone call",
  "file.search": "Search files",
  "file.read": "Read text file",
  "notification.list": "Recent notifications",
  "notification.post": "Show notification",
  "chat.ask": "Ask Victor",
};

// Actions the phone can run. Sensitive and high-risk actions need approval.
const REMOTE_ACTIONS: { id: string; label: string; field?: string; key?: string; risk: string }[] = [
  { id: "app.open", label: "Open application", field: "Application name", key: "app", risk: "routine" },
  { id: "contact.find", label: "Find contact", field: "Contact name", key: "name", risk: "sensitive" },
  { id: "call.dial", label: "Call contact", field: "Contact name", key: "contact", risk: "high" },
  { id: "file.search", label: "Search phone files", field: "File name", key: "query", risk: "sensitive" },
  { id: "file.read", label: "Read text file", field: "File name", key: "name", risk: "sensitive" },
  { id: "notification.post", label: "Send notification", field: "Title | text", key: "__post", risk: "routine" },
  { id: "notification.list", label: "Read recent notifications", risk: "sensitive" },
  { id: "app.list", label: "List phone apps", risk: "routine" },
];

const STATUS_TONE: Record<string, "teal" | "coral" | "sun" | "violet" | ""> = {
  done: "teal",
  failed: "coral",
  denied: "coral",
  timeout: "sun",
  sent: "violet",
  "waiting-approval": "sun",
};

function secondsLeft(iso?: string) {
  if (!iso) return 0;
  return Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 1000));
}

function paramText(parameters?: Record<string, unknown>) {
  if (!parameters) return "";
  const values = Object.values(parameters).filter((v) => typeof v === "string" && v);
  return values.length ? ` · ${values.join(" · ")}` : "";
}

export function Devices() {
  const { toast } = useApp();
  const [snap, setSnap] = useState<DevicesSnapshot | null>(null);
  const [invite, setInvite] = useState<PairInvite | null>(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState("");
  const [target, setTarget] = useState("");
  const [actionId, setActionId] = useState("app.open");
  const [value, setValue] = useState("WhatsApp");
  const [sending, setSending] = useState(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    if (!window.radha.devicesStatus) return;
    const next = await window.radha.devicesStatus();
    if (mounted.current) setSnap(next);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = window.setInterval(() => void load(), 2000);
    const off = window.radha.onEvent((event) => {
      if (event.type === "devices:update" || event.type === "device:task" || event.type === "device:approval") void load();
    });
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
      off();
    };
  }, [load]);

  useEffect(() => {
    if (!invite?.expiresAt) return;
    const tick = () => setLeft(secondsLeft(invite.expiresAt));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [invite]);

  useEffect(() => {
    if (invite && left === 0) {
      setInvite(null);
      toast("The pairing code expired. Make a new one.", "warn");
    }
  }, [invite, left, toast]);

  const devices = snap?.devices || [];
  const online = devices.filter((d) => d.online);
  const tasks = snap?.tasks || [];
  const approvals = snap?.approvals || [];
  const action = REMOTE_ACTIONS.find((a) => a.id === actionId) || REMOTE_ACTIONS[0];

  useEffect(() => {
    if (!target && devices.length) setTarget(devices[0].id);
    if (target && !devices.some((d) => d.id === target)) setTarget(devices[0]?.id || "");
  }, [devices, target]);

  const addAndroid = async () => {
    if (!window.radha.devicesInvite) return;
    setBusy("invite");
    const res = await window.radha.devicesInvite();
    setBusy("");
    if (!res.ok) {
      toast(res.error || "Could not make a pairing code.", "error");
      return;
    }
    setInvite(res);
    setLeft(secondsLeft(res.expiresAt));
  };

  const disconnect = async (id: string) => {
    const res = await window.radha.devicesDisconnect?.(id);
    if (res && !res.ok) toast(res.error || "Could not disconnect.", "warn");
    void load();
  };

  const revoke = async (id: string) => {
    const res = await window.radha.devicesRevoke?.(id);
    if (res && !res.ok) toast(res.error || "Could not remove the device.", "error");
    else toast("Device removed. Its key can no longer connect.", "ok");
    void load();
  };

  const decide = async (approvalId: string, allow: boolean) => {
    const res = await window.radha.devicesApprove?.({ approvalId, allow });
    if (!res || !res.ok) toast(res?.error || "Could not save the decision.", "error");
    else toast(allow ? "Approved. The PC runs the action now." : "Denied.", allow ? "ok" : "warn");
    void load();
  };

  const sendTask = async () => {
    if (!window.radha.devicesSendTask || !target) return;
    let parameters: Record<string, unknown> = {};
    if (action.key === "__post") {
      const [title, ...rest] = value.split("|");
      const text = rest.join("|").trim();
      if (!title.trim() || !text) {
        toast("Type the title and the text, separated by |.", "warn");
        return;
      }
      parameters = { title: title.trim(), text };
    } else if (action.key) {
      if (!value.trim()) {
        toast(`Type the ${action.field?.toLowerCase() || "value"} first.`, "warn");
        return;
      }
      parameters = { [action.key]: value.trim() };
    }
    setSending(true);
    const res = await window.radha.devicesSendTask({
      deviceId: target,
      capability: action.id,
      parameters,
      waitMs: action.risk === "routine" ? 15000 : 90000,
      approved: true,
    });
    setSending(false);
    if (res.ok) toast(res.detail || "Done.", "ok");
    else toast(res.detail || res.error || "The phone did not complete the task.", "error");
    void load();
  };

  const gateway = snap?.gateway;
  const summary = useMemo(
    () => [
      { label: "Connected now", value: snap?.onlineCount ?? 0 },
      { label: "Paired devices", value: devices.length },
      { label: "Pending approvals", value: approvals.length },
      { label: "Remote tasks", value: tasks.length },
    ],
    [snap?.onlineCount, devices.length, approvals.length, tasks.length],
  );

  return (
    <>
      <PageHeader
        eyebrow="Devices"
        title="Connected Devices"
        lead="Pair the Android companion with a short-lived code. Every message between the phone and this PC is encrypted. Sensitive actions ask for your approval on the device that runs them."
        actions={
          <div className="row">
            <Button variant="ghost" onClick={() => void load()} title="Refresh device status">
              <RefreshCw size={14} /> Refresh
            </Button>
            <Button variant="primary" onClick={() => void addAndroid()} loading={busy === "invite"}>
              <PlugZap size={15} /> Add Android
            </Button>
          </div>
        }
      />

      <div className="grid cols-4">
        {summary.map((s) => (
          <Card key={s.label} hover>
            <div className="stat">
              <span className="stat-value">{s.value}</span>
              <span className="stat-label">{s.label}</span>
            </div>
          </Card>
        ))}
      </div>

      {gateway && !gateway.running && (
        <Card accent="orange">
          <div className="card-title">Device gateway is off</div>
          <div className="card-sub">
            {gateway.error || "The gateway could not start."} Close the program that uses port {gateway.port || 47822} and restart Dr Doom.
          </div>
        </Card>
      )}

      {approvals.length > 0 && (
        <Card accent="orange">
          <div className="card-title">Approval needed</div>
          <div className="card-sub">The phone asked this PC to run an action. Check the exact action and allow or deny it.</div>
          <div className="list" style={{ marginTop: 8 }}>
            {approvals.map((a) => (
              <div key={a.approvalId} className="list-row">
                <div className="grow">
                  <div className="title">
                    {CAPABILITY_LABEL[a.capability] || a.capability}
                    {paramText(a.parameters)}
                  </div>
                  <div className="sub">
                    From {a.deviceName || "Android phone"} · expires in {secondsLeft(a.expiresAt)} s
                  </div>
                </div>
                <Button variant="primary" size="sm" onClick={() => void decide(a.approvalId, true)}>Allow</Button>
                <Button variant="ghost" size="sm" onClick={() => void decide(a.approvalId, false)}>Deny</Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {invite && (
        <Card accent="orange">
          <div className="row wrap" style={{ gap: 18 }}>
            <div>
              <div className="eyebrow">Pairing code</div>
              <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: "0.16em", color: "var(--orange-deep)" }}>{invite.code}</div>
              <div className="card-sub">Expires in {left} seconds. One phone can use it once.</div>
            </div>
            <div>
              <div className="eyebrow">PC address</div>
              <div className="card-title" style={{ margin: 0 }}>{invite.host || "No Wi-Fi address found"}:{invite.port}</div>
              <div className="card-sub">
                Other addresses: {(invite.addresses || []).slice(1).join(", ") || "none"}
              </div>
            </div>
            <div className="spacer" />
            <Button variant="ghost" onClick={() => window.radha.devicesCancelInvite?.().then(() => setInvite(null))}>
              Cancel
            </Button>
          </div>
          <div className="card-sub" style={{ marginTop: 10 }}>
            Open Dr Doom on the phone, go to Devices, type the PC address and this code, then tap Pair. Both devices must use the same Wi-Fi network.
          </div>
        </Card>
      )}

      <div className="grid cols-2">
        <Card>
          <div className="row" style={{ marginBottom: 8 }}>
            <div className="card-title" style={{ margin: 0 }}>Paired devices</div>
            <div className="spacer" />
            <Chip tone={online.length ? "teal" : ""}>{online.length ? "online" : "none online"}</Chip>
          </div>
          <div className="list">
            {devices.map((d) => (
              <div key={d.id} className="list-row">
                <div className="stat-icon violet">
                  <Smartphone size={16} />
                </div>
                <div className="grow">
                  <div className="title">
                    {d.name}{" "}
                    <span className="sub" style={{ display: "inline" }}>· {d.platform}</span>
                  </div>
                  <div className="sub">
                    {d.online ? "Online" : "Offline"} · {d.osVersion || "Android"} · app {d.appVersion || "?"}
                    {d.battery !== null ? ` · battery ${d.battery}%` : ""}
                    {d.lastSeenAt ? ` · last seen ${timeAgo(d.lastSeenAt)}` : ""}
                  </div>
                  <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                    {(d.capabilities || []).map((c) => (
                      <Chip key={c} tone="violet" title={c}>{CAPABILITY_LABEL[c] || c}</Chip>
                    ))}
                    {!d.capabilities?.length && <span className="sub">No capabilities reported.</span>}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  {d.online && (
                    <Button variant="ghost" size="sm" onClick={() => void disconnect(d.id)} title="Close the encrypted connection">
                      <WifiOff size={13} /> Disconnect
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => void revoke(d.id)} title="Remove the device and its key">
                    <Trash2 size={13} /> Remove
                  </Button>
                </div>
              </div>
            ))}
            {!devices.length && (
              <div className="empty">
                No Android phone is paired yet. Select Add Android and type the code in the phone app.
              </div>
            )}
          </div>
          <div className="card-sub" style={{ marginTop: 10 }}>
            <Wifi size={12} style={{ verticalAlign: "-2px" }} /> The count changes the moment the phone connects or disconnects. A paired phone shows Offline when it is not connected.
          </div>
        </Card>

        <Card>
          <div className="card-title">Send a task to the phone</div>
          <div className="card-sub">
            The phone runs the action and sends the real result. This is the same route as saying “Victor, open WhatsApp on my phone.”
          </div>
          {devices.length ? (
            <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
              <label className="field">
                <span>Target device</span>
                <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} {d.online ? "(online)" : "(offline)"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Action</span>
                <select
                  className="input"
                  value={actionId}
                  onChange={(e) => {
                    setActionId(e.target.value);
                    setValue(e.target.value === "app.open" ? "WhatsApp" : "");
                  }}
                >
                  {REMOTE_ACTIONS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}{a.risk !== "routine" ? " (approval)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {action.field && (
                <label className="field">
                  <span>{action.field}</span>
                  <input className="input" value={value} onChange={(e) => setValue(e.target.value)} placeholder={action.field} />
                </label>
              )}
              {action.risk !== "routine" && (
                <div className="card-sub">The phone shows an approval prompt before it runs this action.</div>
              )}
              <div className="row">
                <Button variant="primary" onClick={() => void sendTask()} loading={sending} disabled={!online.length}>
                  <Smartphone size={14} /> Send to phone
                </Button>
                {!online.length && <span className="sub">Connect the phone first.</span>}
              </div>
            </div>
          ) : (
            <div className="empty">Pair a phone to send a task.</div>
          )}
        </Card>
      </div>

      <Card>
        <div className="card-title">Shared task history</div>
        <div className="card-sub">Tasks sent from this PC to a phone, or from a phone to this PC, with their real status.</div>
        <div className="list" style={{ marginTop: 8 }}>
          {tasks.map((t) => (
            <div key={t.taskId} className="list-row">
              <div className="grow">
                <div className="title">
                  {CAPABILITY_LABEL[t.capability] || t.capability}
                  {paramText(t.parameters)}
                </div>
                <div className="sub">
                  {t.sourceName || t.sourceDeviceId} → {t.targetName || t.targetDeviceId} · {timeAgo(t.createdAt)}
                  {t.detail ? ` · ${t.detail}` : ""}
                </div>
              </div>
              <Chip tone={STATUS_TONE[t.status] ?? ""}>{t.status}</Chip>
            </div>
          ))}
          {!tasks.length && <div className="empty">No cross-device tasks yet.</div>}
        </div>
      </Card>
    </>
  );
}
