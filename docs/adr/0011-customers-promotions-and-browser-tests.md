# ADR 0011: Customers and promotions pages, and tests that drive a real browser

## Status
Accepted

## Context
Staff need to see who their customers are and manage discounts without editing settings by hand, and the dashboard needed tests that exercise the real thing end to end, in a real browser, rather than only a simulated one.

## Decision
**Customers**
- The list is derived from the same journal as every other figure. A customer's spend is cash taken minus cash refunded, so customer spend adds up to exactly the net sales in the books (tested, including a customer with a refund and one who never paid). Staff accounts are never listed or found.
- Search is a plain, case-insensitive match on the email. Wildcard characters and quotes are taken literally and all values are bound as parameters.
- The group filter uses the same grouping as the dashboard's Customer Segments card, and a test checks the two agree.
- A customer's order list is capped at the latest 50, and the response says so (`moreOrders`) so the page can tell the person instead of silently hiding orders. A very regular customer made this visible.
- Orders and customers have addresses (`#/orders/<id>`, `#/customers/<id>`), so one page can link straight to another and a link can be shared.

**Promotions**
- Staff can read; only administrators can change anything, the same rule as the pricing settings they live in.
- Every change is read, applied, checked by the pricing engine's own rules, and saved as one step, queued behind any other change, so two administrators editing at once cannot overwrite each other. The tests prove this by simulating a slow store, because the real store is fast enough to hide the problem; without the queue, those tests fail.
- A paused promotion is kept (with its history) but not offered at checkout. It is still validated, so a paused promotion cannot hold a code that would clash later.
- A promotion that was ever used (a live order holds a use, or a paid order that still stands used it) cannot be deleted, because orders and the books refer to it; it can be paused. The page disables the button and the server refuses anyway.
- Creating is safe to repeat (same idempotency key and content returns the same promotion). The server chooses the id.
- On the page, "last day" means the whole of that day, while the server stores an exclusive end instant. The conversion is a pure function with property tests, including that any promotion loaded into the form and rebuilt comes back identical.

**Browser tests (Playwright)**
- They start the real API and dashboard on a throwaway, seeded, in-memory database, so they never touch real data.
- They check what happened on the server, not only what the screen shows. One test crosses roles: an administrator creates a coupon in the browser, then a customer's cart is priced with it through the API, then the coupon is paused and the discount disappears.
- Automated accessibility scans (axe, WCAG 2.1 A and AA) run on every page and every dialog, and layout checks run at phone and tablet sizes.
- These tests found real problems that the simulated tests missed: a fast click on "Next" being undone by a search timer (fixed, with a regression test), text colours below the 4.5:1 contrast standard (the secondary grey, the green and red change figures, and white text on the lighter pink buttons), and two buttons whose spoken names did not contain the words they show.

## Known gaps
- No record of who changed a promotion or when; edits queue within one server process only, so running several server processes against one database would need a database-level guard.
- Promotions cannot yet target customer groups or order history.
- Only Chromium is tested. Automated accessibility checks find only part of what a person using a screen reader would; manual testing is still needed.
- The customer list cannot be exported, and the page does not show a customer's address or contact details because the system does not store them.
