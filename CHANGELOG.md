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

### Fixed
- Reservation ids are now random UUIDs; the old per-process counter could collide across instances and restarts.

### Changed
- Upgraded vitest to 5.x (clears all `npm audit` findings); Node 22.13 or newer is now required.
