# Changelog
All notable changes follow [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]
### Changed
- Licence: replaced the placeholder MIT licence with a source-available evaluation licence (read and run for 30 days; commercial use, redistribution and use for training or evaluating models need a commercial licence). Added `LICENSING.md`.
- Every package is marked `private` and declares its licence and author, so nothing can be published to the public npm registry by accident.
- README opening rewritten in plain language.

## [1.0.0] - 2026-11-21
The first complete release: the whole back office and its staff dashboard.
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

- Staff dashboard (`@marketflow/web`): sales trend chart, KPI cards, promotion performance, inventory warnings with restock and supplier actions, customer segments, orders (ship, cancel and refund, process returns), inventory, products (create, change price, hide). Served by the API from the same address.
- Analytics endpoints derived from the books; full stock list, all-products list, purchase orders, local supplier outbox (migration 5).
- Seed generator (`npm run seed`) that plays 60 days of trading through the real services.

- Customers page: search, filter by group, sort by spend; each customer's orders and lifetime spend, tied to the books. Orders and customers can be opened by address.
- Promotions page: create, edit, pause, resume and delete (never-used only) promotions, with live usage and the discount each has given. Administrators change; staff read. Edits are queued so two administrators cannot overwrite each other.
- Browser test suite (Playwright) with an automated accessibility scan and phone/tablet layout checks.

- Audit trail: every staff and admin change is recorded (who, what, when, with old and new values); the database refuses to edit or delete entries; a test fails if a state-changing route is neither audited nor given a reason. Activity page for administrators.
- Notifications: a bell showing what needs attention (stock, shipping, late purchases, promotions, the books), with per-person dismissals that clear when the problem does.

### Fixed
- Editing a paused promotion turned it back on, putting it live to customers. It now stays paused.
- Following a link from the notification panel could be cancelled by the panel closing during the click.
- Contrast: secondary text, change percentages and primary buttons now meet the 4.5:1 text standard. Two buttons now have spoken names that contain their visible words.
- Fast clicks on "Next" in the customer list are no longer undone by the search box's timer.
- Paid orders keep their stock until shipped or cancelled; payment now checks the hold first and refuses before charging if it has lapsed (shipping used to fail for orders paid more than 15 minutes after checkout).
- Dashboard cards now say so when a refresh fails instead of silently showing old figures.
- Chart axis could produce `NaN` for vanishingly small values (found by a property test).
- `.gitignore` now excludes local databases.
- Remove-item route rejected its own URL because shared path validation was too strict (found by the ownership tests).
- Reservation ids are now random UUIDs; the old per-process counter could collide across instances and restarts.

### Changed
- Upgraded vitest to 5.x (clears all `npm audit` findings); Node 22.13 or newer is now required.
