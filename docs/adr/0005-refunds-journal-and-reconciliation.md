# ADR 0005: Unit-share refunds, a double-entry journal, and three-way reconciliation

## Status
Accepted

## Context
Partial returns, restocking fees, shipping and tax make refunds easy to get wrong by a few cents, and those cents compound. Finance needs to prove that the books, the payment provider and each order agree.

## Decision
- **Refund maths.** A line's charged amount (and its tax) is split into per-unit shares with largest-remainder allocation, so earlier units absorb odd cents. A return refunds the shares for the next units in line. Because shares always sum to the whole, returning every unit in any number of requests refunds exactly what was paid. A property test checks this on random orders and random splits.
- **Policy.** Return window (default 30 days, day 30 included), optional restocking fee in basis points on returned goods only (never tax or shipping), and shipping refunded once with the final unit. Cancelling a paid, unshipped order refunds everything including shipping with no fee.
- **Journal.** Every money movement is a balanced double-entry posting (cash, revenue, shipping revenue, tax payable, refunds, shipping refunds, restocking fees). Unbalanced postings are refused. Postings and settlement records are idempotent by reference.
- **Ordering.** The provider record is written first, then the journal, then state changes, so a retry after a failure converges instead of duplicating.
- **Reconciliation.** One report checks that debits equal credits, that every journal cash movement matches the provider's settlement record (and vice versa), and that no order was refunded more than it captured. It lists exactly what is missing or mismatched.
- **Concurrency.** Commands are idempotent by key and serialised per order using the shared `@marketflow/concurrency` package, also now used by orders.

## Known gaps
- Restocking calls the inventory port after money moves and is at-least-once until inventory receipts accept a reference.
- Order state and the idempotency registry are in memory; the SQLite adapter will persist them in one transaction with the journal.
- Orders do not call this service yet; wiring happens in the API milestone.
