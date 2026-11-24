import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.js";
import { type Shop, STAFF, startShop } from "./harness.js";

let shop: Shop;
let token: string;
beforeEach(async () => {
  shop = await startShop();
  token = await shop.token();
}, 60_000);
afterEach(async () => { await shop.close(); });

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function open(route = "#/") {
  window.location.hash = route;
  render(<App />);
  type("Email", STAFF.email);
  type("Password", STAFF.password);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("navigation", { name: "Main" }); // the sign-in page has an h1 too, so wait for the real app
}
const get = async (path: string) => (await shop.call("GET", path, { token })).body;
const toast = (text: string | RegExp) => screen.findByText(text);

describe("restocking from the dashboard", () => {
  it("orders stock from a warning; the purchase order exists and the card shows it as on order", async () => {
    const before = await get("/admin/analytics/inventory-warnings?limit=3");
    const target = before.items[0];
    const posBefore = (await get("/admin/purchase-orders?status=ordered")).purchaseOrders.length;
    await open();
    fireEvent.click(await screen.findByRole("button", { name: `Restock Now: ${target.label}` }));
    const dialog = await screen.findByRole("dialog", { name: `Restock ${target.label}` });
    const qty = within(dialog).getByLabelText("Quantity to order") as HTMLInputElement;
    const expected = target.suggestedQty > 0 ? target.suggestedQty : 10;
    expect(qty.value).toBe(String(expected)); // pre-filled with what would cover the next 30 days
    fireEvent.click(within(dialog).getByRole("button", { name: "Create purchase order" }));
    await toast(new RegExp(`Ordered ${expected} × `));

    const pos = (await get("/admin/purchase-orders?status=ordered")).purchaseOrders;
    expect(pos).toHaveLength(posBefore + 1);
    expect(pos[0]).toMatchObject({ sku: target.sku, qty: expected, status: "ordered" });
    const after = await get("/admin/analytics/inventory-warnings?limit=3");
    const row = after.items.find((i: any) => i.sku === target.sku);
    expect(row.onOrder).toBe(target.onOrder + expected);
    await waitFor(() => expect(screen.getByRole("region", { name: "Inventory Warnings" })).toHaveTextContent(`${row.onOrder} on order`));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("a double click orders once", async () => {
    const target = (await get("/admin/analytics/inventory-warnings?limit=3")).items[0];
    const posBefore = (await get("/admin/purchase-orders?status=ordered")).purchaseOrders.length;
    await open();
    fireEvent.click(await screen.findByRole("button", { name: `Restock Now: ${target.label}` }));
    const submit = within(await screen.findByRole("dialog")).getByRole("button", { name: "Create purchase order" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await toast(/^Ordered /);
    expect((await get("/admin/purchase-orders?status=ordered")).purchaseOrders).toHaveLength(posBefore + 1);
  });

  it("if the confirmation is lost on its way back, trying again does not order twice", async () => {
    const target = (await get("/admin/analytics/inventory-warnings?limit=3")).items[0];
    const before = (await get("/admin/purchase-orders?status=ordered")).purchaseOrders.length;
    shop.loseReply((m, u) => m === "POST" && u === "/admin/purchase-orders");
    await open();
    fireEvent.click(await screen.findByRole("button", { name: `Restock Now: ${target.label}` }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create purchase order" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Cannot reach the server");
    expect((await get("/admin/purchase-orders?status=ordered")).purchaseOrders).toHaveLength(before + 1); // it did happen
    fireEvent.click(within(dialog).getByRole("button", { name: "Create purchase order" })); // the user, unsure, tries again
    await toast(/^Ordered /);
    expect((await get("/admin/purchase-orders?status=ordered")).purchaseOrders).toHaveLength(before + 1); // still just one
  });

  it("will not submit a quantity that makes no sense", async () => {
    const target = (await get("/admin/analytics/inventory-warnings?limit=3")).items[0];
    await open();
    fireEvent.click(await screen.findByRole("button", { name: `Restock Now: ${target.label}` }));
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Create purchase order" });
    for (const bad of ["0", "-3", "1.5", "", "2000000"]) {
      fireEvent.change(within(dialog).getByLabelText("Quantity to order"), { target: { value: bad } });
      expect(submit, `quantity ${JSON.stringify(bad)}`).toBeDisabled();
    }
    fireEvent.change(within(dialog).getByLabelText("Quantity to order"), { target: { value: "5" } });
    expect(submit).toBeEnabled();
  });

  it("contacting the supplier saves a draft to the outbox, which the Inventory page lists", async () => {
    const target = (await get("/admin/analytics/inventory-warnings?limit=3")).items[0];
    await open();
    fireEvent.click(await screen.findByRole("button", { name: `Contact supplier about ${target.label}` }));
    await toast(new RegExp(`Restock request for .* saved to the outbox`));
    const outbox = (await get("/admin/outbox")).messages;
    expect(outbox).toHaveLength(1);
    expect(outbox[0].subject).toContain(target.name);
    expect(outbox[0].body).toContain(target.sku);
    window.location.hash = "#/inventory";
    const card = await screen.findByRole("region", { name: "Supplier outbox" });
    expect(await within(card).findByText(outbox[0].subject)).toBeInTheDocument();
  });

  it("marking a purchase order received adds exactly that stock", async () => {
    const po = (await get("/admin/purchase-orders?status=ordered")).purchaseOrders[0];
    const stockBefore = (await get(`/inventory/${po.sku}`)).onHand;
    await open("#/inventory");
    fireEvent.click(await screen.findByRole("button", { name: `Mark received: ${po.sku}` }));
    await toast(new RegExp(`Received ${po.qty} × ${po.sku}`));
    expect((await get(`/inventory/${po.sku}`)).onHand).toBe(stockBefore + po.qty);
    expect((await get("/admin/purchase-orders")).purchaseOrders.find((p: any) => p.id === po.id).status).toBe("received");
    await waitFor(() => expect(screen.queryByRole("button", { name: `Mark received: ${po.sku}` })).not.toBeInTheDocument());
  });
});

describe("working on orders", () => {
  const firstOrder = async (state: string) => (await get(`/orders?state=${state}&limit=1`)).orders[0];
  const openOrder = async (id: string) => fireEvent.click(await screen.findByRole("row", { name: `Open order ${id.slice(-8)}` }));
  const tab = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("filters by status", async () => {
    await open("#/orders");
    await screen.findAllByRole("row", { name: /^Open order/ });
    tab("Awaiting shipment");
    await waitFor(() => expect(shop.requests).toContain("GET /orders?limit=15&offset=0&state=paid"));
    await waitFor(() => {
      const badges = screen.getAllByRole("row", { name: /^Open order/ }).map((r) => within(r).getByText(/^(Paid|Shipped|Cancelled|Returned|Awaiting payment|Cart)$/).textContent);
      expect(badges.length).toBeGreaterThan(0);
      expect(new Set(badges)).toEqual(new Set(["Paid"]));
    });
  });

  it("opens an order with the keyboard, traps focus inside, and closes with Escape", async () => {
    const order = await firstOrder("paid");
    await open("#/orders");
    const row = await screen.findByRole("row", { name: `Open order ${order.id.slice(-8)}` });
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: "Mark as shipped" });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("marks a paid order as shipped, and the server agrees", async () => {
    const order = await firstOrder("paid");
    await open("#/orders");
    await openOrder(order.id);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Mark as shipped" }));
    await toast("Marked as shipped");
    expect((await get(`/orders/${order.id}`)).state).toBe("fulfilled");
    expect((await get("/admin/reconciliation")).balanced).toBe(true);
    await waitFor(() => expect(within(screen.getByRole("dialog")).queryByRole("button", { name: "Mark as shipped" })).not.toBeInTheDocument());
  });

  it("clicking 'Mark as shipped' twice ships it once and shows no error", async () => {
    const order = await firstOrder("paid");
    await open("#/orders");
    await openOrder(order.id);
    const button = await within(await screen.findByRole("dialog")).findByRole("button", { name: "Mark as shipped" });
    fireEvent.click(button);
    fireEvent.click(button);
    await toast("Marked as shipped");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect((await get(`/orders/${order.id}`)).history.filter((h: any) => h.to === "fulfilled")).toHaveLength(1);
  });

  it("if the answer to 'Mark as shipped' is lost, trying again ships it once and succeeds", async () => {
    const order = await firstOrder("paid");
    shop.loseReply((m, u) => m === "POST" && u === `/orders/${order.id}/fulfill`);
    await open("#/orders");
    await openOrder(order.id);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Mark as shipped" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Cannot reach the server");
    expect((await get(`/orders/${order.id}`)).state).toBe("fulfilled"); // it did ship
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark as shipped" })); // the user tries again
    await toast("Marked as shipped");
    expect(screen.queryByText(/cannot move order/i)).not.toBeInTheDocument(); // no confusing "already shipped" error
    expect((await get(`/orders/${order.id}`)).history.filter((h: any) => h.to === "fulfilled")).toHaveLength(1);
  });

  it("cancels a paid order only after confirming, and refunds it in full", async () => {
    const order = await firstOrder("paid");
    await open("#/orders");
    await openOrder(order.id);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Cancel order" }));
    const confirm = await within(dialog).findByRole("alertdialog", { name: "Confirm cancel" });
    expect(confirm).toHaveTextContent("in full?");
    fireEvent.click(within(confirm).getByRole("button", { name: "Keep it" })); // backing out changes nothing
    expect((await get(`/orders/${order.id}`)).state).toBe("paid");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel order" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Yes, cancel" }));
    await toast("Order cancelled");
    const after = await get(`/orders/${order.id}`);
    expect(after.state).toBe("cancelled");
    expect(after.refundDue.amount).toBe(order.payable.amount);
    expect((await get(`/orders/${order.id}/refunds`)).refunded.amount).toBe(order.payable.amount);
    expect((await get("/admin/reconciliation")).balanced).toBe(true);
  });

  it("processes a return: refunds the items, restocks them, and the books still balance", async () => {
    const fulfilled = (await get("/orders?state=fulfilled&limit=10")).orders;
    const order = fulfilled.find((o: any) => o.lines.length > 0);
    const line = order.lines[0];
    const stockBefore = (await get(`/inventory/${line.sku}`)).onHand;
    const refundedBefore = (await get(`/orders/${order.id}/refunds`)).refunded.amount;
    await open("#/orders");
    tab("Shipped");
    await openOrder(order.id);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Process a return" }));
    const submit = await within(dialog).findByRole("button", { name: "Refund selected items" });
    expect(submit).toBeDisabled(); // nothing chosen yet
    fireEvent.change(within(dialog).getByLabelText(`Units of ${line.sku} coming back`), { target: { value: String(line.qty + 1) } });
    expect(submit).toBeDisabled(); // more than were bought
    fireEvent.change(within(dialog).getByLabelText(`Units of ${line.sku} coming back`), { target: { value: "1" } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await toast(/^Refunded \$/);
    expect((await get(`/orders/${order.id}/refunds`)).refunded.amount).toBeGreaterThan(refundedBefore);
    expect((await get(`/inventory/${line.sku}`)).onHand).toBe(stockBefore + 1);
    expect((await get("/admin/reconciliation")).balanced).toBe(true);
  });

  it("returned goods marked damaged are refunded but not put back on the shelf", async () => {
    const order = (await get("/orders?state=fulfilled&limit=10")).orders[0];
    const line = order.lines[0];
    const stockBefore = (await get(`/inventory/${line.sku}`)).onHand;
    await open("#/orders");
    tab("Shipped");
    await openOrder(order.id);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Process a return" }));
    fireEvent.change(await within(dialog).findByLabelText(`Units of ${line.sku} coming back`), { target: { value: "1" } });
    fireEvent.change(within(dialog).getByLabelText(`Condition of returned ${line.sku}`), { target: { value: "damaged" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Refund selected items" }));
    await toast(/^Refunded \$/);
    expect((await get(`/inventory/${line.sku}`)).onHand).toBe(stockBefore);
  });
});

describe("managing products", () => {
  const firstProduct = async () => (await get("/admin/products?limit=100")).products[0];

  it("changes a price: bad input is blocked, a good one takes effect on the server", async () => {
    const product = await firstProduct();
    const sku = product.variants[0].sku;
    await open("#/products");
    fireEvent.click(await screen.findByRole("button", { name: `Show versions of ${product.name}` }));
    fireEvent.click(await screen.findByRole("button", { name: `Change price of ${sku}` }));
    const dialog = await screen.findByRole("dialog", { name: `Change price of ${sku}` });
    const save = within(dialog).getByRole("button", { name: "Save price" });
    for (const bad of ["12.345", "abc", "", "-1", "1,000"]) {
      fireEvent.change(within(dialog).getByLabelText("New price"), { target: { value: bad } });
      expect(save, bad).toBeDisabled();
    }
    fireEvent.change(within(dialog).getByLabelText("New price"), { target: { value: "19.99" } });
    fireEvent.click(save);
    await toast(new RegExp(`New price for ${sku}: \\$19\\.99`));
    const updated = (await get("/admin/products?limit=100")).products.find((p: any) => p.id === product.id).variants.find((v: any) => v.sku === sku);
    expect(updated.price.amount).toBe(1999);
  });

  it("hides a product from customers and shows it again", async () => {
    const product = await firstProduct();
    await open("#/products");
    fireEvent.click(await screen.findByRole("button", { name: `Hide ${product.name}` }));
    await toast(`${product.name} is now hidden from customers`);
    expect((await shop.call("GET", "/products?limit=100")).body.products.some((p: any) => p.id === product.id)).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: `Show ${product.name}` }));
    await toast(`${product.name} is now on sale`);
    expect((await shop.call("GET", "/products?limit=100")).body.products.some((p: any) => p.id === product.id)).toBe(true);
  });

  it("explains every problem with a new product before sending anything", async () => {
    await open("#/products/new");
    const dialog = await screen.findByRole("dialog", { name: "New product" });
    const before = shop.requests.filter((r) => r.startsWith("POST /products")).length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Add product" }));
    const problems = await within(dialog).findByRole("alert");
    expect(problems).toHaveTextContent("Give the product a name.");
    expect(problems).toHaveTextContent("Choose a category.");
    expect(problems).toHaveTextContent("Row 1: the SKU needs 2 to 32 letters, digits or dashes.");
    expect(problems).toHaveTextContent("Row 1: Enter a price");
    expect(shop.requests.filter((r) => r.startsWith("POST /products")).length).toBe(before);
  });

  it("creates a product with a new category, and everything arrives as typed", async () => {
    await open("#/products/new");
    const dialog = await screen.findByRole("dialog", { name: "New product" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Test Lamp" } });
    fireEvent.change(within(dialog).getByLabelText("Category"), { target: { value: "__new__" } });
    fireEvent.change(within(dialog).getByLabelText("New category name"), { target: { value: "Lighting" } });
    fireEvent.change(within(dialog).getByLabelText("SKU 1"), { target: { value: "lamp-test" } });
    fireEvent.change(within(dialog).getByLabelText("Price 1"), { target: { value: "24.50" } });
    fireEvent.change(within(dialog).getByLabelText("Weight 1"), { target: { value: "800" } });
    fireEvent.change(within(dialog).getByLabelText("Tax category 1"), { target: { value: "reduced" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add product" }));
    await toast("Added Test Lamp");
    const created = (await get("/admin/products?limit=100")).products.find((p: any) => p.name === "Test Lamp");
    expect(created.variants).toEqual([{ sku: "LAMP-TEST", attributes: {}, weightGrams: 800, taxCategory: "reduced", price: { amount: 2450, currency: "USD" } }]);
    expect((await get("/categories")).categories.some((c: any) => c.name === "Lighting" && c.id === created.categoryId)).toBe(true);
    await waitFor(() => expect(window.location.hash).toBe("#/products"));
  });

  it("shows the server's reason when a SKU is already taken", async () => {
    const existing = (await firstProduct()).variants[0].sku;
    await open("#/products/new");
    const dialog = await screen.findByRole("dialog", { name: "New product" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Clash" } });
    await waitFor(() => expect(within(dialog).getByLabelText("Category")).toBeInTheDocument());
    const select = within(dialog).getByLabelText("Category") as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(2));
    fireEvent.change(select, { target: { value: select.options[1]?.value } });
    fireEvent.change(within(dialog).getByLabelText("SKU 1"), { target: { value: existing } });
    fireEvent.change(within(dialog).getByLabelText("Price 1"), { target: { value: "5" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add product" }));
    expect(await within(dialog).findByText(new RegExp(`SKU ${existing} already exists`))).toBeInTheDocument();
    expect((await get("/admin/products?limit=100")).products.some((p: any) => p.name === "Clash")).toBe(false);
  });
});

describe("sessions and refreshing", () => {
  it("an expired sign-in sends you back to the sign-in page and says why", async () => {
    await open();
    await screen.findByRole("region", { name: "Key figures" });
    shop.clock.advance(2 * 3600 * 1000); // the token lasts one hour
    fireEvent.click(screen.getByRole("button", { name: /Refresh all figures/ }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Your session has ended. Please sign in again.");
    expect(sessionStorage.getItem("marketflow.token")).toBeNull();
  });

  it("the refresh button fetches every card again", async () => {
    await open();
    await screen.findByText("Coupon usage");
    const kpis = () => shop.requests.filter((r) => r === "GET /admin/analytics/kpis").length;
    const before = kpis();
    fireEvent.click(screen.getByRole("button", { name: /Refresh all figures/ }));
    await waitFor(() => expect(kpis()).toBe(before + 1));
  });
});
