import { Fragment, type FormEvent, useState } from "react";
import { api } from "../api/client.js";
import { useApi } from "../api/hooks.js";
import type { Category, ProductView, VariantView } from "../api/types.js";
import { useActions } from "../components/Actions.js";
import { Modal } from "../components/Modal.js";
import { ProductForm } from "../components/ProductForm.js";
import { Card, ErrorNote, Skeleton } from "../components/ui.js";
import { formatMoney } from "../lib/format.js";
import { minorToInput, parseMoneyInput } from "../lib/money-input.js";
import { useAction } from "../lib/useAction.js";

function PriceDialog({ variant, onClose }: { variant: VariantView; onClose: () => void }) {
  const { notify, refresh } = useActions();
  const act = useAction();
  const [text, setText] = useState(variant.price ? minorToInput(variant.price.amount) : "");
  const parsed = parseMoneyInput(text);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!parsed.ok) return;
    const done = await act.run(() => api(`/variants/${variant.sku}/price`, { method: "PATCH", body: { priceMinor: parsed.minor } }));
    if (done) { notify(`New price for ${variant.sku}: ${formatMoney({ amount: parsed.minor, currency: variant.price?.currency ?? "USD" })}`); refresh(); onClose(); }
  }
  return (
    <Modal title={`Change price of ${variant.sku}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p className="muted">The new price applies from now. Carts that already hold this item keep the price the customer saw.</p>
        <label>New price<input type="text" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!parsed.ok} aria-describedby="price-hint" /></label>
        <span id="price-hint" className="muted">{parsed.ok ? "" : parsed.reason}</span>
        {act.error && <div className="note note-error" role="alert">{act.error}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!parsed.ok || act.busy}>{act.busy ? "Saving…" : "Save price"}</button>
        </div>
      </form>
    </Modal>
  );
}

function priceRange(p: ProductView): string {
  const prices = p.variants.flatMap((v) => (v.price ? [v.price] : []));
  if (prices.length === 0) return "—";
  const lo = prices.reduce((a, b) => (b.amount < a.amount ? b : a));
  const hi = prices.reduce((a, b) => (b.amount > a.amount ? b : a));
  return lo.amount === hi.amount ? formatMoney(lo) : `${formatMoney(lo)} – ${formatMoney(hi)}`;
}

export function Products({ creating = false }: { creating?: boolean }) {
  const { data, error } = useApi<{ products: ProductView[] }>("/admin/products?limit=100");
  const { data: cats } = useApi<{ categories: Category[] }>("/categories");
  const { notify, refresh } = useActions();
  const toggle = useAction();
  const [open, setOpen] = useState<string | null>(null);
  const [pricing, setPricing] = useState<VariantView | null>(null);
  const catName = (id: string) => cats?.categories.find((c) => c.id === id)?.name ?? "—";

  async function setActive(p: ProductView, active: boolean) {
    const done = await toggle.run(() => api(`/products/${p.id}`, { method: "PATCH", body: { active } }));
    if (done) { notify(`${p.name} is now ${active ? "on sale" : "hidden from customers"}`); refresh(); }
  }

  return (
    <Card title="Products" id="products" hideTitle>
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : !data ? <Skeleton height={200} /> : data.products.length === 0 ? (
        <p className="empty">No products yet. Add your first one.</p>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th /><th>Product</th><th>Category</th><th className="num">Versions</th><th className="num">Price</th><th>Status</th><th /></tr></thead>
            <tbody>
              {data.products.map((p) => (
                <Fragment key={p.id}>
                  <tr>
                    <td><button type="button" className="icon-btn" aria-expanded={open === p.id} aria-label={`${open === p.id ? "Hide" : "Show"} versions of ${p.name}`} onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? "−" : "+"}</button></td>
                    <td><strong>{p.name}</strong></td><td>{catName(p.categoryId)}</td>
                    <td className="num">{p.variants.length}</td><td className="num">{priceRange(p)}</td>
                    <td><span className={`badge ${p.active ? "badge-fulfilled" : "badge-cancelled"}`}>{p.active ? "On sale" : "Hidden"}</span></td>
                    <td className="num"><button type="button" className="btn btn-sm" disabled={toggle.busy} onClick={() => setActive(p, !p.active)} aria-label={`${p.active ? "Hide" : "Show"} ${p.name}`}>{p.active ? "Hide" : "Show"}</button></td>
                  </tr>
                  {open === p.id && p.variants.map((v) => (
                    <tr key={v.sku} className="sub">
                      <td />
                      <td colSpan={2}><code>{v.sku}</code> <span className="muted">{Object.values(v.attributes).join(" · ")}</span></td>
                      <td className="num muted">{v.weightGrams} g · {v.taxCategory}</td>
                      <td className="num">{v.price ? formatMoney(v.price) : "—"}</td>
                      <td />
                      <td className="num"><button type="button" className="btn btn-sm" onClick={() => setPricing(v)} aria-label={`Change price of ${v.sku}`}>Change price</button></td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {toggle.error && <div className="note note-error" role="alert">{toggle.error}</div>}
      {pricing && <PriceDialog variant={pricing} onClose={() => setPricing(null)} />}
      {creating && <ProductForm onClose={() => { window.location.hash = "#/products"; }} />}
    </Card>
  );
}
