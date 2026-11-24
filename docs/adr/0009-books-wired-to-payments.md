# ADR 0009: Durable books wired to payments, with all-or-nothing refunds

## Status
Accepted

## Context
Refund logic existed but lived in memory and was not connected to real payments, so a restart would have forgotten every refund and nothing tied the books to what the payment provider actually moved. Money handling needs three properties: it survives a crash, it is never half-written, and it can be checked against an outside record.

## Decision
- **Everything is stored, and the books are append-only.** The double-entry journal, the provider's settlement records, per-order return state, and the record of every request already handled all live in SQLite. The database refuses edits and deletes on the journal and settlement tables, rejects lines that are negative or both a debit and a credit, and is the only place state lives.
- **One transaction per money movement.** A refund writes the provider record, the journal posting, the order's return state, and the idempotency record together or not at all. Transactions nest, so each store can be used alone or as part of a larger unit of work. A test makes the journal fail mid-refund and checks that nothing else was left behind and that the same request then succeeds.
- **Idempotency survives restarts.** The key and result of each request are saved in the same transaction as its effects. A repeat after a crash or restart returns the original answer instead of refunding twice; the same key for a different request is refused; failures are forgotten so they can be retried.
- **Order transitions drive the books through hooks.** A successful charge books the sale; shipping marks the order delivered; cancelling a paid order refunds it in full. Hooks run after the real-world step and before the order is saved, and are idempotent, so if one fails the order stays where it was and repeating the request converges. A test takes the books offline during payment and shows the order unpaid, the gap visible in reconciliation, and a retry fixing it without a second charge.
- **Refunds come from what was charged.** The books use the quote fixed at checkout, line by line, so a refund always matches the charge to the cent, and returning every unit in any number of pieces refunds exactly what was paid, shipping with the last unit.
- **Restocking is safe to retry.** Resellable returns go back on the shelf through an idempotent receipt keyed by return line, and a retry reuses the same reference.
- **Reconciliation is a real cross-check.** The simulated payment provider writes its own settlement report when it approves a charge; the books are compared against it, and against the order totals. The report names exactly what is missing or mismatched.
- **Return policy is data.** Window, restocking fee and shipping refund rule are part of the admin-editable pricing settings, are validated on save, and are applied per request.
- **Who may do what.** Staff process returns; customers see refund summaries for their own orders only; staff and admins read the reconciliation report.

## Known gaps
- Refunds issued to the provider are still written by our own service rather than through a provider call; a real integration would send the refund and record its confirmation, and handle the in-between states.
- The reconciliation report loads every posting, which is fine now and will need paging for large volumes.
- Partial-failure recovery relies on retrying the same request. Nothing yet retries automatically, and there is no alert when reconciliation finds a gap.
- Customers cannot request returns themselves; staff enter them once goods are in hand.
- No credit notes or receipts are generated.
