import { useState } from "react";
import { useApi } from "../api/hooks.js";
import type { OrderList, OrderState } from "../api/types.js";
import { OrderDrawer } from "../components/OrderDrawer.js";
import { Card, ErrorNote, Skeleton, StateBadge } from "../components/ui.js";
import { formatDate, formatMoney } from "../lib/format.js";

const PAGE = 15;
const TABS: Array<{ label: string; state: OrderState | null }> = [
  { label: "All", state: null },
  { label: "Awaiting shipment", state: "paid" },
  { label: "Awaiting payment", state: "reserved" },
  { label: "Shipped", state: "fulfilled" },
  { label: "Returned", state: "returned" },
  { label: "Cancelled", state: "cancelled" },
];

export function Orders({ openId }: { openId?: string | undefined }) {
  const [state, setState] = useState<OrderState | null>(null);
  const [offset, setOffset] = useState(0);
  const { data, error, loading } = useApi<OrderList>(`/orders?limit=${PAGE}&offset=${offset}${state ? `&state=${state}` : ""}`);

  return (
    <Card title="Orders" id="orders" hideTitle>
      <div className="tabs" role="group" aria-label="Filter by status">
        {TABS.map((t) => (
          <button key={t.label} type="button" className="tab" aria-pressed={state === t.state} onClick={() => { setState(t.state); setOffset(0); }}>{t.label}</button>
        ))}
      </div>
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : !data ? (
        <><Skeleton height={36} /><Skeleton height={36} /><Skeleton height={36} /></>
      ) : data.orders.length === 0 ? (
        <p className="empty">No orders here.</p>
      ) : (
        <div className="table-wrap" aria-busy={loading}>
          <table className="data">
            <thead><tr><th>Order</th><th>Customer</th><th>Status</th><th className="num">Items</th><th className="num">Total</th><th>Placed</th></tr></thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.id} className="clickable" tabIndex={0} onClick={() => { window.location.hash = `#/orders/${o.id}`; }} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), (window.location.hash = `#/orders/${o.id}`))} aria-label={`Open order ${o.id.slice(-8)}`}>
                  <td><code>{o.id.slice(-8)}</code></td>
                  <td>{o.customerEmail ?? <span className="muted">—</span>}</td>
                  <td><StateBadge state={o.state} /></td>
                  <td className="num">{o.lines.reduce((s, l) => s + l.qty, 0)}</td>
                  <td className="num">{formatMoney(o.payable)}</td>
                  <td>{o.history[0] ? formatDate(o.history[0].at) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="pager">
        <span>{data ? `Showing ${data.orders.length === 0 ? 0 : offset + 1}–${offset + data.orders.length}` : ""}</span>
        <button type="button" className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
        <button type="button" className="btn btn-sm" disabled={!data || data.orders.length < PAGE} onClick={() => setOffset(offset + PAGE)}>Next</button>
      </div>
      {openId && <OrderDrawer id={openId} onClose={() => { window.location.hash = "#/orders"; }} />}
    </Card>
  );
}
