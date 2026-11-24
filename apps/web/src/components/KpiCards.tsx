import type { Kpis } from "../api/types.js";
import { useApi } from "../api/hooks.js";
import { formatInt, formatMoneyAuto } from "../lib/format.js";
import { Icon, type IconName } from "./Icon.js";
import { Delta, ErrorNote, Skeleton } from "./ui.js";

interface CardSpec {
  label: string;
  icon: IconName;
  tone: string;
  value: string;
  delta?: number | null;
  sub: string;
}

function specs(k: Kpis): CardSpec[] {
  return [
    { label: "Products live", icon: "box", tone: "blue", value: formatInt(k.productsLive.value), sub: `${formatInt(k.productsLive.skus)} SKUs on sale` },
    {
      label: "Low stock items", icon: "alert", tone: "red", value: formatInt(k.lowStock.count),
      sub: k.lowStock.outOfStock > 0 ? `${k.lowStock.outOfStock} out of stock now` : `Under ${k.lowStock.thresholdDays} days of cover`,
    },
    {
      label: "Monthly revenue", icon: "dollar", tone: "green", value: formatMoneyAuto(k.monthlyRevenue.amount), delta: k.monthlyRevenue.changePct,
      sub: `Last month: ${formatMoneyAuto(k.monthlyRevenue.previousMonthTotal)}`,
    },
    { label: "Orders awaiting", icon: "inbox", tone: "orange", value: formatInt(k.ordersAwaiting.count), sub: `New orders today: ${formatInt(k.ordersAwaiting.newToday)}` },
  ];
}

export function KpiCards() {
  const { data, error } = useApi<Kpis>("/admin/analytics/kpis");
  return (
    <section className="card kpi-strip" aria-label="Key figures">
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? (
        <ErrorNote error={error} />
      ) : (
        <div className="kpi-grid">
          {(data ? specs(data) : [null, null, null, null]).map((c, i) => (
            <div className="kpi" key={c?.label ?? i}>
              {c ? (
                <>
                  <div className="kpi-top">
                    <span className="kpi-label">{c.label}</span>
                    <span className={`kpi-icon tone-${c.tone}`}><Icon name={c.icon} size={16} /></span>
                  </div>
                  <div className="kpi-value">
                    <strong>{c.value}</strong>
                    <Delta pct={c.delta ?? null} label={`${c.label} versus the same days last month`} />
                  </div>
                  <div className="kpi-sub">{c.sub}</div>
                </>
              ) : (
                <><Skeleton height={14} width="60%" /><Skeleton height={30} width="45%" /><Skeleton height={12} width="70%" /></>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
