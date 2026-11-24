import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { formatMoneyAuto } from "../src/lib/format.js";
import { CUSTOMER, type Shop, STAFF, startShop } from "./harness.js";

let shop: Shop;
beforeAll(async () => { shop = await startShop(); }, 60_000);
afterAll(async () => { await shop.close(); });

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function signIn(who = STAFF) {
  render(<App />);
  type("Email", who.email);
  type("Password", who.password);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}
async function openDashboard() {
  await signIn();
  await screen.findByRole("heading", { name: "Store Overview" });
}
const kpi = (label: string) => (screen.getByText(label).closest(".kpi") as HTMLElement);

describe("signing in", () => {
  it("asks for credentials first, and says so clearly when they are wrong", async () => {
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    type("Email", STAFF.email);
    type("Password", "not-the-password");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("email or password is incorrect");
    expect(sessionStorage.getItem("marketflow.token")).toBeNull();
  });

  it("opens the dashboard for staff, and stays signed in after a reload", async () => {
    await openDashboard();
    expect(sessionStorage.getItem("marketflow.token")).toBeTruthy();
    document.body.innerHTML = ""; // a page reload: the app starts again, with only the saved token
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Store Overview" })).toBeInTheDocument();
  });

  it("refuses a customer account, and signing out returns to the sign-in page", async () => {
    await signIn(CUSTOMER);
    expect(await screen.findByRole("heading", { name: "Staff only" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Store Overview" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(sessionStorage.getItem("marketflow.token")).toBeNull();
  });

  it("logging out from the dashboard clears the saved token", async () => {
    await openDashboard();
    fireEvent.click(screen.getByRole("button", { name: /Log out/ }));
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(sessionStorage.getItem("marketflow.token")).toBeNull();
  });
});

describe("the overview shows what the server says", () => {
  it("key figures match the API exactly", async () => {
    await openDashboard();
    const k = (await shop.call("GET", "/admin/analytics/kpis", { token: await shop.token() })).body;
    await waitFor(() => expect(kpi("Products live").querySelector("strong")).toHaveTextContent(String(k.productsLive.value)));
    expect(kpi("Low stock items").querySelector("strong")).toHaveTextContent(String(k.lowStock.count));
    expect(kpi("Monthly revenue").querySelector("strong")).toHaveTextContent(formatMoneyAuto(k.monthlyRevenue.amount));
    expect(kpi("Orders awaiting").querySelector("strong")).toHaveTextContent(String(k.ordersAwaiting.count));
    expect(kpi("Products live")).toHaveTextContent(`${k.productsLive.skus} SKUs on sale`);
  });

  it("the sales chart has a readable table behind it, one row per day", async () => {
    await openDashboard();
    const chart = await screen.findByRole("img", { name: /Net sales by day, Jun 2026/ });
    expect(chart).toBeInTheDocument();
    const rows = within(screen.getByRole("table", { name: "Net sales by day" })).getAllByRole("row");
    expect(rows).toHaveLength(1 + 30); // header + the 30 days of June
  });

  it("moves between months and shows that month's total", async () => {
    await openDashboard();
    await screen.findByRole("img", { name: /Jun 2026/ });
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await screen.findByRole("img", { name: /Net sales by day, May 2026/ });
    const may = (await shop.call("GET", "/admin/analytics/sales-trend?month=2026-05", { token: await shop.token() })).body;
    expect(screen.getByText("May 2026")).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Net sales by day" })).getAllByRole("row")).toHaveLength(1 + 31);
    expect(screen.getByRole("region", { name: "Sales Trends" })).toHaveTextContent(`${formatMoneyAuto(may.total)} net sales from ${may.orders} paid orders`);
  });

  it("downloads the month as a CSV with one line per day", async () => {
    await openDashboard();
    await screen.findByRole("img", { name: /Jun 2026/ });
    let blob: Blob | undefined;
    URL.createObjectURL = vi.fn((b: Blob) => { blob = b; return "blob:x"; });
    URL.revokeObjectURL = vi.fn();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(blob).toBeDefined();
    const lines = (await (blob as Blob).text()).split("\r\n");
    expect(lines[0]).toBe("Date,Net sales,Paid orders");
    expect(lines).toHaveLength(1 + 30);
    expect(lines[1]).toMatch(/^2026-06-01,-?\d+\.\d{2},\d+$/);
  });

  it("changes the promotion window and reloads that card", async () => {
    await openDashboard();
    await screen.findByText("Coupon usage");
    fireEvent.change(screen.getByRole("combobox", { name: "Time window" }), { target: { value: "30" } });
    await waitFor(() => expect(shop.requests).toContain("GET /admin/analytics/promotions?days=30"));
    const p = (await shop.call("GET", "/admin/analytics/promotions?days=30", { token: await shop.token() })).body;
    await waitFor(() => expect(screen.getByText("Coupon usage").closest(".tile")).toHaveTextContent(`${p.couponUsage.ratePct.toFixed(1)}%`));
  });

  it("lists the three most urgent stock warnings, each with its actions", async () => {
    await openDashboard();
    const region = await screen.findByRole("region", { name: "Inventory Warnings" });
    const rows = await within(region).findAllByRole("listitem");
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(within(row).getByRole("button", { name: /^Restock / })).toBeInTheDocument();
      expect(within(row).getByRole("button", { name: /^Contact supplier about / })).toBeInTheDocument();
      expect(within(row).getByRole("img", { name: /of the safe cover remains|No stock left/ })).toBeInTheDocument();
    }
    expect(within(region).getByRole("link", { name: /View all/ })).toHaveAttribute("href", "#/inventory");
  });

  it("splits every customer into exactly one segment", async () => {
    await openDashboard();
    const region = await screen.findByRole("region", { name: "Customer Segments" });
    const rows = await within(region).findAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(region).toHaveTextContent("40 customers");
    const shares = rows.map((r) => Number(/(\d+\.\d)%/.exec(r.textContent ?? "")?.[1]));
    expect(shares.reduce((a, b) => a + b, 0)).toBeGreaterThan(99.5);
    expect(shares.reduce((a, b) => a + b, 0)).toBeLessThan(100.5);
  });

  it("shows the pricing rules in a dialog that closes with Escape and gives focus back", async () => {
    await openDashboard();
    const open = await screen.findByRole("button", { name: /View pricing rules/ });
    open.focus();
    fireEvent.click(open);
    const dialog = await screen.findByRole("dialog", { name: "Pricing rules" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(await within(dialog).findByText("Welcome 10%")).toBeInTheDocument();
    expect(within(dialog).getByText("WELCOME10")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(open).toHaveFocus();
  });
});

describe("moving around", () => {
  it("each page opens from the sidebar and marks where you are", async () => {
    await openDashboard();
    for (const [name, heading] of [["Orders", "Orders"], ["Products", "Products"], ["Inventory", "Inventory"], ["Dashboard", "Store Overview"]] as const) {
      fireEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name }));
      await screen.findByRole("heading", { level: 1, name: heading });
      expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name })).toHaveAttribute("aria-current", "page");
    }
  });

  it("an address that does not exist says so and offers the way back", async () => {
    await openDashboard();
    window.location.hash = "#/nothing-here";
    expect(await screen.findByText("Page not found")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the dashboard" })).toHaveAttribute("href", "#/");
  });
});

describe("when something goes wrong", () => {
  it("a card that cannot load shows a clear message with a way to retry, and recovers", async () => {
    await openDashboard();
    await screen.findByText("Coupon usage");
    shop.breakNetwork((url) => url.includes("/inventory-warnings"));
    fireEvent.click(screen.getByRole("button", { name: /Refresh all figures/ }));
    const alert = await within(screen.getByRole("region", { name: "Inventory Warnings" })).findByRole("alert");
    expect(alert).toHaveTextContent("Cannot reach the server");
    shop.works();
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await within(screen.getByRole("region", { name: "Inventory Warnings" })).findAllByRole("listitem");
  });

  it("one failing card does not blank the others", async () => {
    await openDashboard();
    await screen.findByText("Coupon usage");
    shop.breakNetwork((url) => url.includes("/customer-segments"));
    fireEvent.click(screen.getByRole("button", { name: /Refresh all figures/ }));
    await within(screen.getByRole("region", { name: "Customer Segments" })).findByRole("alert");
    expect(kpi("Products live").querySelector("strong")).toHaveTextContent("13");
    expect(screen.getByText("Coupon usage")).toBeInTheDocument();
    shop.works();
  });
});
