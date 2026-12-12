# MarketFlow

MarketFlow is the back office of a small online shop: the part where stock, orders, discounts and refunds get sorted out, plus a dashboard to see how it's all going. It runs entirely on your own computer, with no paid services and no accounts to sign up for. Payments are simulated, so no real money moves.

I built it to get the boring, important parts right. Money is stored as whole cents, so nothing rounds away. If you click "Ship" twice, the order ships once. When something is refunded, the books are checked against the payment records, and if they ever disagree, the dashboard tells you.

**What it can't do yet:** there's no storefront for shoppers. The shopper side of the API works and is tested, but the pages for it aren't built.

> **Licence:** this is source-available, not open source. You're welcome to read it and run it for 30 days to evaluate it. Copying it, using it in a product, or using it to train or evaluate models needs a commercial licence. See [LICENSING.md](LICENSING.md).

![The MarketFlow dashboard](docs/screenshots/01-overview.png)

## What it does

- **See the business at a glance:** sales by day, this month against last, how promotions and checkout are performing, stock that is running low, and how customers split into new, repeat and loyal.
- **Run the shop:** ship, cancel and refund orders; process returns (resellable items go back on the shelf); restock from a warning in two clicks; draft supplier messages; add products and change prices.
- **Run discounts:** coupons and automatic offers (percentage, amount off, buy some get some) with dates, usage limits and combining rules. Edit, pause or retire them, and see what each has really cost and earned.
- **Know your customers:** search, group and rank them by what they have spent, and open any customer's order history.
- **Stay in control:** a bell tells you what needs attention (stock out, orders waiting to ship, late deliveries, promotions ending, books not balancing), and an activity log records every change by staff, with who, what and when. Entries cannot be edited or deleted.

| | | |
|---|---|---|
| ![Orders](docs/screenshots/03-orders.png) | ![Inventory](docs/screenshots/05-inventory.png) | ![Promotions](docs/screenshots/08-promotions.png) |
| Orders | Inventory and purchasing | Promotions |
| ![Customers](docs/screenshots/07-customers.png) | ![Notifications](docs/screenshots/02-notifications.png) | ![Activity](docs/screenshots/10-activity.png) |
| Customers | The notification bell | The activity log |

It also works on a phone ([see it](docs/screenshots/11-phone-overview.png)), and every page has been scanned for accessibility problems.

## Run it

