# ADR 0004: A pure pricing engine with deterministic promotion selection

## Status
Accepted

## Context
Discounts, tax and shipping decide what a customer pays, and they must be reproducible for audits and refunds. Promotion rules interact (stacking, exclusions, caps), and a result that depends on the order rules happen to be listed in is a bug waiting to happen.

## Decision
- The engine is a pure function: configuration and context in, a fully itemised result out. Usage counts and the clock are passed in, never read from global state.
- All percentages are integer basis points. Every rounding is half-even on integer minor units; fixed discounts are split across lines with largest-remainder allocation.
- Selection is deterministic: within a group only the best promotion survives; survivors compound by priority then id; an exclusive promotion applies alone and only if it beats the stacked total. A property test shuffles the promotion list and requires identical output.
- Discounts are capped at each line's remaining value, so a line can never go negative.
- Tax is computed per line per rule on the discounted amount. Prices may include tax (inclusive mode splits the combined tax across rules so the parts sum exactly) or exclude it. Shipping is tiered by weight, may be free over a threshold, and may be taxed.
- Rejected coupon codes are reported with a reason instead of failing silently.

## Consequences
- Money reconciles by construction: line nets sum to subtotal minus discounts; tax breakdown sums to the tax total. Property tests enforce this on random carts.
- Per-line tax rounding can differ by a few cents from rounding once on the whole invoice; this is deliberate and documented so refunds can be computed per line.
- Recording redemptions (the `usage` input) is the caller's job and arrives with the API layer.
