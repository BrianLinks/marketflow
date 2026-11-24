import { useState } from "react";
import { api } from "../api/client.js";
import { useApi } from "../api/hooks.js";
import type { OrderView, RefundSummary } from "../api/types.js";
import { formatDateTime, formatMoney } from "../lib/format.js";
import { useAction } from "../lib/useAction.js";
import { useActions } from "./Actions.js";
import { Modal } from "./Modal.js";
import { ErrorNote, Skeleton, StateBadge, stateLabel } from "./ui.js";

function ReturnForm({ order, onDone }: { order: OrderView; onDone: () => void }) {
  const { notify, refresh } = useActions();
  const act = useAction();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [condition, setCondition] = useState<Record<string, "resellable" | "damaged">>({});
  const items = order.lines
    .map((l) => ({ sku: l.sku, qty: Number(qty[l.sku] ?? 0), condition: condition[l.sku] ?? "resellable" }))
    .filter((i) => i.qty > 0);
  const valid = items.length > 0 && order.lines.every((l) => Number.isInteger(Number(qty[l.sku] ?? 0)) && Number(qty[l.sku] ?? 0) >= 0 && Number(qty[l.sku] ?? 0) <= l.qty);

  return (
    <form className="form" onSubmit={async (e) => {
      e.preventDefault();
      if (!valid) return;
      const done = await act.run((key) => api<{ return: { netRefund: { amount: number; currency: string } } }>(`/orders/${order.id}/returns`, { method: "POST", key, body: { items } }));
      if (done) { notify(`Refunded ${formatMoney(done.return.netRefund)}`); refresh(); onDone(); }
    }}>
      <table className="data">
        <thead><tr><th>Item</th><th className="num">Bought</th><th>Returning</th><th>Condition</th></tr></thead>
        <tbody>
          {order.lines.map((l) => (
            <tr key={l.sku}>
              <td>{l.sku}</td>
              <td className="num">{l.qty}</td>
              <td><input type="number" min={0} max={l.qty} step={1} value={qty[l.sku] ?? ""} placeholder="0" aria-label={`Units of ${l.sku} coming back`} onChange={(e) => setQty({ ...qty, [l.sku]: e.target.value })} style={{ width: 72 }} /></td>
              <td>
                <select aria-label={`Condition of returned ${l.sku}`} value={condition[l.sku] ?? "resellable"} onChange={(e) => setCondition({ ...condition, [l.sku]: e.target.value as "resellable" | "damaged" })}>
                  <option value="resellable">Resellable (goes back on the shelf)</option>
                  <option value="damaged">Damaged (refund only)</option>
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {act.error && <div className="note note-error" role="alert">{act.error}</div>}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onDone}>Back</button>
        <button type="submit" className="btn btn-primary" disabled={!valid || act.busy}>{act.busy ? "Refunding…" : "Refund selected items"}</button>
      </div>
    </form>
  );
}

export function OrderDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { notify, refresh } = useActions();
  const { data: order, error } = useApi<OrderView>(`/orders/${id}`);
  const hasMoney = order && ["paid", "fulfilled", "cancelled", "returned"].includes(order.state);
  const { data: refunds } = useApi<RefundSummary>(hasMoney ? `/orders/${id}/refunds` : null);
  const ship = useAction();
  const cancel = useAction();
  const [returning, setReturning] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  async function post(a: ReturnType<typeof useAction>, path: string, message: string) {
    const done = await a.run((key) => api<OrderView>(`/orders/${id}/${path}`, { method: "POST", key }));
    if (done) { notify(message); refresh(); setConfirmCancel(false); }
  }

  return (
    <Modal title={order ? `Order ${order.id.slice(-8)}` : "Order"} onClose={onClose} wide>
      {error ? <ErrorNote error={error} /> : !order ? <Skeleton height={200} /> : returning ? (
        <ReturnForm order={order} onDone={() => setReturning(false)} />
      ) : (
        <div className="drawer-grid">
          <div className="page-head" style={{ margin: 0 }}>
            <div>
              <StateBadge state={order.state} />
              <div className="muted" style={{ marginTop: 4 }}>{order.customerEmail ?? order.customerId ?? "No customer"}</div>
            </div>
            <div className="form-actions" style={{ margin: 0 }}>
              {order.state === "paid" && <button type="button" className="btn btn-primary" disabled={ship.busy} onClick={() => post(ship, "fulfill", "Marked as shipped")}>{ship.busy ? "Saving…" : "Mark as shipped"}</button>}
              {order.state === "fulfilled" && <button type="button" className="btn btn-primary" onClick={() => setReturning(true)}>Process a return</button>}
              {["cart", "reserved", "paid"].includes(order.state) && !confirmCancel && <button type="button" className="btn" onClick={() => setConfirmCancel(true)}>Cancel order</button>}
            </div>
          </div>

          {confirmCancel && (
            <div className="note note-error" role="alertdialog" aria-label="Confirm cancel">
              <span>{order.state === "paid" ? `Cancel and refund ${formatMoney(order.payable)} in full?` : "Cancel this order and release its stock?"}</span>
              <span className="card-actions">
                <button type="button" className="btn btn-sm" onClick={() => setConfirmCancel(false)}>Keep it</button>
                <button type="button" className="btn btn-sm btn-primary" disabled={cancel.busy} onClick={() => post(cancel, "cancel", "Order cancelled")}>{cancel.busy ? "Cancelling…" : "Yes, cancel"}</button>
              </span>
            </div>
          )}
          {(ship.error || cancel.error) && <div className="note note-error" role="alert">{ship.error ?? cancel.error}</div>}

          <table className="data">
            <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Total</th></tr></thead>
            <tbody>{order.lines.map((l) => <tr key={l.sku}><td>{l.sku}</td><td className="num">{l.qty}</td><td className="num">{formatMoney(l.unitPrice)}</td><td className="num">{formatMoney(l.lineTotal)}</td></tr>)}</tbody>
          </table>

          <dl className="kv">
            <dt>Items</dt><dd>{formatMoney(order.quote?.subtotal ?? order.subtotal)}</dd>
            {order.quote && order.quote.discountTotal.amount > 0 && (<><dt>Discount{order.quote.appliedPromotions.length ? ` (${order.quote.appliedPromotions.map((p) => p.name).join(", ")})` : ""}</dt><dd>−{formatMoney(order.quote.discountTotal)}</dd></>)}
            {order.quote && (<><dt>Shipping</dt><dd>{formatMoney(order.quote.shipping)}</dd><dt>Tax</dt><dd>{formatMoney(order.quote.taxTotal)}</dd></>)}
            <dt className="total">Total</dt><dd className="total">{formatMoney(order.payable)}</dd>
          </dl>

          {refunds && refunds.refunded.amount > 0 && (
            <dl className="kv" aria-label="Refunds">
              <dt>Paid</dt><dd>{formatMoney(refunds.captured)}</dd>
              <dt>Refunded ({refunds.returnedUnits} of {refunds.purchasedUnits} items back)</dt><dd>−{formatMoney(refunds.refunded)}</dd>
              <dt className="total">Shop kept</dt><dd className="total">{formatMoney(refunds.kept)}</dd>
            </dl>
          )}

          <div>
            <h3 style={{ fontSize: 13.5, marginBottom: 6 }}>History</h3>
            <ul className="timeline">
              {order.history.map((h, i) => <li key={i}><StateBadge state={h.to} /> <span className="muted">{formatDateTime(h.at)}</span></li>)}
            </ul>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>Status: {stateLabel(order.state)} · Order id {order.id}</p>
        </div>
      )}
    </Modal>
  );
}
