import type { Segments } from "../api/types.js";
import { useApi } from "../api/hooks.js";
import { formatInt, formatPct } from "../lib/format.js";
import { Card, ErrorNote, Skeleton } from "./ui.js";

export function CustomerSegments() {
  const { data, error } = useApi<Segments>("/admin/analytics/customer-segments");
  return (
    <Card title="Customer Segments" className="segments" actions={data ? <span className="muted">{formatInt(data.total)} customers</span> : undefined}>
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : !data ? (
        <><Skeleton height={22} /><Skeleton height={22} /><Skeleton height={22} /></>
      ) : data.total === 0 ? (
        <p className="empty">No customers have signed up yet.</p>
      ) : (
        <ul className="seg-list">
          {data.segments.map((s) => (
            <li key={s.key} className="seg" title={s.description}>
              <span className="seg-label">{s.label}</span>
              <div className="seg-bar" role="img" aria-label={`${s.label}: ${s.count} customers, ${formatPct(s.sharePct)}`}>
                <div className={`seg-fill seg-${s.key}`} style={{ width: `${Math.max(s.count > 0 ? 2 : 0, s.sharePct)}%` }} />
              </div>
              <span className="seg-pct">{formatPct(s.sharePct)}</span>
              <span className={`pill ${s.newThisWeek > 0 ? "pill-up" : ""}`}>{s.newThisWeek > 0 ? `+${s.newThisWeek} this week` : "none new"}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
