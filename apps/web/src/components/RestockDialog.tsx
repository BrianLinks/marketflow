import { type FormEvent, useRef, useState } from "react";
import { api, ApiError, newKey } from "../api/client.js";
import type { StockItem } from "../api/types.js";
import { useActions } from "./Actions.js";
import { Modal } from "./Modal.js";

/** Orders more of one SKU. One idempotency key per dialog, so a double click or a retry cannot order twice. */
export function RestockDialog({ item, onClose }: { item: StockItem; onClose: () => void }) {
  const { refresh, notify } = useActions();
  const [qty, setQty] = useState(String(item.suggestedQty && item.suggestedQty > 0 ? item.suggestedQty : 10));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(newKey());
  const n = Number(qty);
  const valid = qty.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= 1_000_000;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api("/admin/purchase-orders", { method: "POST", key: key.current, body: { sku: item.sku, qty: n } });
      notify(`Ordered ${n} × ${item.label}`);
      refresh();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
      setBusy(false);
    }
  }

  return (
    <Modal title={`Restock ${item.label}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <dl className="facts">
          <div><dt>Available now</dt><dd>{item.available}</dd></div>
          <div><dt>Selling</dt><dd>{item.soldPerDay} a day</dd></div>
          <div><dt>Cover</dt><dd>{item.daysOfCover === null ? "no recent sales" : `${item.daysOfCover} days`}</dd></div>
          <div><dt>Already on order</dt><dd>{item.onOrder}</dd></div>
        </dl>
        {item.suggestedQty !== null && (
          <p className="muted">
            {item.suggestedQty > 0 ? `About ${item.suggestedQty} more would cover the next 30 days.` : "What is already on order covers the next 30 days."}
          </p>
        )}
        <label>
          Quantity to order
          <input
            type="number" inputMode="numeric" min={1} max={1_000_000} step={1} value={qty}
            onChange={(e) => { setQty(e.target.value); key.current = newKey(); }}
            aria-invalid={!valid}
          />
        </label>
        {error && <div className="note note-error" role="alert">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!valid || busy}>{busy ? "Ordering…" : "Create purchase order"}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Drafts a restock request into the local outbox (nothing is emailed). */
export function useSupplierContact(): { contact: (item: StockItem) => Promise<void>; pending: string | null } {
  const { notify, refresh } = useActions();
  const [pending, setPending] = useState<string | null>(null);
  async function contact(item: StockItem) {
    if (pending) return;
    setPending(item.sku);
    try {
      await api("/admin/supplier-messages", { method: "POST", key: newKey(), body: { sku: item.sku } });
      notify(`Restock request for ${item.label} saved to the outbox`);
      refresh();
    } catch (err) {
      notify(err instanceof ApiError ? err.message : "Something went wrong", "error");
    } finally {
      setPending(null);
    }
  }
  return { contact, pending };
}
