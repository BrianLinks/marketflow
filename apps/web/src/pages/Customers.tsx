import { useEffect, useState } from "react";
import { useApi } from "../api/hooks.js";
import type { CustomerDetail, CustomerList, SegmentKey } from "../api/types.js";
import { Modal } from "../components/Modal.js";
import { Card, ErrorNote, Skeleton, StateBadge } from "../components/ui.js";
import { formatDate, formatInt, formatMoney, relativeTime } from "../lib/format.js";

const PAGE = 15;
const SEGMENT_LABEL: Record<SegmentKey, string> = { none: "No purchase yet", first: "First purchase", repeat: "Repeat buyer", loyal: "Loyal" };
const SORTS = [["recent", "Newest signups"], ["spend", "Highest spend"], ["orders", "Most orders"], ["name", "Email A–Z"]] as const;

const SegmentBadge = ({ segment }: { segment: SegmentKey }) => <span className={`badge badge-seg-${segment}`}>{SEGMENT_LABEL[segment]}</span>;

function CustomerDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error } = useApi<CustomerDetail>(`/admin/customers/${id}`);
  const c = data?.customer;
  return (
    <Modal title={c ? c.email : "Customer"} onClose={onClose} wide>
      {error && !data ? <ErrorNote error={error} /> : !data || !c ? <Skeleton height={180} /> : (
        <div className="drawer-grid">
          <div><SegmentBadge segment={c.segment} /></div>
          <dl className="facts facts-4">
            <div><dt>Orders paid</dt><dd>{formatInt(c.paidOrders)}</dd></div>
            <div><dt>Total spent</dt><dd>{formatMoney(c.spend)}</dd></div>
            <div><dt>Last order</dt><dd>{c.lastPaidAt ? relativeTime(c.lastPaidAt) : "never"}</dd></div>
            <div><dt>Customer since</dt><dd>{formatDate(c.joinedAt)}</dd></div>
          </dl>
          {data.orders.length === 0 ? <p className="empty">No orders yet.</p> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Order</th><th>Status</th><th className="num">Items</th><th className="num">Total</th><th>Placed</th></tr></thead>
                <tbody>
                  {data.orders.map((o) => (
                    <tr key={o.id}>
                      <td><a className="link" href={`#/orders/${o.id}`} aria-label={`Open order ${o.id.slice(-8)}`}><code>{o.id.slice(-8)}</code></a></td>
                      <td><StateBadge state={o.state} /></td>
                      <td className="num">{o.items}</td>
                      <td className="num">{formatMoney(o.payable)}</td>
                      <td>{o.placedAt ? formatDate(o.placedAt) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.moreOrders && <p className="muted" role="note">Showing the latest {data.orders.length} orders.</p>}
        </div>
      )}
    </Modal>
  );
}

export function Customers({ openId }: { openId?: string | undefined }) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [segment, setSegment] = useState<SegmentKey | "">("");
  const [sort, setSort] = useState<(typeof SORTS)[number][0]>("recent");
  const [offset, setOffset] = useState(0);

  // Wait for a pause in typing before asking the server. Only a real change of the search text starts over from the
  // first page; otherwise this would also fire just after the page opens and undo a fast click on "Next".
  useEffect(() => {
    const wanted = search.trim();
    if (wanted === query) return;
    const id = setTimeout(() => { setQuery(wanted); setOffset(0); }, 250);
    return () => clearTimeout(id);
  }, [search, query]);

  const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset), sort });
  if (query) params.set("search", query);
  if (segment) params.set("segment", segment);
  const { data, error, loading } = useApi<CustomerList>(`/admin/customers?${params}`);

  const filters = (
    <>
      <input type="search" placeholder="Search by email" aria-label="Search customers" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 200 }} />
      <select aria-label="Customer group" value={segment} onChange={(e) => { setSegment(e.target.value as SegmentKey | ""); setOffset(0); }}>
        <option value="">All customers</option>
        {(Object.keys(SEGMENT_LABEL) as SegmentKey[]).map((k) => <option key={k} value={k}>{SEGMENT_LABEL[k]}</option>)}
      </select>
      <select aria-label="Sort by" value={sort} onChange={(e) => { setSort(e.target.value as typeof sort); setOffset(0); }}>
        {SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </select>
    </>
  );

  return (
    <Card title="Customers" id="customers" hideTitle>
      <div className="filters">{filters}</div>
      {error && data && <ErrorNote error={error} stale />}
      {error && !data ? <ErrorNote error={error} /> : !data ? <Skeleton height={200} /> : data.customers.length === 0 ? (
        <p className="empty">No customers match.</p>
      ) : (
        <div className="table-wrap" aria-busy={loading}>
          <table className="data">
            <thead><tr><th>Customer</th><th>Group</th><th className="num">Orders</th><th className="num">Spent</th><th>Last order</th><th>Joined</th></tr></thead>
            <tbody>
              {data.customers.map((c) => (
                <tr key={c.id} className="clickable" tabIndex={0} aria-label={`Open ${c.email}`} onClick={() => { window.location.hash = `#/customers/${c.id}`; }} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), (window.location.hash = `#/customers/${c.id}`))}>
                  <td>{c.email}</td>
                  <td><SegmentBadge segment={c.segment} /></td>
                  <td className="num">{c.paidOrders}</td>
                  <td className="num">{formatMoney(c.spend)}</td>
                  <td>{c.lastPaidAt ? relativeTime(c.lastPaidAt) : <span className="muted">never</span>}</td>
                  <td>{formatDate(c.joinedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="pager">
        <span>{data ? `Showing ${data.customers.length === 0 ? 0 : offset + 1}–${offset + data.customers.length} of ${formatInt(data.total)}` : ""}</span>
        <button type="button" className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
        <button type="button" className="btn btn-sm" disabled={!data || offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
      </div>
      {openId && <CustomerDialog id={openId} onClose={() => { window.location.hash = "#/customers"; }} />}
    </Card>
  );
}
