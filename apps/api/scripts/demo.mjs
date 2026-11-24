// Walks one complete purchase against a running MarketFlow API and prints each step.
// Usage: set ADMIN_EMAIL and ADMIN_PASSWORD (same as the server), start the server, then: npm run demo -w @marketflow/api
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
  console.error("Set ADMIN_EMAIL and ADMIN_PASSWORD first (the same values the server was started with).");
  process.exit(1);
}

const run = Math.random().toString(36).slice(2, 6).toUpperCase();
const price = (m) => `${(m.amount / 100).toFixed(2)} ${m.currency}`;
const step = (text) => console.log(`\n== ${text}`);

async function call(method, path, { token, body, key, expect = [200, 201] } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { "idempotency-key": key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => null);
  if (!expect.includes(res.status)) {
    console.error(`\n${method} ${path} -> ${res.status}`, JSON.stringify(data));
    process.exit(1);
  }
  return data;
}
const keyFor = (label) => `demo-${run}-${label}-${crypto.randomUUID().slice(0, 8)}`;

step("1. Sign in as the admin");
const admin = (await call("POST", "/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })).token;
console.log("signed in");

step("2. Set the store's pricing rules: 16% VAT in KE, weight-based shipping, a 10% coupon");
await call("PUT", "/admin/pricing", {
  token: admin,
  body: {
    pricesIncludeTax: false,
    shippingTaxCategory: "standard",
    taxRules: [
      { name: "VAT", region: "KE", category: "standard", rateBps: 1600 },
      { name: "VAT reduced", region: "KE", category: "reduced", rateBps: 800 },
    ],
    shippingMethods: [
      { id: "standard", name: "Standard", regions: ["KE"], tiers: [{ upToGrams: 1000, feeMinor: 500 }, { upToGrams: 5000, feeMinor: 900 }], freeOverNetMinor: 20000 },
    ],
    promotions: [{ id: "welcome10", name: "Welcome 10%", code: "WELCOME10", priority: 0, maxUsesPerCustomer: 1, effect: { type: "percent", bps: 1000, target: { kind: "all" } } }],
  },
});
console.log("saved");

step("3. Create a product and stock it");
const category = await call("POST", "/categories", { token: admin, body: { name: `Demo ${run}` } });
const shirt = `DEMO-TEE-${run}`;
const mug = `DEMO-MUG-${run}`;
await call("POST", "/products", {
  token: admin,
  body: {
    name: `Demo products ${run}`,
    categoryId: category.id,
    variants: [
      { sku: shirt, priceMinor: 1000, weightGrams: 200 },
      { sku: mug, priceMinor: 2500, weightGrams: 300, taxCategory: "reduced" },
    ],
  },
});
for (const sku of [shirt, mug]) await call("POST", `/inventory/${sku}/receive`, { token: admin, body: { qty: 20, ref: "demo-stock" } });
console.log(`created ${shirt} (10.00, 200 g) and ${mug} (25.00, 300 g, reduced VAT), 20 of each in stock`);

step("4. A customer signs up and fills a cart (3 shirts, 1 mug)");
const email = `demo-${run.toLowerCase()}@example.com`;
const password = "demo-password-1234";
await call("POST", "/auth/register", { body: { email, password } });
const customer = (await call("POST", "/auth/login", { body: { email, password } })).token;
const order = await call("POST", "/orders", { token: customer, key: keyFor("cart") });
await call("POST", `/orders/${order.id}/items`, { token: customer, key: keyFor("add"), body: { sku: shirt, qty: 3 } });
const filled = await call("POST", `/orders/${order.id}/items`, { token: customer, key: keyFor("add"), body: { sku: mug, qty: 1 } });
console.log(`order ${order.id}, items total ${price(filled.subtotal)}`);

step("5. Preview the price with the coupon (nothing is reserved yet)");
const choices = { region: "KE", shippingMethodId: "standard", couponCodes: ["WELCOME10"] };
const quote = await call("POST", `/orders/${order.id}/quote`, { token: customer, body: choices });
console.log(`goods ${price(quote.subtotal)}, discount -${price(quote.discountTotal)}, shipping ${price(quote.shipping)}, tax ${price(quote.taxTotal)}`);
console.log(`TOTAL ${price(quote.total)}`);

step("6. Check out (fixes the price, reserves stock) and pay");
const reserved = await call("POST", `/orders/${order.id}/checkout`, { token: customer, key: keyFor("checkout"), body: choices });
console.log(`state: ${reserved.state}, payable ${price(reserved.payable)}`);
const paid = await call("POST", `/orders/${order.id}/pay`, { token: customer, key: keyFor("pay"), body: { paymentMethod: "tok_approve" } });
console.log(`state: ${paid.state}, charged ${price(paid.paidAmount)}`);

step("7. The shop ships it");
const shipped = await call("POST", `/orders/${order.id}/fulfill`, { token: admin, key: keyFor("fulfill") });
console.log(`state: ${shipped.state} (${shipped.history.map((h) => h.to).join(" -> ")})`);
const level = await call("GET", `/inventory/${shirt}`, { token: admin });
console.log(`${shirt} stock: ${level.onHand} on hand, ${level.reserved} reserved (started with 20, sold 3)`);

step("8. The customer returns one shirt; staff process the return");
const returned = await call("POST", `/orders/${order.id}/returns`, { token: admin, key: keyFor("return"), body: { items: [{ sku: shirt, qty: 1, condition: "resellable" }] } });
const refund = returned.return;
console.log(`refund ${price(refund.netRefund)} (goods ${price(refund.goodsTotal)} + tax ${price(refund.taxTotal)}); shipping is kept until the last item comes back`);
const after = await call("GET", `/inventory/${shirt}`, { token: admin });
console.log(`${shirt} stock: ${after.onHand} on hand (the returned shirt is back on the shelf)`);

step("9. Check the books: what was charged, refunded and kept, and whether everything reconciles");
const mine = await call("GET", `/orders/${order.id}/refunds`, { token: customer });
console.log(`customer's view: charged ${price(mine.captured)}, refunded ${price(mine.refunded)}, shop kept ${price(mine.kept)}`);
const books = await call("GET", "/admin/reconciliation", { token: admin });
const mineInBooks = books.orders.find((o) => o.orderId === order.id);
console.log(`books balanced: ${books.balanced} (debits ${books.totalDebits} = credits ${books.totalCredits}); provider records matched: ${books.matched}`);
console.log(`this order in the books: captured ${(mineInBooks.captured / 100).toFixed(2)}, refunded ${(mineInBooks.refunded / 100).toFixed(2)}, kept ${(mineInBooks.kept / 100).toFixed(2)}`);
if (!books.balanced) { console.error("PROBLEMS:", books.problems); process.exit(1); }

step("10. Try the same coupon again: it is limited to one use per customer");
const second = await call("POST", "/orders", { token: customer, key: keyFor("cart") });
await call("POST", `/orders/${second.id}/items`, { token: customer, key: keyFor("add"), body: { sku: shirt, qty: 1 } });
const again = await call("POST", `/orders/${second.id}/quote`, { token: customer, body: choices });
console.log(`discount ${price(again.discountTotal)}; rejected: ${JSON.stringify(again.rejectedCodes)}`);

console.log("\nDone. Every step above ran against the real server and database.");
