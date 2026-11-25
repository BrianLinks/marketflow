import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.js";
import { ADMIN, type Shop, STAFF, startShop } from "./harness.js";

const DAY = 24 * 3600 * 1000;
let shop: Shop;
let token: string;

/** A shop with real alerts: every paid order has now waited three days, and a purchase order is two weeks late. */
beforeEach(async () => {
  shop = await startShop();
  const admin = await shop.token(ADMIN.email, ADMIN.password);
  await shop.call("POST", "/admin/purchase-orders", { token: admin, key: "po-for-alerts-0001", body: { sku: "TEE-RED", qty: 5 } });
  shop.clock.advance(15 * DAY);
  token = await shop.token();
}, 60_000);
afterEach(async () => { await shop.close(); });

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function open(who = STAFF, route = "#/") {
  window.location.hash = route;
  render(<App />);
  type("Email", who.email);
  type("Password", who.password);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("navigation", { name: "Main" });
}
const api = async (who?: string) => (await shop.call("GET", "/admin/notifications", { token: who ?? token })).body;
const bell = () => screen.findByRole("button", { name: /^Notifications/ });
async function openPanel() {
  fireEvent.click(await bell());
  return screen.findByRole("dialog", { name: "Notifications" });
}

describe("the bell", () => {
  it("shows how many things need attention, in its visible count and in its spoken name", async () => {
    const expected = (await api()).items.length;
    expect(expected, "the shop should have a few alerts").toBeGreaterThanOrEqual(2);
    await open();
    const b = await screen.findByRole("button", { name: `Notifications, ${expected} need attention` });
    expect(b).toHaveTextContent(String(expected));
    expect(b).toHaveAttribute("aria-expanded", "false");
    expect(b.className).toContain("bell-critical"); // a paid order has waited more than three days
  });

  it("administrators and staff both have it", async () => {
    await open(ADMIN);
    expect(await bell()).toBeInTheDocument();
  });
});

