import type { ReactNode } from "react";
import type { ApiError } from "../api/client.js";
import { formatDelta } from "../lib/format.js";
import { useActions } from "./Actions.js";

export function Card({ title, actions, children, className = "", id, hideTitle = false }: { title: string; actions?: ReactNode; children: ReactNode; className?: string; id?: string; hideTitle?: boolean }) {
  const headingId = `${id ?? title.toLowerCase().replace(/\W+/g, "-")}-title`;
  return (
    <section className={`card ${className}`} aria-labelledby={headingId}>
      <header className={hideTitle ? "card-head card-head-quiet" : "card-head"}>
        <h2 id={headingId} className={hideTitle ? "sr-only" : undefined}>{title}</h2>
        {actions && <div className="card-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function Skeleton({ height = 16, width = "100%" }: { height?: number; width?: number | string }) {
  return <div className="skeleton" style={{ height, width }} aria-hidden="true" />;
}

/** `stale` means older figures are still on screen below this note. */
export function ErrorNote({ error, stale = false }: { error: ApiError; stale?: boolean }) {
  const { refresh } = useActions();
  return (
    <div className="note note-error" role="alert">
      <span>{error.message}{stale ? " The figures below are from the last time they loaded." : ""}</span>
      <button type="button" className="link" onClick={refresh}>Try again</button>
    </div>
  );
}

/** "+6.4%" in green, "−2.1%" in red; nothing at all when there is no earlier period to compare with. */
export function Delta({ pct, label }: { pct: number | null; label?: string }) {
  const d = formatDelta(pct);
  if (d.tone === "none") return null;
  return (
    <span className={`delta delta-${d.tone}`} aria-label={`${label ?? "Change"}: ${d.text}`}>
      {d.text}
    </span>
  );
}

const STATE_LABEL: Record<string, string> = {
  cart: "Cart", reserved: "Awaiting payment", paid: "Paid", fulfilled: "Shipped", cancelled: "Cancelled", returned: "Returned",
};
export function StateBadge({ state }: { state: string }) {
  return <span className={`badge badge-${state}`}>{STATE_LABEL[state] ?? state}</span>;
}
export const stateLabel = (state: string): string => STATE_LABEL[state] ?? state;
