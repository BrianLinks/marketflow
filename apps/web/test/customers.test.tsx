import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { App } from "../src/App.js";
import { formatMoney } from "../src/lib/format.js";
import { type Shop, STAFF, startShop } from "./harness.js";

let shop: Shop;
let token: string;
beforeAll(async () => {
  shop = await startShop();
  token = await shop.token();
}, 60_000);
afterAll(async () => { await shop.close(); });

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function open(route = "#/customers") {
  window.location.hash = route;
  render(<App />);
  type("Email", STAFF.email);
  type("Password", STAFF.password);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("navigation", { name: "Main" });
}
const get = async (path: string) => (await shop.call("GET", path, { token })).body;
const rows = () => screen.getAllByRole("row", { name: /^Open / });
const emails = () => rows().map((r) => r.getAttribute("aria-label")?.replace("Open ", ""));

describe("the customer list", () => {
  it("shows the first page exactly as the server lists it, with the total", async () => {
    await open();
    await screen.findAllByRole("row", { name: /^Open / });
    const api = await get("/admin/customers?limit=15&offset=0&sort=recent");
    expect(emails()).toEqual(api.customers.map((c: any) => c.email));
    expect(screen.getByText(`Showing 1–15 of ${api.total}`)).toBeInTheDocument();
    const first = rows()[0] as HTMLElement;
    expect(first).toHaveTextContent(formatMoney(api.customers[0].spend));
  });

  it("is in the sidebar and marks where you are", async () => {
    await open();
    const link = within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Customers" });
    expect(link).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("heading", { level: 1, name: "Customers" })).toBeInTheDocument();
  });

  it("pages forward and back, and disables the buttons at either end", async () => {
    await open();
    await screen.findAllByRole("row", { name: /^Open / });
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const page2 = await get("/admin/customers?limit=15&offset=15&sort=recent");
    await waitFor(() => expect(emails()).toEqual(page2.customers.map((c: any) => c.email)));
    expect(screen.getByText(/Showing 16–30 of 40/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(screen.getByText(/Showing 31–40 of 40/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await waitFor(() => expect(screen.getByText(/Showing 16–30 of 40/)).toBeInTheDocument());
  });

  it("typing something that does not change the search leaves you on the page you are on", async () => {
    // The search box waits for a pause in typing; that wait must not drag you back to page one when nothing changed.
    await open();
    await screen.findAllByRole("row", { name: /^Open / });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/Showing 16–30/);
    type("Search customers", "   "); // only spaces: the same search as before
    await new Promise((resolve) => setTimeout(resolve, 450)); // longer than the wait
    expect(screen.getByText(/Showing 16–30/)).toBeInTheDocument();
  });

  it("searches by email once typing pauses, ignoring case, and starts again from the first page", async () => {
    await open();
    await screen.findAllByRole("row", { name: /^Open / });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(/Showing 16–30/);
    const before = shop.requests.filter((r) => r.includes("search=")).length;
    for (const typed of ["C", "CU", "CUS", "CUST", "CUSTOMER00"]) type("Search customers", typed); // typing quickly
    await screen.findByText("Showing 1–9 of 9");
    expect(emails()).toHaveLength(9);
    expect(emails().every((e) => e?.startsWith("customer00"))).toBe(true);
    const searches = shop.requests.filter((r) => r.includes("search=")).slice(before);
    expect(searches).toEqual(["GET /admin/customers?limit=15&offset=0&sort=recent&search=CUSTOMER00"]); // one question, about the finished text
  });

  it("wildcard characters are plain text, and no match says so", async () => {
    await open();
    await screen.findAllByRole("row", { name: /^Open / });
    type("Search customers", "%");
    expect(await screen.findByText("No customers match.")).toBeInTheDocument();
    type("Search customers", "");
    await screen.findAllByRole("row", { name: /^Open / });
  });

  it("filters by group, and the count agrees with the dashboard's Customer Segments card", async () => {
    await open();
    await screen.findAllByRole("row", { name: /^Open / });
    const card = await get("/admin/analytics/customer-segments");
    for (const [label, key] of [["Loyal", "loyal"], ["No purchase yet", "none"], ["Repeat buyer", "repeat"]] as const) {
      fireEvent.change(screen.getByRole("combobox", { name: "Customer group" }), { target: { value: key } });
      const count = card.segments.find((s: any) => s.key === key).count;
      await screen.findByText(new RegExp(`of ${count}$`));
      for (const r of rows()) expect(within(r).getByText(label)).toBeInTheDocument();
    }
  });

  it("sorts by highest spend", async () => {
    await open();
    await screen.findAllByRole("row", { name: /^Open / });
    fireEvent.change(screen.getByRole("combobox", { name: "Sort by" }), { target: { value: "spend" } });
    const api = await get("/admin/customers?limit=15&sort=spend");
    await waitFor(() => expect(emails()).toEqual(api.customers.map((c: any) => c.email)));
  });
});

describe("one customer", () => {
  it("opens from a row, showing what they have bought and spent", async () => {
    await open();
    const top = (await get("/admin/customers?sort=spend&limit=1")).customers[0];
    await screen.findAllByRole("row", { name: /^Open / });
    fireEvent.change(screen.getByRole("combobox", { name: "Sort by" }), { target: { value: "spend" } });
    await waitFor(() => expect(emails()[0]).toBe(top.email));
    fireEvent.click(rows()[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog", { name: top.email });
    expect(window.location.hash).toBe(`#/customers/${top.id}`);
    const facts = await within(dialog).findByText("Total spent");
    expect(facts.closest("div")).toHaveTextContent(formatMoney(top.spend));
    expect(within(dialog).getByText("Orders paid").closest("div")).toHaveTextContent(String(top.paidOrders));
    expect(within(dialog).getAllByRole("link", { name: /^Open order / }).length).toBe(50);
    expect(within(dialog).getByRole("note")).toHaveTextContent("Showing the latest 50 orders.");
  });

  it("a deep link opens straight to the customer, and Escape returns to the list", async () => {
    const some = (await get("/admin/customers?segment=first&limit=1")).customers[0];
    await open(`#/customers/${some.id}`);
    const dialog = await screen.findByRole("dialog", { name: some.email });
    expect(within(dialog).queryByRole("note")).not.toBeInTheDocument(); // few orders: nothing cut short
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(window.location.hash).toBe("#/customers");
  });

  it("an order link jumps to that order, ready to act on", async () => {
    const some = (await get("/admin/customers?segment=first&limit=1")).customers[0];
    const detail = await get(`/admin/customers/${some.id}`);
    await open(`#/customers/${some.id}`);
    const dialog = await screen.findByRole("dialog", { name: some.email });
    const order = detail.orders[0];
    fireEvent.click(within(dialog).getByRole("link", { name: `Open order ${order.id.slice(-8)}` }));
    const orderDialog = await screen.findByRole("dialog", { name: `Order ${order.id.slice(-8)}` });
    expect(window.location.hash).toBe(`#/orders/${order.id}`);
    expect(await within(orderDialog).findByText(some.email)).toBeInTheDocument();
  });

  it("an unknown customer says so instead of showing an empty box", async () => {
    await open("#/customers/usr_nobody");
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("customer not found");
  });

  it("a staff account is not shown as a customer", async () => {
    await open("#/customers/usr_seed_staff");
    expect(await within(await screen.findByRole("dialog")).findByRole("alert")).toHaveTextContent("customer not found");
  });
});

describe("when something goes wrong", () => {
  it("a failed reload keeps the last list on screen and says it is out of date", async () => {
    await open();
    await screen.findAllByRole("row", { name: /^Open / });
    shop.breakNetwork((url) => url.includes("/admin/customers"));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot reach the server");
    expect(screen.getByRole("alert")).toHaveTextContent("last time they loaded");
    expect(rows().length).toBeGreaterThan(0);
    shop.works();
  });
});
