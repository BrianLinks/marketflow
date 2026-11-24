import { useMemo, useState } from "react";
import type { SalesTrend as Trend } from "../api/types.js";
import { useApi } from "../api/hooks.js";
import { barChartLayout } from "../lib/chart.js";
import { formatCompact, formatMoney, formatMoneyAuto, monthLabel, toCsv } from "../lib/format.js";
import { Icon } from "./Icon.js";
import { Card, ErrorNote, Skeleton } from "./ui.js";

const W = 680;
const H = 300;

function download(name: string, text: string) {
  if (typeof URL.createObjectURL !== "function") return;
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function SalesTrend() {
  const [month, setMonth] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const { data, error, loading } = useApi<Trend>(month ? `/admin/analytics/sales-trend?month=${month}` : "/admin/analytics/sales-trend");

  const layout = useMemo(() => (data ? barChartLayout(data.days.map((d) => d.net.amount / 100), W, H) : null), [data]);
  const best = useMemo(() => {
    if (!data) return null;
    let at = -1;
    let top = 0;
    data.days.forEach((d, i) => { if (d.net.amount > top) { top = d.net.amount; at = i; } });
    return at < 0 ? null : at;
  }, [data]);
  const active = hover ?? best;

  const nav = (
    <>
      <div className="pill-nav" role="group" aria-label="Month">
        <button type="button" className="icon-btn" aria-label="Previous month" disabled={!data} onClick={() => data && setMonth(data.previousMonth)}><Icon name="chevronLeft" size={14} /></button>
        <span className="pill-label" aria-live="polite">{data ? monthLabel(data.month) : "…"}</span>
        <button type="button" className="icon-btn" aria-label="Next month" disabled={!data} onClick={() => data && setMonth(data.nextMonth)}><Icon name="chevronRight" size={14} /></button>
      </div>
      <button
        type="button" className="btn btn-sm" disabled={!data}
        onClick={() => data && download(`sales-${data.month}.csv`, toCsv([["Date", "Net sales", "Paid orders"], ...data.days.map((d) => [d.date, (d.net.amount / 100).toFixed(2), d.orders])]))}
      >
        Download
      </button>
    </>
  );

  return (
    <Card title="Sales Trends" actions={nav} className="sales">
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? (
        <ErrorNote error={error} />
      ) : !data || !layout ? (
        <Skeleton height={300} />
      ) : (
        <>
          <p className="chart-summary">
            <strong>{formatMoneyAuto(data.total)}</strong> net sales from <strong>{data.orders}</strong> paid orders
            {loading && <span className="muted"> · updating…</span>}
          </p>
          <div className="chart-wrap">
            <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={`Net sales by day, ${monthLabel(data.month)}. Total ${formatMoney(data.total)} from ${data.orders} paid orders.`} onMouseLeave={() => setHover(null)}>
              <defs>
                <linearGradient id="hot" x1="0" y1="1" x2="0" y2="0">
                  <stop offset="0" stopColor="#ff2fa0" />
                  <stop offset="0.55" stopColor="#c46bff" />
                  <stop offset="1" stopColor="#7aa7ff" />
                </linearGradient>
              </defs>
              {layout.ticks.map((t) => (
                <g key={t.value}>
                  <line x1={layout.plot.left} x2={layout.plot.right} y1={t.y} y2={t.y} className="grid" />
                  <text x={layout.plot.left - 8} y={t.y + 4} textAnchor="end" className="axis">{formatCompact(t.value)}</text>
                </g>
              ))}
              {layout.bars.map((b) => (
                <g key={b.index} onMouseEnter={() => setHover(b.index)}>
                  <rect x={b.x - 2} y={layout.plot.top} width={b.width + 4} height={layout.plot.bottom - layout.plot.top} fill="transparent" />
                  {b.negative ? (
                    <rect x={b.x} y={layout.plot.bottom - 3} width={b.width} height={3} rx={1.5} className="bar-negative" />
                  ) : (
                    <rect x={b.x} y={b.y} width={b.width} height={b.height} rx={2} className={b.index === active ? "bar bar-hot" : "bar"} />
                  )}
                </g>
              ))}
              {data.days.map((d, i) => {
                const dayNo = i + 1;
                const bar = layout.bars[i];
                if (!bar || !(dayNo === 1 || dayNo % 5 === 0)) return null;
                return <text key={d.date} x={bar.x + bar.width / 2} y={H - 10} textAnchor="middle" className="axis">{dayNo}</text>;
              })}
            </svg>
            {active !== null && layout.bars[active] && data.days[active] && (
              <div className="tooltip" style={{ left: `${((layout.bars[active].x + layout.bars[active].width / 2) / W) * 100}%`, top: `${(Math.max(layout.bars[active].y, 62) / H) * 100}%` }} role="status">
                <strong>{formatMoney(data.days[active].net)}</strong>
                <span>{new Date(`${data.days[active].date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })} · {data.days[active].orders} orders</span>
              </div>
            )}
          </div>
          <table className="sr-only">
            <caption>Net sales by day</caption>
            <thead><tr><th>Date</th><th>Net sales</th><th>Paid orders</th></tr></thead>
            <tbody>{data.days.map((d) => <tr key={d.date}><td>{d.date}</td><td>{formatMoney(d.net)}</td><td>{d.orders}</td></tr>)}</tbody>
          </table>
        </>
      )}
    </Card>
  );
}
