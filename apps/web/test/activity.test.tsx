import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.js";
import { ADMIN, type Shop, STAFF, startShop } from "./harness.js";

let shop: Shop;
let admin: string;
let staff: string;
beforeEach(async () => {
  shop = await startShop();
  admin = await shop.token(ADMIN.email, ADMIN.password);
  staff = await shop.token();
}, 60_000);
afterEach(async () => { await shop.close(); });

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function open(who = ADMIN, route = "#/activity") {
  window.location.hash = route;
  render(<App />);
  type("Email", who.email);
  type("Password", who.password);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("navigation", { name: "Main" });
}
const post = (token: string, path: string, body?: unknown, key = `key-${Math.random().toString(36).slice(2)}-padding`) => shop.call("POST", path, { token, body, key });
const trail = async (query = "") => (await shop.call("GET", `/admin/audit?limit=100${query}`, { token: admin })).body;
const rows = () => within(screen.getAllByRole("table")[0] as HTMLElement).getAllByRole("row").slice(1).filter((r) => !r.classList.contains("sub"));

/** A handful of real changes, made through the API as different people. */
async function doThings() {
  const product = (await shop.call("GET", "/admin/products", { token: staff })).body.products[0];
  const sku = product.variants[0].sku;
  await shop.call("PATCH", `/variants/${sku}/price`, { token: staff, body: { priceMinor: product.variants[0].price.amount + 100 } });
  await post(admin, "/admin/promotions", { name: "Flash 20%", code: "FLASH20", priority: 0, effect: { type: "percent", bps: 2000, target: { kind: "all" } } });
  await post(staff, "/admin/purchase-orders", { sku, qty: 12 });
  const paid = (await shop.call("GET", "/orders?state=paid&limit=1", { token: staff })).body.orders[0];
  await post(staff, `/orders/${paid.id}/fulfill`);
  return { sku, paidId: paid.id as string };
}

describe("who can see it", () => {
  it("administrators get an Activity link and the page", async () => {
    await open();
    const link = within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Activity" });
    expect(link).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("heading", { level: 1, name: "Activity" })).toBeInTheDocument();
  });

  it("staff have no link, and if they reach the address anyway they are told, without the server being asked", async () => {
    await open(STAFF, "#/");
    expect(within(screen.getByRole("navigation", { name: "Main" })).queryByRole("link", { name: "Activity" })).not.toBeInTheDocument();
    window.location.hash = "#/activity";
    expect(await screen.findByText("Only administrators can view the activity log.")).toBeInTheDocument();
    expect(shop.requests.filter((r) => r.startsWith("GET /admin/audit"))).toEqual([]);
  });
});

describe("the list", () => {
  it("shows what the server recorded, newest first, with who did it and what it was", async () => {
    const { sku } = await doThings();
    await open();
    await screen.findByText("Price changed");
    const api = (await trail()).entries as any[];
    const shown = rows();
    expect(shown).toHaveLength(api.length);
    api.forEach((e, i) => {
      expect(shown[i]).toHaveTextContent(e.summary);
      expect(shown[i]).toHaveTextContent(e.actor.email);
      expect(shown[i]).toHaveTextContent(e.actor.role);
    });
    expect(shown[0]).toHaveTextContent("Order shipped"); // the last thing done
    const price = shown.find((r) => r.textContent?.includes("Price changed")) as HTMLElement;
    expect(price).toHaveTextContent(`Changed the price of ${sku}`);
  });

  it("opens the details of an entry, such as the old and new price", async () => {
    const { sku } = await doThings();
    await open();
    await screen.findByText("Price changed");
    const entry = ((await trail()).entries as any[]).find((e) => e.action === "price.change");
    fireEvent.click(screen.getByRole("button", { name: `Show details of entry ${entry.seq}` }));
    const detail = await screen.findByText("from");
    const list = detail.closest("dl") as HTMLElement;
    expect(list).toHaveTextContent(`sku${sku}`);
    expect(list).toHaveTextContent(`from${entry.details.from}`);
    expect(list).toHaveTextContent(`to${entry.details.to}`);
    fireEvent.click(screen.getByRole("button", { name: `Hide details of entry ${entry.seq}` }));
    expect(screen.queryByText("from")).not.toBeInTheDocument();
  });

  it("links to what was changed", async () => {
    const { paidId } = await doThings();
    await open();
    await screen.findByText("Order shipped");
    const row = rows().find((r) => r.textContent?.includes("Order shipped")) as HTMLElement;
    const link = within(row).getByRole("link", { name: "order" });
    expect(link).toHaveAttribute("href", `#/orders/${paidId}`);
    fireEvent.click(link);
    expect(await screen.findByRole("dialog", { name: `Order ${paidId.slice(-8)}` })).toBeInTheDocument();
  });

  it("says so when nothing has been recorded", async () => {
    await open();
    expect(await screen.findByText("Nothing matches.")).toBeInTheDocument();
  });
});