describe("the panel", () => {
  it("lists exactly what the server says, most urgent first, each with a way to look and to dismiss", async () => {
    const api0 = await api();
    await open();
    const panel = await openPanel();
    const items = await within(panel).findAllByRole("listitem");
    expect(items).toHaveLength(api0.items.length);
    api0.items.forEach((n: any, i: number) => {
      expect(items[i]).toHaveTextContent(n.title);
      expect(items[i]).toHaveTextContent(n.detail);
      expect(within(items[i] as HTMLElement).getByRole("link", { name: "View" })).toHaveAttribute("href", n.href);
      expect(within(items[i] as HTMLElement).getByRole("button", { name: `Dismiss: ${n.title}` })).toBeInTheDocument();
      expect(within(items[i] as HTMLElement).getByText(n.level === "critical" ? "Urgent" : n.level === "warning" ? "Warning" : "Notice")).toBeInTheDocument(); // not just a colour
    });
    expect(screen.getByRole("button", { name: /^Notifications/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("Escape closes it and hands the focus back to the bell; so does clicking elsewhere", async () => {
    await open();
    const b = await bell();
    await openPanel();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Notifications" })).not.toBeInTheDocument());
    expect(b).toHaveFocus();
    await openPanel();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Notifications" })).not.toBeInTheDocument());
  });

  it("'View' goes to the page and closes the panel", async () => {
    const first = (await api()).items[0];
    await open();
    const panel = await openPanel();
    fireEvent.click((await within(panel).findAllByRole("link", { name: "View" }))[0] as HTMLElement);
    await waitFor(() => expect(window.location.hash).toBe(first.href)); // the address changes a moment after the click
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Notifications" })).not.toBeInTheDocument());
  });
});

describe("dismissing", () => {
  it("one alert: it goes, the count drops, the server remembers, and nobody else is affected", async () => {
    const before = await api();
    const adminToken = await shop.token(ADMIN.email, ADMIN.password);
    await open();
    const panel = await openPanel();
    fireEvent.click(await within(panel).findByRole("button", { name: `Dismiss: ${before.items[0].title}` }));
    await waitFor(() => expect(within(panel).queryByText(before.items[0].title)).not.toBeInTheDocument());
    expect(await screen.findByRole("button", { name: `Notifications, ${before.items.length - 1} need attention` })).toBeInTheDocument();
    expect((await api()).dismissed).toBe(1);
    expect((await api(adminToken)).items).toHaveLength(before.items.length); // the administrator still sees everything
    expect(await within(panel).findByRole("button", { name: "Show 1 dismissed" })).toBeInTheDocument();
  });

  it("all at once, then bring them back", async () => {
    const before = await api();
    await open();
    const panel = await openPanel();
    fireEvent.click(await within(panel).findByRole("button", { name: "Dismiss all" }));
    expect(await within(panel).findByText("Nothing needs your attention.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Notifications" })).toBeInTheDocument(); // no count any more
    expect(within(panel).queryByRole("button", { name: "Dismiss all" })).not.toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: `Show ${before.items.length} dismissed` }));
    await waitFor(() => expect(within(panel).getAllByRole("listitem")).toHaveLength(before.items.length));
    expect((await api()).dismissed).toBe(0);
  });

  it("a dismissal sticks after a reload", async () => {
    const first = (await api()).items[0];
    await open();
    fireEvent.click(within(await openPanel()).getByRole("button", { name: `Dismiss: ${first.title}` }));
    await screen.findByRole("button", { name: /^Notifications, \d+ need attention$/ });
    document.body.innerHTML = "";
    render(<App />); // the page starts again, still signed in
    const panel = await openPanel();
    expect(within(panel).queryByText(first.title)).not.toBeInTheDocument();
  });

  it("if the confirmation is lost on its way back, trying again still works", async () => {
    const first = (await api()).items[0];
    shop.loseReply((m, u) => m === "POST" && u === "/admin/notifications/dismiss");
    await open();
    const panel = await openPanel();
    fireEvent.click(await within(panel).findByRole("button", { name: `Dismiss: ${first.title}` }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Cannot reach the server");
    fireEvent.click(within(panel).getByRole("button", { name: `Dismiss: ${first.title}` }));
    await waitFor(() => expect(within(panel).queryByText(first.title)).not.toBeInTheDocument());
    expect((await api()).dismissed).toBe(1);
  });
});

describe("keeping up", () => {
  it("fixing the problem and refreshing updates the alert, and clears it when nothing is left", async () => {
    // The seeded shop already has purchase orders on their way, so there are several late ones.
    const late = (await shop.call("GET", "/admin/purchase-orders?status=ordered", { token })).body.purchaseOrders as any[];
    expect(late.length).toBeGreaterThanOrEqual(2);
    await open();
    const panel = await openPanel();
    expect(await within(panel).findByText(`${late.length} purchase orders overdue`)).toBeInTheDocument();
    await shop.call("POST", `/admin/purchase-orders/${late[0].id}/receive`, { token });
    fireEvent.click(screen.getByRole("button", { name: /Refresh all figures/ }));
    await waitFor(() => expect(within(panel).getByText(`${late.length - 1} purchase order${late.length - 1 === 1 ? "" : "s"} overdue`)).toBeInTheDocument());
    for (const po of late.slice(1)) await shop.call("POST", `/admin/purchase-orders/${po.id}/receive`, { token });
    fireEvent.click(screen.getByRole("button", { name: /Refresh all figures/ }));
    await waitFor(() => expect(within(panel).queryByText(/purchase orders? overdue/)).not.toBeInTheDocument());
  });

  it("when it cannot load, the panel says so instead of showing nothing", async () => {
    shop.breakNetwork((url) => url.includes("/admin/notifications"));
    await open();
    const panel = await openPanel();
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Cannot reach the server");
    shop.works();
  });
});
