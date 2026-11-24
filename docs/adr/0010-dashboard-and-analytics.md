# ADR 0010: The dashboard, derived analytics, and paid orders that keep their stock

## Status
Accepted

## Context
Shop staff need to see how the business is doing and act on it: spot low stock, restock, ship, cancel, refund, and manage prices. A dashboard that keeps its own counters would drift from the books; one built on shortcuts would hide real behaviour. Building it also had to be provable without hand-checking screenshots.

## Decision
- **One process, one origin.** The API serves the built single-page app. There is no cross-origin traffic, so no CORS rules to get wrong. The page is sent with a strict content-security policy (scripts and styles only from this site, no framing, no inline script). Files are served only if they were listed at startup, dotfiles and unknown types are refused, and path tricks reach nothing outside the folder (tested).
- **Analytics are derived, never stored.** Net sales are cash in minus cash refunded from the journal; paid-order counts come from the same sale postings; stock cover comes from the stock ledger; segments come from who actually paid. Tests cross-check each dashboard figure against the books (for example, May plus June sales equal the cash the reconciliation reports) and against the order list. Days and months are UTC.
- **Honest definitions.** "Cart to paid" is the share of carts created in the window that became paid orders (there is no traffic tracking, so no visit-based conversion). Coupon usage is promo orders over paid orders. Month-on-month compares the same number of days. A change with nothing to compare against shows no badge. A stock warning means "cannot be sold now" or "will run out within the threshold at the recent selling rate"; dormant stock is not a warning.
- **Pure logic is separate and property-tested.** Axis scales and bar geometry, price parsing, formatting, CSV quoting (including formula defusing), stock warnings and customer segments are pure functions with property tests. A property test found a real `NaN` bug in the axis code, now fixed.
- **Actions are safe to repeat.** Every action that changes data uses one idempotency key until it succeeds, so a lost reply followed by another click never orders, ships or refunds twice. Tests make the server do the work and drop the reply, then retry.
- **Failures are visible.** A card that fails to refresh says so above the last-loaded figures instead of silently showing stale numbers; one failing card never blanks the rest; an expired session returns to sign-in with the reason.
- **Small and accessible.** No chart library: hand-written SVG with a readable table behind it, dialogs that trap focus and close on Escape, labelled controls, and a layout that collapses to one column. The whole app is about 84 KB gzipped.
- **Tested against the real thing.** The page's integration tests run the real React app against the real API and a seeded database (the browser's `fetch` is wired into the server in-process), and assert what actually happened on the server after each click, not just what the screen shows.
- **Demo data runs the real rules.** The seed generator plays 60 days of customers, carts, coupons, payments, shipping, cancellations, returns and reordering through the same services, so every dashboard figure comes from genuine records and the books balance.
- **A bug found by seeding.** Shipping failed for orders paid more than 15 minutes after checkout, because the stock hold expired even after payment. Payment now extends the hold first (and refuses, before charging, if it already lapsed), then pins it so a paid order keeps its stock until shipped or cancelled.

## Known gaps
- No pages yet for customers, categories, editing promotions, reviews or notifications; pricing rules are read-only in the UI.
- Analytics scan with SQL aggregates and are not cached; the reconciliation report loads every posting. Both are fine at this size and need paging and summaries at scale.
- The sign-in token is kept in `sessionStorage`, which script on the page could read; the content-security policy is the mitigation, and a cookie-based session would be stronger.
- Single currency, UTC only, no tracking of visits, and no automatic expiry of coupon uses held by abandoned carts.
- Browser behaviour was checked with a headless browser by hand (screenshots, a full sign-in and restock flow); a Playwright suite in the repository is still to do.
