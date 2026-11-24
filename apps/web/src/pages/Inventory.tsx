import { useMemo, useState } from "react";
import { api } from "../api/client.js";
import { useApi } from "../api/hooks.js";
import type { OutboxMessage, PurchaseOrder, StockItem, StockList } from "../api/types.js";
import { useActions } from "../components/Actions.js";
import { RestockDialog, useSupplierContact } from "../components/RestockDialog.js";
import { Card, ErrorNote, Skeleton } from "../components/ui.js";
import { formatDateTime } from "../lib/format.js";
import { useAction } from "../lib/useAction.js";

const STATUS: Record<string, string> = { out: "Out of stock", critical: "Critical", low: "Low", ok: "OK" };

function PurchaseOrders() {
  const { data, error } = useApi<{ purchaseOrders: PurchaseOrder[] }>("/admin/purchase-orders?limit=20");
  const { notify, refresh } = useActions();
  const act = useAction();
  async function change(po: PurchaseOrder, what: "receive" | "cancel") {
    const done = await act.run(() => api<PurchaseOrder>(`/admin/purchase-orders/${po.id}/${what}`, { method: "POST" }));
    if (done) { notify(what === "receive" ? `Received ${po.qty} × ${po.sku}` : `Cancelled the order for ${po.sku}`); refresh(); }
  }
  return (
    <Card title="Purchase orders" id="purchase-orders">
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : !data ? <Skeleton height={80} /> : data.purchaseOrders.length === 0 ? (
        <p className="empty">Nothing is on order. Use “Restock” on any item to create one.</p>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>SKU</th><th className="num">Qty</th><th>Status</th><th>Ordered</th><th /></tr></thead>
            <tbody>
              {data.purchaseOrders.map((po) => (
                <tr key={po.id}>
                  <td>{po.sku}</td><td className="num">{po.qty}</td>
                  <td><span className={`badge badge-po-${po.status}`}>{po.status === "ordered" ? "On its way" : po.status === "received" ? "Received" : "Cancelled"}</span></td>
                  <td className="nowrap">{formatDateTime(po.createdAt)}</td>
                  <td className="num">
                    {po.status === "ordered" && (
                      <span className="card-actions" style={{ justifyContent: "flex-end" }}>
                        <button type="button" className="btn btn-sm" disabled={act.busy} onClick={() => change(po, "cancel")} aria-label={`Cancel the order for ${po.sku}`}>Cancel</button>
                        <button type="button" className="btn btn-sm btn-primary" disabled={act.busy} onClick={() => change(po, "receive")} aria-label={`Mark received: ${po.sku}`}>Mark received</button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {act.error && <div className="note note-error" role="alert">{act.error}</div>}
    </Card>
  );
}

function Outbox() {
  const { data, error } = useApi<{ messages: OutboxMessage[] }>("/admin/outbox?limit=10");
  return (
    <Card title="Supplier outbox" id="outbox" actions={<span className="muted">Drafts only — nothing is emailed</span>}>
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : !data ? <Skeleton height={60} /> : data.messages.length === 0 ? (
        <p className="empty">No messages yet. Use “Contact Supplier” to draft a restock request.</p>
      ) : (
        <ul className="messages">
          {data.messages.map((m) => (
            <li key={m.id}>
              <details>
                <summary><strong>{m.subject}</strong> <span className="muted">to {m.recipient} · {formatDateTime(m.createdAt)}</span></summary>
                <pre>{m.body}</pre>
              </details>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function Inventory() {
  const { data, error } = useApi<StockList>("/admin/stock");
  const [needsAttention, setNeedsAttention] = useState(false);
  const [query, setQuery] = useState("");
  const [restock, setRestock] = useState<StockItem | null>(null);
  const { contact, pending } = useSupplierContact();

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.items ?? [])
      .filter((i) => (!needsAttention || i.severity !== "ok") && (q === "" || i.sku.toLowerCase().includes(q) || i.label.toLowerCase().includes(q)))
      .sort((a, b) => Number(a.severity === "ok") - Number(b.severity === "ok") || a.available - b.available);
  }, [data, needsAttention, query]);

  return (
    <div className="stack">
      <Card title="Stock" id="stock" actions={
        <>
          <label className="check"><input type="checkbox" checked={needsAttention} onChange={(e) => setNeedsAttention(e.target.checked)} /> Needs attention only</label>
          <input type="search" placeholder="Search SKU or name" aria-label="Search stock" value={query} onChange={(e) => setQuery(e.target.value)} style={{ width: 180 }} />
        </>
      }>
        {error && data && <ErrorNote error={error} stale />}
        {error && !data ? <ErrorNote error={error} /> : !data ? <Skeleton height={200} /> : rows.length === 0 ? (
          <p className="empty">Nothing matches.</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Item</th><th>SKU</th><th className="num">Available</th><th className="num">Held</th><th className="num">On order</th><th className="num">Sells/day</th><th className="num">Days left</th><th>Status</th><th /></tr></thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.sku}>
                    <td>{i.label}</td><td><code>{i.sku}</code></td>
                    <td className="num">{i.available}</td><td className="num">{i.reserved}</td><td className="num">{i.onOrder}</td>
                    <td className="num">{+i.soldPerDay.toFixed(1)}</td><td className="num">{i.daysOfCover === null ? "—" : i.daysOfCover}</td>
                    <td><span className={`badge badge-stock-${i.severity}`}>{STATUS[i.severity]}</span></td>
                    <td className="num">
                      <span className="card-actions" style={{ justifyContent: "flex-end" }}>
                        <button type="button" className="btn btn-sm" disabled={pending === i.sku} onClick={() => void contact(i)} aria-label={`Contact supplier about ${i.label}`}>Contact</button>
                        <button type="button" className={i.severity === "ok" ? "btn btn-sm" : "btn btn-sm btn-primary"} onClick={() => setRestock(i)} aria-label={`Restock ${i.label}`}>Restock</button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {restock && <RestockDialog item={restock} onClose={() => setRestock(null)} />}
      </Card>
      <PurchaseOrders />
      <Outbox />
    </div>
  );
}
