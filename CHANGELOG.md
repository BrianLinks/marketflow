# Changelog
All notable changes follow [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]
### Added
- Workspace scaffold, CI, Dependabot.
- `@marketflow/money`: integer minor-unit money, half-even rounding, remainder allocation.
- `@marketflow/catalog`: categories, products, variants, price history.
- `@marketflow/inventory`: stock ledger, reservations with TTL, idempotent operations, invariant checks.
- `@marketflow/orders`: order state machine, idempotent commands, all-or-nothing checkout, cancel with refund flag.
- `@marketflow/pricing`: promotion engine, tax, tiered shipping, itemised pricing result.
- `@marketflow/refunds`: unit-share refund maths, restocking fees, cancellations, double-entry journal, reconciliation report.
- `@marketflow/concurrency`: `KeyedMutex` and `IdempotencyRegistry`, now shared by orders and refunds.

- `@marketflow/storage`: SQLite inventory store and order repository, migrations, triggers that protect the ledger, version-guarded order saves.
- Reusable inventory store test suite (`@marketflow/inventory/testing`), run against both stores.

- `@marketflow/api`: Fastify API with strict validation, JWT authentication, fail-closed role-based access, per-user idempotency, rate limiting, simulated payment provider, startup safety checks.
- Orders now have an owner (`customerId`); order listing by customer; users and catalog persisted (migration 2).

- Checkout now goes through the pricing engine: discounts, tax and shipping are fixed in a quote stored on the order, and payment charges it. Admin-editable pricing settings, quote preview endpoint, shipping-method listing, wildcard shipping regions.
- Coupon limits enforced exactly (total and per-customer, all-or-nothing, released on cancel or failed checkout).
- Variants carry a weight and a tax category. Migration 3 adds coupon usage and pricing settings.
- `npm run demo` walks a complete purchase against a running server.

- Refund books are durable: the double-entry journal, provider settlement records, return state and idempotency records are stored in SQLite (migration 4), append-only, and written in one all-or-nothing transaction per money movement. Transactions now nest.
- Payments, shipping and cancellation drive the books through order hooks; returns, refund summaries and a reconciliation report are available through the API (`POST /orders/:id/returns`, `GET /orders/:id/refunds`, `GET /admin/reconciliation`). Return policy is part of the pricing settings.
- Idempotent stock receipts (`receiveOnce`) so a retried return cannot restock twice.

### Fixed
- `.gitignore` now excludes local databases.
- Remove-item route rejected its own URL because shared path validation was too strict (found by the ownership tests).
- Reservation ids are now random UUIDs; the old per-process counter could collide across instances and restarts.

### Changed
- Upgraded vitest to 5.x (clears all `npm audit` findings); Node 22.13 or newer is now required.
