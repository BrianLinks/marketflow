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
- `apps/api`: HTTP API with authentication, roles, simulated payments, analytics, customers, promotions and purchasing, plus a demo-data generator
- `apps/web`: staff dashboard (overview, orders, inventory, products, customers, promotions) with unit, integration and browser tests

## Requirements
Node.js 22.13 or newer (uses the built-in `node:sqlite`, which prints an "experimental" warning on start; this is expected).

## Run
```bash
npm install
npm run typecheck
npm test
```

## Run it (API and dashboard together)
```powershell
# PowerShell (Windows). Run from the project folder.
npm install
npm run build -w @marketflow/web                       # builds the dashboard
$env:ADMIN_EMAIL = "you@example.com"
$env:ADMIN_PASSWORD = "a-long-password-you-choose"
npm run seed -w @marketflow/api                        # optional: 60 days of demo data into an EMPTY database
npm run dev -w @marketflow/api
```
```bash
# macOS / Linux
npm install && npm run build -w @marketflow/web
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=a-long-password-you-choose npm run seed -w @marketflow/api
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=a-long-password-you-choose npm run dev -w @marketflow/api
```
Then open **http://127.0.0.1:3000** and sign in. The dashboard and the API share one address.

- The seed refuses a database that already has products. To start fresh, stop the server and delete the `apps/api/data` folder.
- The seed also creates `staff@marketflow.test` and 90 customers (`customer001@example.test` ...), all with the password `demo-password-1234`. Demo data only; never use it in production (the seed refuses to run when `NODE_ENV=production`).
- Your admin account (from `ADMIN_EMAIL` / `ADMIN_PASSWORD`) is created the first time the server starts.
- While working on the dashboard itself, run the API as above and `npm run dev -w @marketflow/web` for hot reloading.

The server listens on http://127.0.0.1:3000 and stores data in `./data/marketflow.db`. Sign in with `POST /auth/login` to get a token, then send it as `Authorization: Bearer <token>`. Every order-changing request needs an `Idempotency-Key` header. See `.env.example` for all settings; production refuses to start with the development secret.

To watch one complete purchase happen (pricing rules, a product, a cart, a coupon, tax, shipping, payment, shipping the order, a return and the books), keep the server running, open a **second** terminal in the project folder, set the same two variables, and run `npm run demo -w @marketflow/api`.

Payment methods for testing: `tok_approve` (default), `tok_decline`, `tok_insufficient`, `tok_timeout`, `tok_flaky`.

## Tests
```powershell
npm test          # unit and integration tests for every package (fast, no browser)
npm run e2e       # browser tests against the real dashboard (see below)
```
The browser tests use Playwright. The first time on a machine, install its browser once: `npx playwright install chromium`. Then `npm run e2e` builds the dashboard, starts the API on a throwaway seeded in-memory database (port 3994; nothing real is touched), and drives a real browser through sign-in, every page, restocking, shipping, cancelling and returning orders, customers, promotions (including a coupon that really discounts a customer's cart), products, an accessibility scan of every page and dialog, and phone and tablet layouts. Reports and traces for failures land in `apps/web/playwright-report` and `apps/web/test-results`.

## Layout
- `apps/api`: the Fastify HTTP API (validation, authentication, role-based access, simulated payments, analytics) and the demo-data generator; also serves the dashboard
- `apps/web`: the staff dashboard (React, TypeScript, Vite): overview, orders, inventory, products, customers, promotions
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
