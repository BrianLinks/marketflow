# ADR 0006: SQLite persistence with Node's built-in driver

## Status
Accepted

## Context
The domain packages run against in-memory stores. Real use needs durable, transactional storage whose concurrency guarantees are proven rather than assumed. The original plan named `better-sqlite3`, a native module that must be compiled or downloaded per platform and often fails to install on Windows without build tools.

## Decision
- Use Node's built-in `node:sqlite` (unflagged since Node 22.13). No native build, no extra dependency, no cost. The trade-off is that the API is still marked experimental and prints a warning on start. It sits behind the `InventoryStore` and `OrderRepository` interfaces, so swapping drivers later touches one package.
- **Transactions.** Every unit of work runs in `BEGIN IMMEDIATE`, taking the write lock before reading, and rolls back on any error. Callbacks must be synchronous; an async callback is rejected, because awaiting inside would hold the lock open. Connections wait up to 5 s for the lock (`busy_timeout`) and use WAL mode on file databases.
- **One behaviour suite, two stores.** The inventory tests (oversell races, idempotency, expiry, invariants, a 100-run property test) live in a reusable suite that both the in-memory and SQLite stores must pass.
- **Defence in depth.** The database refuses negative stock and any edit or delete of ledger rows via triggers, and enforces quantity and status with CHECK constraints, so a bug in application code cannot corrupt the ledger.
- **Orders.** One row per order, saved under a version guard: a save that is not newer than what is stored is refused as a lost update (`STALE_WRITE`).
- **Migrations.** Numbered, each in its own transaction, recorded in `schema_migrations`. Re-running is a no-op, a failing migration leaves nothing behind, and a database from a newer version of the code is refused.
- **Unique ids.** Reservation ids are now random UUIDs. The earlier per-process counter would have collided across instances and restarts.

## What the tests do and do not prove
Node's SQLite driver is synchronous, so connections in one thread can never truly interleave. The "two connections, 100 buyers" test therefore proves correctness across connections but cannot by itself show lock behaviour; a separate test asserts that a second writer is refused while one holds the lock, and a mutation check confirmed it fails if `BEGIN IMMEDIATE` is weakened. True multi-process stress testing is not yet done.

## Known gaps
- Journal, settlement records and idempotency registries are still in memory; persisting them in the same transaction as the state they describe is next.
- `reservations()` reads every reservation on each operation; it needs a per-SKU query before large data sets.
