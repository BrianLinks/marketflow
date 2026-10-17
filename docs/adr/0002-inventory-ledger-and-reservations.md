# ADR 0002: Append-only stock ledger with TTL reservations

## Status
Accepted

## Context
Stock must never be oversold, even when many buyers race for the last units or a client retries a request. Totals must be explainable after the fact.

## Decision
- On-hand stock is never stored as a mutable number. It is the sum of an append-only ledger (receive, adjust, commit).
- A reservation is a separate record with a TTL. Reserved quantity is the sum of active, unexpired reservations.
- Every state change runs inside one atomic, serial transaction that rolls back fully on error.
- `reserve` takes an idempotency key: a repeat returns the original reservation; the same key with different parameters is rejected.
- `commit` and `release` are idempotent. A committed reservation cannot be released, and an expired one cannot be committed.
- Invariants: on-hand >= 0, reserved >= 0, reserved <= on-hand, ledger sum == on-hand. They are checked by `verifyInvariants`, and a property test runs random command sequences against them.

## Consequences
- The domain layer depends only on the `InventoryStore` interface. The in-memory store is used for tests; a SQLite adapter will implement the same contract with real transactions and re-run the same tests.
- Expired reservations are swept lazily on read and write, and can also be swept explicitly with `expireDue`.
