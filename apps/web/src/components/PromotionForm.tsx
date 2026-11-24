import { type FormEvent, useState } from "react";
import { api } from "../api/client.js";
import { useApi } from "../api/hooks.js";
import type { Category, PromotionView } from "../api/types.js";
import { blankForm, buildPromotion, formFromPromotion, type PromoForm } from "../lib/promo.js";
import { useAction } from "../lib/useAction.js";
import { useActions } from "./Actions.js";
import { Modal } from "./Modal.js";

/** Creates a promotion, or edits `promotion`. Everything is checked here first; the server checks it again. */
export function PromotionForm({ promotion, onClose }: { promotion?: PromotionView; onClose: () => void }) {
  const { notify, refresh } = useActions();
  const { data: cats } = useApi<{ categories: Category[] }>("/categories");
  const act = useAction();
  const [f, setF] = useState<PromoForm>(() => (promotion ? formFromPromotion(promotion) : blankForm()));
  const [touched, setTouched] = useState(false);
  const set = (patch: Partial<PromoForm>) => setF((cur) => ({ ...cur, ...patch }));
  const built = buildPromotion(f);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!built.ok) return;
    const saved = await act.run((key) =>
      promotion
        ? api<PromotionView>(`/admin/promotions/${promotion.id}`, { method: "PUT", body: built.body })
        : api<PromotionView>("/admin/promotions", { method: "POST", key, body: built.body }),
    );
    if (saved) {
      notify(promotion ? `Saved ${saved.name}` : `Added ${saved.name}`);
      refresh();
      onClose();
    }
  }

  return (
    <Modal title={promotion ? `Edit ${promotion.name}` : "New promotion"} onClose={onClose} wide>
      <form className="form" onSubmit={submit} noValidate>
        <div className="form-grid">
          <label>Name<input type="text" value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={100} placeholder="Spring sale" /></label>
          <label>Coupon code <span className="muted">(optional; empty means automatic)</span><input type="text" value={f.code} onChange={(e) => set({ code: e.target.value })} maxLength={32} placeholder="SPRING10" /></label>
        </div>

        <fieldset className="variants">
          <legend>The offer</legend>
          <div className="form-grid">
            <label>Type
              <select value={f.kind} onChange={(e) => set({ kind: e.target.value as PromoForm["kind"] })}>
                <option value="percent">Percentage off</option>
                <option value="fixed">Amount off</option>
                <option value="bogo">Buy some, get some discounted</option>
              </select>
            </label>
            {f.kind === "percent" && <label>Percent off<input type="text" inputMode="decimal" value={f.percent} onChange={(e) => set({ percent: e.target.value })} placeholder="10" /></label>}
            {f.kind === "fixed" && <label>Amount off<input type="text" inputMode="decimal" value={f.fixed} onChange={(e) => set({ fixed: e.target.value })} placeholder="5.00" /></label>}
          </div>
          {f.kind === "bogo" && (
            <div className="form-grid form-grid-3">
              <label>Customer buys<input type="text" inputMode="numeric" value={f.buyQty} onChange={(e) => set({ buyQty: e.target.value })} /></label>
              <label>Then this many are discounted<input type="text" inputMode="numeric" value={f.getQty} onChange={(e) => set({ getQty: e.target.value })} /></label>
              <label>By this percent <span className="muted">(100 = free)</span><input type="text" inputMode="decimal" value={f.getPercent} onChange={(e) => set({ getPercent: e.target.value })} /></label>
            </div>
          )}
          <div className="form-grid">
            <label>Applies to
              <select value={f.target} onChange={(e) => set({ target: e.target.value as PromoForm["target"] })}>
                <option value="all">Everything in the cart</option>
                <option value="skus">Only certain items (SKUs)</option>
                <option value="categories">Only certain categories</option>
              </select>
            </label>
            {f.target === "skus" && <label>SKUs <span className="muted">(separate with commas)</span><input type="text" value={f.skus} onChange={(e) => set({ skus: e.target.value })} placeholder="TEE-RED, TEE-BLUE" /></label>}
          </div>
          {f.target === "categories" && (
            <div className="checks" role="group" aria-label="Categories">
              {cats?.categories.map((c) => (
                <label className="check" key={c.id}>
                  <input type="checkbox" checked={f.categories.includes(c.id)} onChange={(e) => set({ categories: e.target.checked ? [...f.categories, c.id] : f.categories.filter((x) => x !== c.id) })} />
                  {c.name}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        <fieldset className="variants">
          <legend>Limits <span className="muted">(all optional)</span></legend>
          <div className="form-grid form-grid-3">
            <label>Minimum spend<input type="text" inputMode="decimal" value={f.minSubtotal} onChange={(e) => set({ minSubtotal: e.target.value })} placeholder="50.00" /></label>
            <label>Total uses<input type="text" inputMode="numeric" value={f.maxUses} onChange={(e) => set({ maxUses: e.target.value })} placeholder="No limit" /></label>
            <label>Uses per customer<input type="text" inputMode="numeric" value={f.maxPerCustomer} onChange={(e) => set({ maxPerCustomer: e.target.value })} placeholder="No limit" /></label>
          </div>
          <div className="form-grid">
            <label>First day<input type="date" value={f.startsOn} onChange={(e) => set({ startsOn: e.target.value })} /></label>
            <label>Last day <span className="muted">(included)</span><input type="date" value={f.endsOn} onChange={(e) => set({ endsOn: e.target.value })} /></label>
          </div>
        </fieldset>

        <details className="more">
          <summary>How it combines with other promotions</summary>
          <div className="form-grid form-grid-3">
            <label>Priority <span className="muted">(lower goes first)</span><input type="text" inputMode="numeric" value={f.priority} onChange={(e) => set({ priority: e.target.value })} /></label>
            <label>Group <span className="muted">(only the best in a group applies)</span><input type="text" value={f.group} onChange={(e) => set({ group: e.target.value })} maxLength={64} /></label>
            <label className="check lone"><input type="checkbox" checked={f.exclusive} onChange={(e) => set({ exclusive: e.target.checked })} /> Cannot be combined with others</label>
          </div>
        </details>

        {touched && !built.ok && <ul className="note note-error problems" role="alert">{built.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        {act.error && <div className="note note-error" role="alert">{act.error}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={act.busy}>{act.busy ? "Saving…" : promotion ? "Save changes" : "Create promotion"}</button>
        </div>
      </form>
    </Modal>
  );
}
