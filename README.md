# MarketFlow

A locally runnable commerce and inventory engine: catalog, stock reservations, orders, promotions, returns and reconciliation, with an analytics dashboard. No paid APIs; payments are simulated.

## Status
Early development. Implemented so far:
- `packages/money`: integer money, half-even rounding, remainder allocation (property-tested)
- `packages/catalog`: categories, products, variants, append-only price history
- `packages/inventory`: append-only stock ledger, TTL reservations, idempotency, invariants (concurrency and property tests)
- `packages/orders`: cart, order state machine, idempotent commands, all-or-nothing checkout
- `packages/pricing`: promotions (percent, fixed, BOGO, stacking, caps), tax (inclusive/exclusive, multi-rate), tiered shipping
- `packages/refunds`: partial returns, restocking fees, cancellation refunds, double-entry journal, reconciliation reports
- `packages/concurrency`: per-key mutex and idempotency registry shared by the services
- `packages/storage`: SQLite (built-in `node:sqlite`) inventory store and order repository, migrations, DB-level safeguards

## Requirements
Node.js 22.13 or newer (uses the built-in `node:sqlite`, which prints an "experimental" warning on start; this is expected).

## Run
```bash
npm install
npm run typecheck
npm test
```

## Layout
- `packages/money`: money primitives (no dependencies)
- `packages/catalog`: catalog rules (depends on money)
- `packages/inventory`: stock ledger and reservations (no dependencies)
- `packages/orders`: order lifecycle (depends on money; talks to inventory and payments through ports)
- `packages/pricing`: pure pricing engine (depends on money)
- `packages/refunds`: returns and the books (depends on money, concurrency)
- `packages/concurrency`: small concurrency helpers (no dependencies)
- `packages/storage`: persistence adapters (depends on inventory, orders, money)
- `docs/adr`: architecture decision records

## Roadmap
Catalog, inventory ledger and reservations, order state machine, promotions and tax, returns and refunds, API, dashboard.