You need [Node.js](https://nodejs.org) **22.13 or newer**. Then, from the project folder:

```powershell
# Windows PowerShell
npm install
npm run build -w @marketflow/web
$env:ADMIN_EMAIL = "you@example.com"
$env:ADMIN_PASSWORD = "choose-a-long-password"
npm run seed -w @marketflow/api      # optional: fills an EMPTY database with 60 days of demo trading
npm run dev -w @marketflow/api
```
```bash
# macOS or Linux
npm install && npm run build -w @marketflow/web
export ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=choose-a-long-password
npm run seed -w @marketflow/api
npm run dev -w @marketflow/api
```

Open **http://127.0.0.1:3000** and sign in with the email and password you chose. The dashboard and the API share that one address.

- **Demo data:** `npm run seed` plays 60 days of customers, carts, coupons, payments, shipping, returns and reordering through the real rules, so every figure is genuine and the books balance. It also creates `staff@marketflow.test` and 90 customers, all with the password `demo-password-1234`. That password is for demo data only. To start again from nothing, stop the server and delete the `apps/api/data` folder.
- **Your admin account** is created the first time the server starts, from `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
- **The server refuses to start in production** with the development secret or an in-memory database. See [`.env.example`](.env.example) for every setting.
- **To watch one purchase happen end to end** (rules, product, cart, coupon, tax, shipping, payment, shipping the order, a return, the books), keep the server running, open a second terminal with the same two variables, and run `npm run demo -w @marketflow/api`.

New to the dashboard? Read the [user guide](docs/USER_GUIDE.md).

## Who can do what

| | Shopper | Staff | Administrator |
|---|:---:|:---:|:---:|
| Use their own cart, checkout and orders | yes | | |
| See the dashboard, orders, stock, customers | | yes | yes |
| Ship, cancel and refund orders, process returns | | yes | yes |
| Restock, receive deliveries, add products, change prices | | yes | yes |
| See promotions | | yes | yes |
| Create, edit, pause and delete promotions | | | yes |
| Change pricing rules (tax, shipping, returns policy) | | | yes |
| Create staff and administrator accounts | | | yes |
| Read the activity log | | | yes |

Every route declares who may call it, and a test fails if one does not. See [the security model](docs/adr/0007-api-security-model.md).

## How it is built

```mermaid
flowchart LR
  Browser["Dashboard<br/>(React, in the browser)"] -->|"JSON over HTTP"| API["API<br/>(Fastify)"]
  API --> Orders[orders] & Pricing[pricing] & Inventory[inventory] & Refunds[refunds] & Catalog[catalog]
  Orders & Pricing & Inventory & Refunds & Catalog --> Storage[("storage<br/>SQLite")]
  Money[money] -.used by.-> Orders & Pricing & Refunds & Catalog
```

The business rules live in small packages that know nothing about HTTP or databases, and are tested on their own. The API wires them together and adds security. The dashboard is a plain browser app served by the same process, so there is nothing else to deploy.

| Package | What it is responsible for |
|---|---|
| [`packages/money`](packages/money) | Money as whole cents, half-even rounding, splitting an amount without losing a cent |
| [`packages/catalog`](packages/catalog) | Categories, products, variants, and a price history that is only ever added to |
| [`packages/inventory`](packages/inventory) | A stock ledger that is only ever added to, and time-limited reservations |
| [`packages/orders`](packages/orders) | Cart to paid to shipped, with every step safe to repeat |
| [`packages/pricing`](packages/pricing) | Promotions, tax and shipping, as a pure calculation |
| [`packages/refunds`](packages/refunds) | Returns, refunds, a double-entry journal, and reconciliation |
| [`packages/storage`](packages/storage) | SQLite storage, migrations, and the database-level safeguards |
| [`packages/concurrency`](packages/concurrency) | Locks and "do this only once" helpers |
| [`apps/api`](apps/api) | The HTTP API, authentication, roles, analytics, and the demo-data generator |
| [`apps/web`](apps/web) | The dashboard, and its browser tests |

### The ideas that keep it trustworthy

- **Money is never a decimal.** Amounts are whole cents, and splitting an amount (a discount, a refund) never creates or loses a cent. ([why](docs/adr/0001-integer-money.md))
- **History is added to, not rewritten.** The stock ledger, price history, accounting journal and activity log are append-only, and the database itself refuses to alter the activity log. ([stock](docs/adr/0002-inventory-ledger-and-reservations.md), [activity](docs/adr/0012-audit-trail-and-notifications.md))
- **Every action is safe to repeat.** A double click, a retry, or a reply lost on the way back never ships, refunds or orders twice. ([why](docs/adr/0003-order-state-machine-and-idempotency.md))
- **The books must balance.** Sales, refunds and the payment records are reconciled three ways, and a mismatch raises an alert. ([why](docs/adr/0005-refunds-journal-and-reconciliation.md))
- **Dashboard figures are worked out from the books**, never kept as separate counters that could drift. Tests check each one against the underlying records. ([why](docs/adr/0010-dashboard-and-analytics.md))
- **Nothing is trusted from the outside.** Every request is validated, ownership is checked, passwords are hashed, and sign-in is rate-limited. ([why](docs/adr/0007-api-security-model.md))

All twelve design decisions, with their trade-offs and known limits, are indexed in [`docs/adr`](docs/adr/README.md).

## Tests

```powershell
npm test          # 800+ unit and integration tests across every package (fast, no browser)
npm run e2e       # 70+ browser tests against the real dashboard
```

The unit tests include property-based tests (thousands of generated cases per rule) for money, stock, pricing, refunds and the dashboard's calculations. The dashboard's integration tests run the real app against the real API and a seeded database, and check what happened on the server, not just what the screen shows.

The browser tests use Playwright. Once on each machine, install its browser with `npx playwright install chromium`. `npm run e2e` then builds the dashboard, starts the API on a throwaway in-memory database (nothing real is touched), and drives a real browser through every page and workflow, including an accessibility scan of every page and dialog and phone and tablet layouts. Failure reports land in `apps/web/playwright-report`.

Checking the tests themselves matters as much as writing them: during development, rules were deliberately broken to confirm a test fails, and several tests that could not fail were rewritten. [`CONTRIBUTING.md`](CONTRIBUTING.md) describes the habit.

To refresh the screenshots above after a design change: `$env:SCREENSHOTS = "1"; npm run e2e -w @marketflow/web -- screenshots`.

## Documentation

| | |
|---|---|
| [User guide](docs/USER_GUIDE.md) | Everyday tasks, in plain language, for the people running the shop |
| [Design decisions](docs/adr/README.md) | Why each part is built the way it is, and what it does not do |
| [Security policy](SECURITY.md) | How to report a problem, and what is and is not protected |
| [Contributing](CONTRIBUTING.md) | How to change the code safely |
| [Changelog](CHANGELOG.md) | What changed in each version |
| [Licensing](LICENSING.md) | What a commercial licence covers, how it is priced, and how to check the quality before buying |

## Known limits

MarketFlow is complete as a back office, but it is deliberately small:

- There is **no customer-facing storefront** yet. The shopper API exists and is tested, but the pages shoppers would use are not built.
- **Payments are simulated.** No money moves. Use the tokens `tok_approve`, `tok_decline`, `tok_insufficient`, `tok_timeout` or `tok_flaky` to test each outcome.
- It is built for **one server process and one currency**, and times are in UTC.
- There is **no email or push**: notifications appear in the dashboard, and supplier messages are drafts kept in the dashboard.
- It uses Node's built-in SQLite, which Node still marks as experimental (it prints a harmless warning).

Each design note ends with its own list of known gaps.

## Licence

Copyright (c) 2026 Brian Okoth. All rights reserved. MarketFlow is **source-available under an evaluation licence**: you may read the code and run it for up to 30 days to evaluate it. Anything else, including use in a product or for training or evaluating machine-learning models, needs a commercial licence. See [LICENSE](LICENSE) and [LICENSING.md](LICENSING.md).
