import { type FormEvent, useState } from "react";
import { api } from "../api/client.js";
import { useApi } from "../api/hooks.js";
import type { Category, ProductView } from "../api/types.js";
import { parseMoneyInput } from "../lib/money-input.js";
import { useAction } from "../lib/useAction.js";
import { useActions } from "./Actions.js";
import { Icon } from "./Icon.js";
import { Modal } from "./Modal.js";

interface Row {
  sku: string;
  price: string;
  weight: string;
  tax: string;
  option: string;
}
const blank = (): Row => ({ sku: "", price: "", weight: "0", tax: "standard", option: "" });
const SKU = /^[A-Z0-9][A-Z0-9-]{1,31}$/;
const NEW = "__new__";

export function ProductForm({ onClose }: { onClose: () => void }) {
  const { notify, refresh } = useActions();
  const { data: cats } = useApi<{ categories: Category[] }>("/categories");
  const act = useAction();
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [newCategory, setNewCategory] = useState("");
  const [rows, setRows] = useState<Row[]>([blank()]);
  const [touched, setTouched] = useState(false);

  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const problems: string[] = [];
  if (!name.trim()) problems.push("Give the product a name.");
  if (!category || (category === NEW && !newCategory.trim())) problems.push("Choose a category.");
  const skus = rows.map((r) => r.sku.trim().toUpperCase());
  rows.forEach((r, i) => {
    if (!SKU.test(skus[i] ?? "")) problems.push(`Row ${i + 1}: the SKU needs 2 to 32 letters, digits or dashes.`);
    const p = parseMoneyInput(r.price);
    if (!p.ok) problems.push(`Row ${i + 1}: ${p.reason}.`);
    if (!/^\d{1,8}$/.test(r.weight.trim())) problems.push(`Row ${i + 1}: weight is whole grams.`);
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(r.tax.trim())) problems.push(`Row ${i + 1}: tax category is lowercase letters, like "standard".`);
  });
  if (new Set(skus).size !== skus.length) problems.push("Each SKU must be different.");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (problems.length > 0) return;
    const created = await act.run(async (key) => {
      let categoryId = category;
      if (category === NEW) categoryId = (await api<Category>("/categories", { method: "POST", body: { name: newCategory.trim() } })).id;
      return api<ProductView>("/products", {
        method: "POST", key,
        body: {
          name: name.trim(), categoryId,
          variants: rows.map((r, i) => {
            const price = parseMoneyInput(r.price);
            return {
              sku: skus[i], priceMinor: price.ok ? price.minor : 0, weightGrams: Number(r.weight), taxCategory: r.tax.trim(),
              ...(r.option.trim() ? { attributes: { option: r.option.trim() } } : {}),
            };
          }),
        },
      });
    });
    if (created) { notify(`Added ${created.name}`); refresh(); onClose(); }
  }

  return (
    <Modal title="New product" onClose={onClose} wide>
      <form className="form" onSubmit={submit} noValidate>
        <label>Name<input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} /></label>
        <label>Category
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Choose…</option>
            {cats?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value={NEW}>+ New category…</option>
          </select>
        </label>
        {category === NEW && <label>New category name<input type="text" value={newCategory} onChange={(e) => setNewCategory(e.target.value)} maxLength={100} /></label>}

        <fieldset className="variants">
          <legend>Versions you sell</legend>
          {rows.map((r, i) => (
            <div className="variant-row" key={i}>
              <label>SKU<input type="text" value={r.sku} onChange={(e) => set(i, { sku: e.target.value })} placeholder="TEE-RED" aria-label={`SKU ${i + 1}`} /></label>
              <label>Price<input type="text" inputMode="decimal" value={r.price} onChange={(e) => set(i, { price: e.target.value })} placeholder="12.50" aria-label={`Price ${i + 1}`} /></label>
              <label>Weight (g)<input type="text" inputMode="numeric" value={r.weight} onChange={(e) => set(i, { weight: e.target.value })} aria-label={`Weight ${i + 1}`} /></label>
              <label>Tax<input type="text" list="tax-cats" value={r.tax} onChange={(e) => set(i, { tax: e.target.value })} aria-label={`Tax category ${i + 1}`} /></label>
              <label>Option<input type="text" value={r.option} onChange={(e) => set(i, { option: e.target.value })} placeholder="Red, size M…" aria-label={`Option ${i + 1}`} /></label>
              {rows.length > 1 && <button type="button" className="icon-btn" aria-label={`Remove version ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Icon name="close" size={14} /></button>}
            </div>
          ))}
          <datalist id="tax-cats"><option value="standard" /><option value="reduced" /><option value="exempt" /></datalist>
          <button type="button" className="btn btn-sm" onClick={() => setRows([...rows, blank()])}><Icon name="plus" size={14} /> Add another version</button>
        </fieldset>

        {touched && problems.length > 0 && <ul className="note note-error problems" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        {act.error && <div className="note note-error" role="alert">{act.error}</div>}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={act.busy}>{act.busy ? "Saving…" : "Add product"}</button>
        </div>
      </form>
    </Modal>
  );
}
