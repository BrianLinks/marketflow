import { useState } from "react";
import type { PromotionStats } from "../api/types.js";
import { useApi } from "../api/hooks.js";
import { formatInt, formatMoneyAuto, formatPct } from "../lib/format.js";
import { Icon } from "./Icon.js";
import { Modal } from "./Modal.js";
import { Card, Delta, ErrorNote, Skeleton } from "./ui.js";

interface Settings {
  pricesIncludeTax: boolean;
  taxRules: Array<{ name: string; region: string; category: string; rateBps: number }>;
  shippingMethods: Array<{ id: string; name: string; regions: string[]; tiers: Array<{ upToGrams: number; feeMinor: number }>; freeOverNetMinor?: number }>;
  promotions: Array<{ id: string; name: string; code?: string; maxUses?: number; maxUsesPerCustomer?: number; minSubtotalMinor?: number; effect: { type: string; bps?: number; amountMinor?: number; buyQty?: number; getQty?: number; getBps?: number } }>;
  returns?: { windowDays: number; restockingFeeBps: number; refundShippingOnFullReturn: boolean };
}

const pct = (bps: number) => `${+(bps / 100).toFixed(2)}%`;
const money = (minor: number, currency: string) => formatMoneyAuto({ amount: minor, currency });

export function describePromotion(p: Settings["promotions"][number], currency: string): string {
  const e = p.effect;
  const what = e.type === "percent" ? `${pct(e.bps ?? 0)} off` : e.type === "fixed" ? `${money(e.amountMinor ?? 0, currency)} off` : `Buy ${e.buyQty}, get ${e.getQty} at ${pct(e.getBps ?? 0)} off`;
  const rules = [p.minSubtotalMinor ? `from ${money(p.minSubtotalMinor, currency)}` : "", p.maxUses ? `${p.maxUses} uses in total` : "", p.maxUsesPerCustomer ? `${p.maxUsesPerCustomer} per customer` : ""].filter(Boolean);
  return [what, ...rules].join(" · ");
}

function RulesDialog({ onClose }: { onClose: () => void }) {
  const { data, error } = useApi<Settings>("/admin/pricing");
  const currency = "USD";
  return (
    <Modal title="Pricing rules" onClose={onClose} wide>
      {error ? <ErrorNote error={error} /> : !data ? <Skeleton height={160} /> : (
        <div className="rules">
          <h3>Promotions</h3>
          {data.promotions.length === 0 ? <p className="muted">No promotions are set up.</p> : (
            <ul>{data.promotions.map((p) => <li key={p.id}><strong>{p.name}</strong>{p.code && <code>{p.code}</code>}<span className="muted">{describePromotion(p, currency)}</span></li>)}</ul>
          )}
          <h3>Tax {data.pricesIncludeTax && <small className="muted">(prices include tax)</small>}</h3>
          {data.taxRules.length === 0 ? <p className="muted">No tax is charged.</p> : (
            <ul>{data.taxRules.map((t, i) => <li key={i}><strong>{t.name}</strong><span className="muted">{pct(t.rateBps)} · {t.region} · {t.category}</span></li>)}</ul>
          )}
          <h3>Shipping</h3>
          <ul>{data.shippingMethods.map((m) => (
            <li key={m.id}><strong>{m.name}</strong><span className="muted">{m.regions.join(", ")} · {m.tiers.map((t) => `up to ${t.upToGrams} g: ${money(t.feeMinor, currency)}`).join(", ")}{m.freeOverNetMinor ? ` · free over ${money(m.freeOverNetMinor, currency)}` : ""}</span></li>
          ))}</ul>
          {data.returns && (<><h3>Returns</h3><p className="muted">{data.returns.windowDays} days · restocking fee {pct(data.returns.restockingFeeBps)} · shipping {data.returns.refundShippingOnFullReturn ? "refunded with the last item" : "not refunded"}</p></>)}
        </div>
      )}
    </Modal>
  );
}

export function PromotionPerformance() {
  const [days, setDays] = useState(7);
  const [rules, setRules] = useState(false);
  const { data, error } = useApi<PromotionStats>(`/admin/analytics/promotions?days=${days}`);

  const select = (
    <label className="select">
      <span className="sr-only">Time window</span>
      <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
        <option value={7}>Last 7 days</option>
        <option value={30}>Last 30 days</option>
        <option value={90}>Last 90 days</option>
      </select>
      <Icon name="chevronDown" size={14} />
    </label>
  );

  const tiles = data
    ? [
        { label: "Coupon usage", value: formatPct(data.couponUsage.ratePct), delta: data.couponUsage.changePct, sub: `On ${formatInt(data.couponUsage.promoOrders)} of ${formatInt(data.couponUsage.paidOrders)} paid orders` },
        { label: "Cart to paid", value: formatPct(data.conversion.ratePct), delta: data.conversion.changePct, sub: `${formatInt(data.conversion.cartsPaid)} of ${formatInt(data.conversion.cartsCreated)} carts` },
        { label: "Promo revenue", value: formatMoneyAuto(data.revenue.amount), delta: data.revenue.changePct, sub: `From ${formatInt(data.revenue.orders)} orders` },
        { label: "Avg discount", value: formatMoneyAuto(data.avgDiscount.amount), delta: data.avgDiscount.changePct, sub: `Per promo order, vs last ${data.days} days` },
      ]
    : [];

  return (
    <Card title="Promotion Performance" actions={select} className="promo">
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : (
        <div className="tiles">
          {data ? tiles.map((t) => (
            <div className="tile" key={t.label}>
              <span className="tile-label">{t.label}</span>
              <div className="tile-value"><strong>{t.value}</strong><Delta pct={t.delta} label={`${t.label} versus the previous ${days} days`} /></div>
              <span className="tile-sub">{t.sub}</span>
            </div>
          )) : [0, 1, 2, 3].map((i) => <div className="tile" key={i}><Skeleton height={14} width="55%" /><Skeleton height={28} width="45%" /><Skeleton height={12} width="75%" /></div>)}
        </div>
      )}
      <button type="button" className="btn-outline" onClick={() => setRules(true)}>View pricing rules <Icon name="arrow" size={14} /></button>
      {rules && <RulesDialog onClose={() => setRules(false)} />}
    </Card>
  );
}
