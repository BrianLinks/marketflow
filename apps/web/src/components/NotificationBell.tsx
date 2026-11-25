import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client.js";
import { useApi } from "../api/hooks.js";
import type { NotificationItem, NotificationLevel, NotificationList } from "../api/types.js";
import { Icon } from "./Icon.js";

const LEVEL_LABEL: Record<NotificationLevel, string> = { critical: "Urgent", warning: "Warning", info: "Notice" };

/** The bell in the top bar: a count of what needs attention, and a panel listing it with a way to dismiss each one. */
export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { data, error: loadError } = useApi<NotificationList>("/admin/notifications", version);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const count = data?.items.length ?? 0;
  const worst: NotificationLevel | null = !data || count === 0 ? null : data.counts.critical > 0 ? "critical" : data.counts.warning > 0 ? "warning" : "info";

  // Quietly look again every minute, so a problem that appears while the page is open still shows up.
  useEffect(() => {
    const id = setInterval(() => setVersion((v) => v + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); button.current?.focus(); }
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    // Following a link changes the address; close the panel then, rather than in the click itself, because
    // removing the link while it is being clicked can stop the browser from following it.
    const onNavigate = () => setOpen(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("hashchange", onNavigate);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("hashchange", onNavigate);
    };
  }, [open]);

  async function act(path: string, body?: unknown) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(path, { method: "POST", ...(body === undefined ? {} : { body }) });
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const dismiss = (items: NotificationItem[]) => act("/admin/notifications/dismiss", { keys: items.map((n) => n.key) });

  return (
    <div className="bell-wrap">
      <button
        ref={button} type="button" className={`bell ${worst ? `bell-${worst}` : ""}`}
        aria-haspopup="dialog" aria-expanded={open} aria-controls="notifications-panel"
        aria-label={count > 0 ? `Notifications, ${count} need attention` : "Notifications"}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="bell" size={18} />
        {count > 0 && <span className="bell-count">{count}</span>}
      </button>
      {open && (
        <div id="notifications-panel" ref={panel} className="bell-panel" role="dialog" aria-label="Notifications" tabIndex={-1}>
          <header className="bell-head">
            <strong>Needs attention</strong>
            {data && data.items.length > 1 && <button type="button" className="link" disabled={busy} onClick={() => dismiss(data.items)}>Dismiss all</button>}
          </header>
          {loadError && !data ? <p className="note note-error" role="alert">{loadError.message}</p> : !data ? <p className="muted">Loading…</p> : data.items.length === 0 ? (
            <p className="empty">Nothing needs your attention.</p>
          ) : (
            <ul className="bell-list">
              {data.items.map((n) => (
                <li key={n.key} className={`bell-item bell-item-${n.level}`}>
                  <span className={`level level-${n.level}`}>{LEVEL_LABEL[n.level]}</span>
                  <strong>{n.title}</strong>
                  <span className="muted">{n.detail}</span>
                  <span className="bell-actions">
                    <a className="link" href={n.href}>View</a>
                    <button type="button" className="link" disabled={busy} onClick={() => dismiss([n])} aria-label={`Dismiss: ${n.title}`}>Dismiss</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="note note-error" role="alert">{error}</p>}
          {data && data.dismissed > 0 && (
            <footer className="bell-foot">
              <button type="button" className="link" disabled={busy} onClick={() => act("/admin/notifications/restore")}>Show {data.dismissed} dismissed</button>
            </footer>
          )}
        </div>
      )}
    </div>
  );
}
