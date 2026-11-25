import { Fragment, useEffect, useState } from "react";
import { useApi } from "../api/hooks.js";
import type { AuditList } from "../api/types.js";
import { useAuth } from "../auth/AuthContext.js";
import { Card, ErrorNote, Skeleton } from "../components/ui.js";
import { ACTION_GROUPS, actionLabel, dayBoundary, detailLines, subjectHref } from "../lib/activity.js";
import { formatDateTime, formatInt } from "../lib/format.js";

const PAGE = 20;

export function Activity() {
  const { state } = useAuth();
  const isAdmin = state.status === "in" && state.user.role === "admin";
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<number | null>(null);

  // Wait for a pause in typing, and only start over from the first page when the search really changed.
  useEffect(() => {
    const wanted = search.trim();
    if (wanted === query) return;
    const id = setTimeout(() => { setQuery(wanted); setOffset(0); }, 250);
    return () => clearTimeout(id);
  }, [search, query]);

  const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
  if (group) params.set("action", group);
  if (query) params.set("q", query);
  const fromIso = dayBoundary(from, "from");
  const toIso = dayBoundary(to, "to");
  if (fromIso) params.set("from", fromIso);
  if (toIso) params.set("to", toIso);
  const badRange = fromIso && toIso && Date.parse(fromIso) >= Date.parse(toIso);
  const { data, error, loading } = useApi<AuditList>(isAdmin && !badRange ? `/admin/audit?${params}` : null);

  if (!isAdmin) {
    return <Card title="Activity" hideTitle><p className="empty">Only administrators can view the activity log.</p></Card>;
  }

  const reset = () => setOffset(0);
  return (
    <Card title="Activity" id="activity" hideTitle>
      <div className="filters">
        <input type="search" placeholder="Search what was done, or by whom" aria-label="Search activity" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 260 }} />
        <select aria-label="Kind of change" value={group} onChange={(e) => { setGroup(e.target.value); reset(); }}>
          <option value="">All activity</option>
          {ACTION_GROUPS.map((g) => <option key={g.prefix} value={g.prefix}>{g.label}</option>)}
        </select>
        <label className="check">From <input type="date" aria-label="From day" value={from} onChange={(e) => { setFrom(e.target.value); reset(); }} /></label>
        <label className="check">To <input type="date" aria-label="To day" value={to} onChange={(e) => { setTo(e.target.value); reset(); }} /></label>
      </div>
      {badRange && <p className="note note-error" role="alert">The last day cannot be before the first day.</p>}
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : !data ? (badRange ? null : <Skeleton height={200} />) : data.entries.length === 0 ? (
        <p className="empty">Nothing matches.</p>
      ) : (
        <div className="table-wrap" aria-busy={loading}>
          <table className="data">
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>About</th><th /></tr></thead>
            <tbody>
              {data.entries.map((e) => {
                const href = subjectHref(e.subject.type, e.subject.id);
                const hasDetails = Object.keys(e.details).length > 0;
                return (
                  <Fragment key={e.seq}>
                    <tr>
                      <td className="nowrap">{formatDateTime(e.at)}</td>
                      <td>{e.actor.email} <span className="badge badge-role">{e.actor.role}</span></td>
                      <td><strong>{actionLabel(e.action)}</strong><div className="muted">{e.summary}</div></td>
                      <td>{href ? <a className="link" href={href}>{e.subject.type.replace("_", " ")}</a> : <span className="muted">{e.subject.type}</span>}</td>
                      <td className="num">{hasDetails && <button type="button" className="btn btn-sm" aria-expanded={open === e.seq} onClick={() => setOpen(open === e.seq ? null : e.seq)} aria-label={`${open === e.seq ? "Hide" : "Show"} details of entry ${e.seq}`}>{open === e.seq ? "Hide" : "Details"}</button>}</td>
                    </tr>
                    {open === e.seq && (
                      <tr className="sub"><td /><td colSpan={4}><dl className="kv kv-left">{detailLines(e.details).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl></td></tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="pager">
        <span>{data ? `Showing ${data.entries.length === 0 ? 0 : offset + 1}–${offset + data.entries.length} of ${formatInt(data.total)}` : ""}</span>
        <button type="button" className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
        <button type="button" className="btn btn-sm" disabled={!data || offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
      </div>
    </Card>
  );
}
