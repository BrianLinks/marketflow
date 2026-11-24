# MarketFlow

A locally runnable commerce and inventory engine: catalog, stock reservations, orders, promotions, returns and reconciliation, with an analytics dashboard. No paid APIs; payments are simulated.

## Status
Early development. Implemented so far:
- `packages/money`: integer money, half-even rounding, remainder allocation (property-tested)
- `packages/catalog`: categories, products, variants, append-only price history
- `packages/inventory`: append-only stock ledger, TTL reservations, idempotency, invariants (concurrency and property tests)
- `packages/orders`: cart, order state machine, idempotent commands, all-or-nothing checkout
- `packages/pricing`: promotions (percent, fixed, BOGO, stacking, caps), tax (inclusive/exclusive, multi-rate), tiered shipping; used by checkout
- `packages/refunds`: partial returns, restocking fees, cancellation refunds, double-entry journal, reconciliation reports; durable and wired to payments
- `packages/concurrency`: per-key mutex and idempotency registry shared by the services
- `packages/storage`: SQLite (built-in `node:sqlite`) stores for inventory, orders, users and catalog; migrations; DB-level safeguards

## Requirements
Node.js 22.13 or newer (uses the built-in `node:sqlite`, which prints an "experimental" warning on start; this is expected).

## Run
```bash
npm install
npm run typecheck
npm test
```

## Run the API
```powershell
# PowerShell (Windows)
$env:ADMIN_EMAIL = "you@example.com"
$env:ADMIN_PASSWORD = "a-long-password-you-choose"
npm run dev -w @marketflow/api
```
```bash
# macOS / Linux
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=a-long-password-you-choose npm run dev -w @marketflow/api
```
The server listens on http://127.0.0.1:3000 and stores data in `./data/marketflow.db`. Sign in with `POST /auth/login` to get a token, then send it as `Authorization: Bearer <token>`. Every order-changing request needs an `Idempotency-Key` header. See `.env.example` for all settings; production refuses to start with the development secret.

To watch one complete purchase happen (pricing rules, a product, a cart, a coupon, tax, shipping, payment, shipping the order, a return and the books), keep the server running, open a **second** terminal in the project folder, set the same two variables, and run:
```powershell
$env:ADMIN_EMAIL = "you@example.com"
$env:ADMIN_PASSWORD = "the-same-password"
npm run demo -w @marketflow/api
```

Payment methods for testing: `tok_approve` (default), `tok_decline`, `tok_insufficient`, `tok_timeout`, `tok_flaky`.

## Layout
- `apps/api`: the Fastify HTTP API (validation, authentication, role-based access, simulated payments)
- `packages/money`: money primitives (no dependencies)
- `packages/catalog`: catalog rules (depends on money)
- `packages/inventory`: stock ledger and reservations (no dependencies)
- `packages/orders`: order lifecycle (depends on money; talks to inventory and payments through ports)
- `packages/pricing`: pure pricing engine (depends on money)
- `packages/refunds`: returns and the books (depends on money, concurrency)
- `packages/concurrency`: small concurrency helpers (no dependencies)
- `packages/storage`: persistence adapters for inventory, orders, users and the catalog
- `docs/adr`: architecture decision records

## Roadmap
Catalog, inventory ledger and reservations, order state machine, promotions and tax, returns and refunds, API, dashboard.
