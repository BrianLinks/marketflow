import { useState } from "react";
import type { InventoryWarnings as Warnings, StockItem } from "../api/types.js";
import { useApi } from "../api/hooks.js";
import { Icon } from "./Icon.js";
import { RestockDialog, useSupplierContact } from "./RestockDialog.js";
import { Card, ErrorNote, Skeleton } from "./ui.js";

export function WarningRow({ item, onRestock, onContact, contacting }: { item: StockItem; onRestock: () => void; onContact: () => void; contacting: boolean }) {
  const out = item.severity === "out";
  return (
    <li className={`warn warn-${item.severity}`}>
      <div className="warn-top">
        <div className="warn-main">
          <div className="warn-qty">
            <strong>{item.available}</strong>
            <span>{out ? "Out of stock" : `unit${item.available === 1 ? "" : "s"} remaining`}</span>
          </div>
          <div className="warn-name">{item.label}</div>
        </div>
        <div className="warn-actions">
          <button type="button" className="btn btn-sm" onClick={onContact} disabled={contacting} aria-label={`Contact supplier about ${item.label}`}>
            <Icon name="mail" size={14} /> {contacting ? "Saving…" : "Contact Supplier"}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onRestock} aria-label={`Restock Now: ${item.label}`}>
            <Icon name="plus" size={14} /> Restock Now
          </button>
        </div>
      </div>
      <div className="warn-rate">
        Selling {+item.soldPerDay.toFixed(1)}/day{item.daysOfCover !== null && !out ? ` · ${item.daysOfCover} days left` : ""}
        {item.onOrder > 0 && <span className="chip">{item.onOrder} on order</span>}
      </div>
      <div className="meter" role="img" aria-label={out ? "No stock left" : `${item.coverPct}% of the safe cover remains`}>
        <div className="meter-fill" style={{ width: `${Math.max(out ? 0 : 4, item.coverPct)}%` }} />
      </div>
    </li>
  );
}

export function InventoryWarnings() {
  const { data, error } = useApi<Warnings>("/admin/analytics/inventory-warnings?limit=3");
  const [restock, setRestock] = useState<StockItem | null>(null);
  const { contact, pending } = useSupplierContact();

  return (
    <Card title="Inventory Warnings" className="warnings" actions={data && data.total > 0 ? <a className="link" href="#/inventory">View all {data.total}</a> : undefined}>
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : !data ? (
        <><Skeleton height={70} /><Skeleton height={70} /></>
      ) : data.items.length === 0 ? (
        <p className="empty"><Icon name="check" size={18} /> Everything has at least {data.thresholdDays} days of cover.</p>
      ) : (
        <ul className="warn-list">
          {data.items.map((item) => <WarningRow key={item.sku} item={item} onRestock={() => setRestock(item)} onContact={() => void contact(item)} contacting={pending === item.sku} />)}
        </ul>
      )}
      {restock && <RestockDialog item={restock} onClose={() => setRestock(null)} />}
    </Card>
  );
}
