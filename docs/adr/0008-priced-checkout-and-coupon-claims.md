# ADR 0008: Priced checkout, fixed quotes, and exact coupon limits

## Status
Accepted

## Context
Until now an order was charged the plain sum of its lines. Real checkout must apply discounts, tax and shipping, charge exactly what the buyer was shown, and enforce coupon limits even when many buyers act at once.

## Decision
- **Pricing rules are data.** Tax rules, shipping methods and promotions live in one validated settings document, editable only by an admin (`PUT /admin/pricing`). The whole document is checked twice before it is saved: by shape (strict schema) and by the pricing engine's own rules. Defaults are safe: no tax, no discounts, free shipping.
- **The catalog supplies the facts.** Each variant carries a weight and a tax category, so weight tiers and tax rates come from the product, never from the client.
- **A quote is fixed at checkout.** The priced breakdown (lines, discounts, shipping, tax, total, which coupons applied or were rejected, and why) is stored on the order. Payment charges the quote's total. Later price changes or rule changes never alter an order that has been checked out. The order service refuses a quote that does not match the order's lines or currency.
- **Preview without side effects.** `POST /orders/:id/quote` prices a cart without reserving stock or claiming coupons.
- **Coupon uses are held by live orders.** Order of events at checkout: price, claim coupon uses, reserve stock. The claim checks every limit and writes every use under one database write lock, so the last use goes to exactly one buyer; a claim takes all of an order's coupons or none. If stock then fails, or the order is cancelled, the uses are released. A failed checkout releases only if the order is still a cart, so a concurrent winner keeps its claim. Claiming twice for the same order is harmless.
- **Replays are safe.** Repeating a checkout with the same Idempotency-Key returns the original order; a different key on an already checked-out order is refused without re-pricing or touching claims.
- **Money stays integer.** Every amount in the settings document is in minor units.

## Consequences
- Stock-out and coupon-exhaustion are different, clearly named failures (`INSUFFICIENT_STOCK`, `COUPON_UNAVAILABLE`), and a buyer who loses a coupon race can simply check out again at the new price.
- Because quotes are stored, refunds can later be computed from exactly what was charged, line by line.

## Known gaps
- Usage and quote storage are in place, but the refund journal is still in memory and not yet connected to payments; that is the next milestone.
- Claim and reserve are two steps rather than one transaction across inventory and coupons; the compensation (release on failure) is tested, but a crash between the steps could leave a coupon held by a cart until it is cancelled.
- Coupon uses held by abandoned carts are not yet expired automatically.
