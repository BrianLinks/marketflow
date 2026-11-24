import { useState } from "react";
import { api } from "../api/client.js";
import { useApi } from "../api/hooks.js";
import type { PromotionStatus, PromotionView } from "../api/types.js";
import { useAuth } from "../auth/AuthContext.js";
import { useActions } from "../components/Actions.js";
import { Icon } from "../components/Icon.js";
import { Modal } from "../components/Modal.js";
import { PromotionForm } from "../components/PromotionForm.js";
import { Card, ErrorNote, Skeleton } from "../components/ui.js";
import { formatMoney } from "../lib/format.js";
import { describeOffer, describeWindow } from "../lib/promo.js";
import { useAction } from "../lib/useAction.js";

const STATUS: Record<PromotionStatus, string> = { live: "Live", paused: "Paused", scheduled: "Scheduled", ended: "Ended", used_up: "Used up" };

function ConfirmDelete({ promotion, onClose }: { promotion: PromotionView; onClose: () => void }) {
  const { notify, refresh } = useActions();
  const act = useAction();
  async function go() {
    const done = await act.run(() => api(`/admin/promotions/${promotion.id}`, { method: "DELETE" }));
    if (done) { notify(`Deleted ${promotion.name}`); refresh(); onClose(); }
  }
  return (
    <Modal title={`Delete ${promotion.name}?`} onClose={onClose}>
      <div className="form">
        <p className="muted">This removes it for good. A promotion that has already been used can only be paused, so the orders that used it keep making sense.</p>
        {act.error && <div className="note note-error" role="alert">{act.error}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Keep it</button>
          <button type="button" className="btn btn-primary" disabled={act.busy} onClick={go}>{act.busy ? "Deleting…" : "Yes, delete it"}</button>
        </div>
      </div>
    </Modal>
  );
}

export function Promotions() {
  const { state } = useAuth();
  const isAdmin = state.status === "in" && state.user.role === "admin";
  const { data, error } = useApi<{ promotions: PromotionView[] }>("/admin/promotions");
  const { notify, refresh } = useActions();
  const toggle = useAction();
  const [editing, setEditing] = useState<PromotionView | "new" | null>(null);
  const [deleting, setDeleting] = useState<PromotionView | null>(null);

  async function setEnabled(p: PromotionView, enabled: boolean) {
    const done = await toggle.run(() => api(`/admin/promotions/${p.id}/${enabled ? "resume" : "pause"}`, { method: "POST" }));
    if (done) { notify(`${p.name} is now ${enabled ? "on" : "paused"}`); refresh(); }
  }

  return (
    <Card title="Promotions" id="promotions" hideTitle>
      <div className="page-head">
        {isAdmin ? <span className="muted">Coupons and automatic discounts. Changes apply to new checkouts straight away.</span> : <span className="muted">Only administrators can change promotions.</span>}
        {isAdmin && <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing("new")}><Icon name="plus" size={14} /> New promotion</button>}
      </div>
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : !data ? <Skeleton height={160} /> : data.promotions.length === 0 ? (
        <p className="empty">No promotions yet.{isAdmin ? " Create one to offer a discount or a coupon." : ""}</p>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Promotion</th><th>Offer</th><th>When</th><th className="num">Uses</th><th className="num">Paid orders</th><th className="num">Discount given</th><th>Status</th>{isAdmin && <th />}</tr></thead>
            <tbody>
              {data.promotions.map((p) => {
                const used = p.orders > 0 || p.liveUses > 0;
                return (
                  <tr key={p.id}>
                    <td><strong>{p.name}</strong>{p.code ? <> <code>{p.code}</code></> : <span className="muted"> automatic</span>}</td>
                    <td>{describeOffer(p.effect, p.discountGiven.currency)}{p.minSubtotalMinor ? <span className="muted"> · from {formatMoney({ amount: p.minSubtotalMinor, currency: p.discountGiven.currency })}</span> : null}</td>
                    <td className="nowrap">{describeWindow(p)}</td>
                    <td className="num">{p.liveUses}{p.maxUses !== undefined ? ` / ${p.maxUses}` : ""}</td>
                    <td className="num">{p.orders}</td>
                    <td className="num">{formatMoney(p.discountGiven)}</td>
                    <td><span className={`badge badge-promo-${p.status}`}>{STATUS[p.status]}</span></td>
                    {isAdmin && (
                      <td className="num">
                        <span className="card-actions" style={{ justifyContent: "flex-end" }}>
                          <button type="button" className="btn btn-sm" disabled={toggle.busy} onClick={() => setEnabled(p, !p.enabled)} aria-label={`${p.enabled ? "Pause" : "Resume"} ${p.name}`}>{p.enabled ? "Pause" : "Resume"}</button>
                          <button type="button" className="btn btn-sm" onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>Edit</button>
                          <button type="button" className="btn btn-sm" disabled={used} title={used ? "Used by orders: pause it instead" : undefined} onClick={() => setDeleting(p)} aria-label={`Delete ${p.name}`}>Delete</button>
                        </span>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {toggle.error && <div className="note note-error" role="alert">{toggle.error}</div>}
      {editing && <PromotionForm {...(editing === "new" ? {} : { promotion: editing })} onClose={() => setEditing(null)} />}
      {deleting && <ConfirmDelete promotion={deleting} onClose={() => setDeleting(null)} />}
    </Card>
  );
}
