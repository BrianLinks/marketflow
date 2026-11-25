# MarketFlow user guide

For the people who run the shop. No technical knowledge needed. If you are setting the system up, start with the [README](../README.md).

## Signing in

![The sign-in page](screenshots/00-sign-in.png)

Open the address you were given (on your own computer it is `http://127.0.0.1:3000`) and sign in with your email and password. Your sign-in lasts an hour; after that you are taken back to the sign-in page and asked again. **Log out** is at the bottom of the left-hand menu.

What you can do depends on your role. **Staff** can run orders, stock, products and customers. **Administrators** can also change promotions and pricing rules, create accounts, and read the activity log.

## The overview

The first page shows how the shop is doing.

- **The four cards** at the top: how many products are on sale, how many items are running low, this month's sales so far (with a change against the same days last month), and how many paid orders are waiting for you to ship.
- **Sales Trends** shows each day's sales as a bar. Point at a bar to see that day's figure. Use the arrows to move between months, and **Download** to get the month as a spreadsheet file. A small red mark instead of a bar means more money went out in refunds that day than came in.
- **Promotion Performance** shows how discounts and checkout are doing over the last 7, 30 or 90 days, against the period before.
- **Inventory Warnings** lists the items most in need of attention, with **Restock Now** and **Contact Supplier** buttons.
- **Customer Segments** shows how your customers split into those who have not bought yet, bought once, bought two or three times, and bought four or more.

The small **Last updated** button at the top refreshes everything. The page also checks for new alerts by itself every minute.

## Orders

**Orders** lists every order, newest first. Use the tabs to see only those **awaiting shipment**, **awaiting payment**, **shipped**, **returned** or **cancelled**. Click an order to open it.

- **Mark as shipped** records that the parcel has gone. It is safe to click twice; it only ships once.
- **Cancel order** asks you to confirm first. A cancelled order that was already paid is refunded in full.
- **Process a return** (on a shipped order) lets you say how many of each item are coming back, and in what condition. *Resellable* items go back on the shelf; *damaged* ones are refunded but not restocked. Part of an order can be returned, and more than once, up to the number bought.

![An order opened, with its items, totals and history](screenshots/04-order-detail.png)

Money amounts show the items, any discount, shipping and tax, and what was paid and refunded.

## Stock and deliveries

**Inventory** lists every item with how many are available, how many are held for orders in progress, how many are on their way, how many sell per day, and how many days they will last.

- To order more, press **Restock** (or **Restock Now** on a warning). The form suggests enough for the next 30 days; change it if you like and press **Create purchase order**. This records that stock is on its way. It does not contact the supplier.
- **Contact Supplier** writes a draft restock request using the current figures and saves it under **Supplier outbox**. Nothing is emailed; copy it into your own email.
- When a delivery arrives, press **Mark received** next to its purchase order. The stock is added once, however many times you press it. **Cancel** drops an order you no longer expect.

## Products and prices

![The products page with one product opened to show its versions](screenshots/06-products.png)

On **Products**, click the **+** beside a product to see its versions (sizes, colours). **Hide** takes a product off sale without deleting it, and **Show** puts it back.

- **Change price** on a version sets a new price from now on. Customers who already have the item in a cart keep the price they saw. Type prices as `12.50`.
- **New product** (top right) asks for a name, a category (or a new one), and one or more versions. Each version needs a code (SKU, like `TEE-RED`), a price, a weight in grams, and a tax category. Codes are made upper-case for you.

## Customers

**Customers** lists everyone who has signed up. Search by email, filter by group (*no purchase yet*, *first purchase*, *repeat buyer*, *loyal*), and sort by newest, highest spend, most orders, or name. Click a customer to see what they have spent, when they last ordered, and their orders; click an order to open it. "Total spent" is what they paid minus what was refunded.

## Promotions

Everyone can look at **Promotions**; only administrators can change them.

For each promotion you can see what it offers, when it is on, how many times it has been used, how many paid orders used it, and how much discount it has given. A status shows whether it is *Live*, *Paused*, *Scheduled*, *Ended*, or *Used up*.

Administrators can:

![The new promotion form](screenshots/09-new-promotion.png)

- **New promotion:** choose a percentage off, an amount off, or "buy some, get some discounted"; apply it to everything, certain items, or certain categories; and optionally add a coupon code, a minimum spend, a limit on total uses and uses per customer, and first and last days. The **last day is included**.
- **Edit** a promotion. Editing a paused promotion keeps it paused.
- **Pause** and **Resume** it. A paused promotion is not offered at checkout but keeps its history.
- **Delete** a promotion that has never been used. One that orders have used cannot be deleted, so the orders that used it keep making sense; pause it instead.

## The notification bell

The bell at the top shows how many things need attention. Press it to see them. Each says what is wrong, with a **View** link to where you can deal with it.

| Alert | Means |
|---|---|
| Out of stock | An item cannot be sold at all right now. |
| Will run out in a few days | At the current rate, it will be out within three days. |
| Paid orders waiting to ship | An order was paid more than a day ago and has not shipped. It becomes urgent after three days. |
| Purchase orders overdue | Stock you ordered more than two weeks ago has not arrived. |
| Promotion ends soon / used up | A promotion ends within three days, or has run out of uses. |
| The books do not balance | The sales records and payment records disagree. Tell whoever looks after the system. |

**Dismiss** hides an alert for you only. It stays hidden until the problem is fixed; if the same problem comes back later, you are told again. **Show dismissed** brings them back.

## The activity log (administrators)

**Activity** shows every change staff have made, newest first: who did it, what they did, and when. Filter by kind of change, search by words, or choose a date range. **Details** shows extra facts, such as the old and new price. Entries cannot be changed or deleted by anyone.

## On a phone

The dashboard works on a phone. The menu moves to the top, and the cards stack one above another.

## If something goes wrong

- **"The email or password is incorrect."** Check both. After several wrong attempts you are asked to wait a minute.
- **"Your session has ended."** Sign-ins last an hour. Sign in again; nothing is lost.
- **"Cannot reach the server."** The system is not running or your connection dropped. A card that fails to refresh keeps its last figures and says they are out of date; press **Try again**.
- **A blank page or "not built yet".** Whoever set the system up needs to run `npm run build -w @marketflow/web` once.
- **There is no password reset yet.** Another administrator can create a new account for you. Keep the first administrator's password somewhere safe.
