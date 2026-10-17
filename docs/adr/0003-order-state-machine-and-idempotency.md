# ADR 0003: Order state machine and idempotent commands

## Status
Accepted

## Context
Orders touch stock and money. A retried request, a double click, or two staff members acting at once must never double-charge, oversell, or leave an order in an undefined state.

## Decision
- States: cart, reserved, paid, fulfilled, cancelled, returned. A single transition table is the only source of legal moves; everything else throws `INVALID_TRANSITION`. Cancelled and returned are terminal.
- Every mutating command takes an idempotency key. Same key and same request returns the original result without repeating side effects; same key with a different request is rejected. Failures are not remembered, so they can be retried.
- Operations on one order are serialised, and each re-checks the state after acquiring its turn, so competing commands resolve to exactly one winner.
- Checkout reserves all lines or none; partial reservations are released. Inventory keys include the order version so retries after a cart edit never collide with released reservations.
- A declined payment leaves the order reserved. Cancelling a paid order releases stock and records the refund owed (`refundDue`) for the refund ledger.
- Orders depend on small ports (inventory, payments, repository), so the real simulated payment provider and SQLite repository plug in later.

## Known gaps (to be closed in later milestones)
- Idempotency records live in memory; the SQLite adapter will persist them.
- Payment does not yet re-verify that reservations have not expired before charging.
- `markReturned` is whole-order only; partial returns and refunds arrive with the refund ledger.
