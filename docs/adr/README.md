# Design decisions

Each note records one decision: the situation, what was decided and why, and what it deliberately does not do. They are written as the system was built, so later notes build on earlier ones. A note's **Known gaps** section is the honest list of its limits.

| # | Decision | Area |
|---|---|---|
| 0001 | [Integer minor units with half-even rounding](0001-integer-money.md) | Money |
| 0002 | [Append-only stock ledger with TTL reservations](0002-inventory-ledger-and-reservations.md) | Stock |
| 0003 | [Order state machine and idempotent commands](0003-order-state-machine-and-idempotency.md) | Orders |
| 0004 | [A pure pricing engine with deterministic promotion selection](0004-pricing-engine.md) | Pricing |
| 0005 | [Unit-share refunds, a double-entry journal, and three-way reconciliation](0005-refunds-journal-and-reconciliation.md) | Refunds and books |
| 0006 | [SQLite persistence with Node's built-in driver](0006-sqlite-persistence.md) | Storage |
| 0007 | [API security model](0007-api-security-model.md) | Security |
| 0008 | [Priced checkout, fixed quotes, and exact coupon limits](0008-priced-checkout-and-coupon-claims.md) | Checkout and coupons |
| 0009 | [Durable books wired to payments, with all-or-nothing refunds](0009-books-wired-to-payments.md) | Refunds and books |
| 0010 | [The dashboard, derived analytics, and paid orders that keep their stock](0010-dashboard-and-analytics.md) | Dashboard |
| 0011 | [Customers and promotions pages, and tests that drive a real browser](0011-customers-promotions-and-browser-tests.md) | Customers, promotions, testing |
| 0012 | [An audit trail, and notifications that are worked out rather than stored](0012-audit-trail-and-notifications.md) | Audit trail and notifications |

## Reading order

If you read only three: [integer money](0001-integer-money.md) (the foundation everything rests on), [order state machine and idempotency](0003-order-state-machine-and-idempotency.md) (why nothing happens twice), and [the API security model](0007-api-security-model.md).