describe("filtering", () => {
  it("by kind of change", async () => {
    await doThings();
    await open();
    await screen.findByText("Price changed");
    fireEvent.change(screen.getByRole("combobox", { name: "Kind of change" }), { target: { value: "promotion." } });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent("Promotion created");
    expect(shop.requests).toContain("GET /admin/audit?limit=20&offset=0&action=promotion.");
  });

  it("by words, once typing pauses", async () => {
    const { sku } = await doThings();
    await open();
    await screen.findByText("Price changed");
    const before = shop.requests.filter((r) => r.includes("q=")).length;
    for (const typed of ["F", "FL", "FLASH"]) type("Search activity", typed);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent("Flash 20%");
    expect(shop.requests.filter((r) => r.includes("q=")).slice(before)).toEqual(["GET /admin/audit?limit=20&offset=0&q=FLASH"]);
    type("Search activity", sku);
    await waitFor(() => expect(rows().length).toBeGreaterThanOrEqual(2)); // the price change and the purchase order
    for (const r of rows()) expect(r).toHaveTextContent(sku);
  });

  it("by day, with the last day included; and a back-to-front range is explained and sends nothing", async () => {
    await doThings();
    const today = shop.clock.now().toISOString().slice(0, 10);
    await open();
    await screen.findByText("Price changed");
    type("To day", today);
    await waitFor(() => expect(shop.requests.some((r) => r.includes(`to=${encodeURIComponent(new Date(Date.parse(today) + 86_400_000).toISOString())}`))).toBe(true));
    expect(rows().length).toBeGreaterThanOrEqual(4); // today's changes are all included
    type("To day", "2020-01-01");
    expect(await screen.findByText("Nothing matches.")).toBeInTheDocument();
    const sent = shop.requests.length;
    type("From day", "2026-12-31");
    expect(await screen.findByRole("alert")).toHaveTextContent("The last day cannot be before the first day.");
    expect(shop.requests.length).toBe(sent);
  });

  it("typing something that does not change the search leaves you on the page you are on", async () => {
    for (let i = 0; i < 25; i++) await post(staff, "/admin/purchase-orders", { sku: "TEE-RED", qty: i + 1 });
    await open();
    await screen.findByText(/Showing 1–20 of 25/);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/Showing 21–25 of 25/);
    type("Search activity", "   ");
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(screen.getByText(/Showing 21–25 of 25/)).toBeInTheDocument();
  });
});

describe("paging", () => {
  it("pages through everything without overlap, and disables the buttons at either end", async () => {
    for (let i = 0; i < 25; i++) await post(staff, "/admin/purchase-orders", { sku: "TEE-RED", qty: i + 1 });
    await open();
    await screen.findByText(/Showing 1–20 of 25/);
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    const first = rows().map((r) => r.textContent);
    expect(first).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/Showing 21–25 of 25/);
    const second = rows().map((r) => r.textContent);
    expect(second).toHaveLength(5);
    expect(second.filter((r) => first.includes(r))).toEqual([]);
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });
});

describe("when something goes wrong", () => {
  it("a failed reload keeps the last list and says it is out of date", async () => {
    await doThings();
    await open();
    await screen.findByText("Price changed");
    shop.breakNetwork((url) => url.includes("/admin/audit"));
    fireEvent.change(screen.getByRole("combobox", { name: "Kind of change" }), { target: { value: "order." } });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Cannot reach the server");
    expect(alert).toHaveTextContent("last time they loaded");
    expect(rows().length).toBeGreaterThan(0);
    shop.works();
  });
});
