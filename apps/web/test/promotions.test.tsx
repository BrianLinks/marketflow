import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.js";
import { formatMoney } from "../src/lib/format.js";
import { ADMIN, type Shop, STAFF, startShop } from "./harness.js";

let shop: Shop;
let token: string;
beforeEach(async () => {
  shop = await startShop();
  token = await shop.token(ADMIN.email, ADMIN.password);
}, 60_000);
afterEach(async () => { await shop.close(); });

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function open(who = ADMIN, route = "#/promotions") {
  window.location.hash = route;
  render(<App />);
  type("Email", who.email);
  type("Password", who.password);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("navigation", { name: "Main" });
}
const get = async (path: string) => (await shop.call("GET", path, { token })).body;
const list = async () => (await get("/admin/promotions")).promotions as any[];
const post = (path: string, body?: unknown, key = `k-${Math.random()}`) => shop.call("POST", path, { token, body, key });
const toast = (text: string | RegExp) => screen.findByText(text);
// The row whose promotion is called exactly this (the header row says "Offer", which would match a name like "Off").
const row = (name: string) => screen.getAllByRole("row").find((r) => within(r).queryByText(name, { selector: "strong" })) as HTMLElement;
const FLASH = { name: "Flash 20%", code: "FLASH20", priority: 0, effect: { type: "percent", bps: 2000, target: { kind: "all" } } };

async function openForm() {
  fireEvent.click(await screen.findByRole("button", { name: /New promotion/ }));
  return screen.findByRole("dialog", { name: "New promotion" });
}
const field = (dialog: HTMLElement, label: string | RegExp, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
const submit = (dialog: HTMLElement, name = "Create promotion") => fireEvent.click(within(dialog).getByRole("button", { name }));

describe("the list", () => {
  it("shows every promotion with its offer, window, uses, orders and the discount it has given, as the server counts them", async () => {
    await open();
    await screen.findByText("Welcome 10%");
    const api = await list();
    expect(api.length).toBe(2);
    for (const p of api) {
      const r = row(p.name);
      expect(r).toHaveTextContent(p.code);
      expect(r).toHaveTextContent(formatMoney(p.discountGiven));
      expect(within(r).getAllByRole("cell")[4]).toHaveTextContent(String(p.orders));
    }
    expect(row("Welcome 10%")).toHaveTextContent("10% off everything");
    expect(row("Spring 5.00 off")).toHaveTextContent("$5.00 off everything");
    expect(row("Spring 5.00 off")).toHaveTextContent("from $50.00");
    expect(row("Welcome 10%")).toHaveTextContent("Always on");
    expect(within(row("Welcome 10%")).getByText("Live")).toBeInTheDocument();
  });

  it("staff can look but not change: no buttons, and it says why", async () => {
    await open(STAFF);
    await screen.findByText("Welcome 10%");
    expect(screen.getByText("Only administrators can change promotions.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New promotion/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Pause|Edit|Delete) / })).not.toBeInTheDocument();
  });

  it("shows paused, scheduled and ended promotions with the right status", async () => {
    const paused = (await post("/admin/promotions", { ...FLASH, code: "OFF", name: "Off", enabled: false })).body;
    await post("/admin/promotions", { ...FLASH, code: "SOON", name: "Soon", startsAt: "2030-01-01T00:00:00.000Z" });
    await post("/admin/promotions", { ...FLASH, code: "OLD", name: "Old", startsAt: "2020-01-01T00:00:00.000Z", endsAt: "2020-02-01T00:00:00.000Z" });
    await open();
    await screen.findByText("Soon", { selector: "strong" });
    expect(within(row("Off")).getByText("Paused")).toBeInTheDocument();
    expect(within(row("Soon")).getByText("Scheduled")).toBeInTheDocument();
    expect(within(row("Soon")).getByText("From 1 Jan 2030")).toBeInTheDocument();
    expect(within(row("Old")).getByText("Ended")).toBeInTheDocument();
    expect(paused.status).toBe("paused");
  });
});

describe("creating", () => {
  it("makes a percentage promotion, and everything arrives as typed", async () => {
    await open();
    const dialog = await openForm();
    field(dialog, "Name", "  Spring sale ");
    field(dialog, /Coupon code/, "spring10");
    field(dialog, "Percent off", "12.5");
    field(dialog, "Minimum spend", "30");
    field(dialog, "Total uses", "200");
    field(dialog, "Uses per customer", "1");
    field(dialog, "First day", "2030-03-01");
    field(dialog, /Last day/, "2030-03-31");
    submit(dialog);
    await toast("Added Spring sale");
    const made = (await list()).find((p) => p.name === "Spring sale");
    expect(made).toMatchObject({
      code: "spring10", priority: 0, enabled: true, status: "scheduled", minSubtotalMinor: 3000, maxUses: 200, maxUsesPerCustomer: 1,
      startsAt: "2030-03-01T00:00:00.000Z", endsAt: "2030-04-01T00:00:00.000Z", // the last day is included, so it ends as the next day begins
      effect: { type: "percent", bps: 1250, target: { kind: "all" } },
    });
    await waitFor(() => expect(row("Spring sale")).toHaveTextContent("1 Mar 2030 – 31 Mar 2030"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("makes an amount-off promotion limited to some items", async () => {
    await open();
    const dialog = await openForm();
    field(dialog, "Name", "Tee deal");
    field(dialog, "Type", "fixed");
    field(dialog, "Amount off", "2.50");
    field(dialog, "Applies to", "skus");
    field(dialog, /^SKUs/, "tee-red, TEE-RED mug-wht");
    submit(dialog);
    await toast("Added Tee deal");
    expect((await list()).find((p) => p.name === "Tee deal")?.effect).toEqual({ type: "fixed", amountMinor: 250, target: { kind: "skus", skus: ["TEE-RED", "MUG-WHT"] } });
    await screen.findByText("Tee deal", { selector: "strong" });
    expect(row("Tee deal")).toHaveTextContent("$2.50 off 2 items");
  });

  it("makes a buy-some-get-some promotion limited to chosen categories", async () => {
    await open();
    const dialog = await openForm();
    field(dialog, "Name", "Two for one");
    field(dialog, "Type", "bogo");
    field(dialog, "Customer buys", "2");
    field(dialog, "Then this many are discounted", "1");
    field(dialog, "Applies to", "categories");
    const first = await within(dialog).findByRole("checkbox", { name: "Apparel" });
    fireEvent.click(first);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Home" }));
    submit(dialog);
    await toast("Added Two for one");
    const cats = (await get("/categories")).categories;
    expect((await list()).find((p) => p.name === "Two for one")?.effect).toEqual({
      type: "bogo", buyQty: 2, getQty: 1, getBps: 10000,
      target: { kind: "categories", categories: [cats.find((c: any) => c.name === "Apparel").id, cats.find((c: any) => c.name === "Home").id] },
    });
    await screen.findByText("Two for one", { selector: "strong" });
    expect(row("Two for one")).toHaveTextContent("Buy 2, get 1 free on 2 categories");
  });

  it("explains every problem and sends nothing until the form is right", async () => {
    await open();
    const dialog = await openForm();
    const before = shop.requests.filter((r) => r.startsWith("POST /admin/promotions")).length;
    submit(dialog);
    const problems = await within(dialog).findByRole("alert");
    expect(problems).toHaveTextContent("Give the promotion a name.");
    expect(problems).toHaveTextContent("percentage above 0");
    field(dialog, "Name", "X");
    field(dialog, "Percent off", "150");
    field(dialog, "First day", "2030-05-10");
    field(dialog, /Last day/, "2030-05-01");
    submit(dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The last day cannot be before the first day.");
    expect(shop.requests.filter((r) => r.startsWith("POST /admin/promotions")).length).toBe(before);
  });

  it("shows the server's reason when a code is already taken, and creates nothing", async () => {
    await open();
    const dialog = await openForm();
    field(dialog, "Name", "Copycat");
    field(dialog, /Coupon code/, "welcome10"); // the existing code, in another case
    field(dialog, "Percent off", "5");
    submit(dialog);
    expect(await within(dialog).findByText(/duplicate code/i)).toBeInTheDocument();
    expect((await list()).some((p) => p.name === "Copycat")).toBe(false);
    expect(screen.getByRole("dialog", { name: "New promotion" })).toBeInTheDocument(); // still open, so nothing typed is lost
  });

  it("if the confirmation is lost on its way back, trying again creates it once", async () => {
    shop.loseReply((m, u) => m === "POST" && u === "/admin/promotions");
    await open();
    const dialog = await openForm();
    field(dialog, "Name", "Once only");
    field(dialog, /Coupon code/, "ONCE1");
    field(dialog, "Percent off", "5");
    submit(dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Cannot reach the server");
    expect((await list()).filter((p) => p.name === "Once only")).toHaveLength(1); // it did happen
    submit(dialog);
    await toast("Added Once only");
    expect((await list()).filter((p) => p.name === "Once only")).toHaveLength(1); // and still just one
  });
});

describe("changing", () => {
  it("edits a promotion in place, showing its current terms first", async () => {
    const made = (await post("/admin/promotions", { ...FLASH, minSubtotalMinor: 2500, startsAt: "2030-06-01T00:00:00.000Z", endsAt: "2030-07-01T00:00:00.000Z" })).body;
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Edit Flash 20%" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Flash 20%" });
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Flash 20%");
    expect(within(dialog).getByLabelText("Percent off")).toHaveValue("20");
    expect(within(dialog).getByLabelText("Minimum spend")).toHaveValue("25.00");
    expect(within(dialog).getByLabelText("First day")).toHaveValue("2030-06-01");
    expect(within(dialog).getByLabelText(/Last day/)).toHaveValue("2030-06-30"); // shown as the last day it is on
    field(dialog, "Name", "Flash 25%");
    field(dialog, "Percent off", "25");
    submit(dialog, "Save changes");
    await toast("Saved Flash 25%");
    const after = (await list()).find((p) => p.id === made.id);
    expect(after).toMatchObject({ name: "Flash 25%", code: "FLASH20", effect: { bps: 2500 }, minSubtotalMinor: 2500, endsAt: "2030-07-01T00:00:00.000Z" });
    expect((await list()).filter((p) => p.code === "FLASH20")).toHaveLength(1);
  });

  it("editing a paused promotion in the form leaves it paused", async () => {
    const made = (await post("/admin/promotions", FLASH)).body;
    await post(`/admin/promotions/${made.id}/pause`);
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Edit Flash 20%" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit Flash 20%" });
    field(dialog, "Name", "Flash, corrected");
    submit(dialog, "Save changes");
    await toast("Saved Flash, corrected");
    expect((await list()).find((p) => p.id === made.id)).toMatchObject({ name: "Flash, corrected", enabled: false, status: "paused" });
    await waitFor(() => expect(within(row("Flash, corrected")).getByText("Paused")).toBeInTheDocument());
  });

  it("pauses and resumes, and the server agrees each time", async () => {
    const made = (await post("/admin/promotions", FLASH)).body;
    await open();
    await screen.findByText("Flash 20%");
    fireEvent.click(screen.getByRole("button", { name: "Pause Flash 20%" }));
    await toast("Flash 20% is now paused");
    expect((await list()).find((p) => p.id === made.id)).toMatchObject({ enabled: false, status: "paused" });
    await waitFor(() => expect(within(row("Flash 20%")).getByText("Paused")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Resume Flash 20%" }));
    await toast("Flash 20% is now on");
    expect((await list()).find((p) => p.id === made.id)).toMatchObject({ enabled: true, status: "live" });
  });

  it("deletes one that was never used, after asking", async () => {
    const made = (await post("/admin/promotions", FLASH)).body;
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Delete Flash 20%" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Flash 20%?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect((await list()).some((p) => p.id === made.id)).toBe(true); // backing out changes nothing
    fireEvent.click(screen.getByRole("button", { name: "Delete Flash 20%" }));
    fireEvent.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Yes, delete it" }));
    await toast("Deleted Flash 20%");
    expect((await list()).some((p) => p.id === made.id)).toBe(false);
    await waitFor(() => expect(screen.queryByText("Flash 20%")).not.toBeInTheDocument());
  });

  it("will not offer to delete a promotion that orders have used, and the server would refuse it anyway", async () => {
    const used = (await list()).find((p) => p.orders > 0);
    expect(used, "the seeded shop should have a promotion that was used").toBeDefined();
    await open();
    await screen.findByText(used.name);
    const button = screen.getByRole("button", { name: `Delete ${used.name}` });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "Used by orders: pause it instead");
    expect((await shop.call("DELETE", `/admin/promotions/${used.id}`, { token })).status).toBe(409);
    expect((await list()).some((p) => p.id === used.id)).toBe(true);
  });

  it("a server refusal while deleting is shown, not swallowed", async () => {
    const made = (await post("/admin/promotions", FLASH)).body;
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "Delete Flash 20%" }));
    const dialog = await screen.findByRole("dialog");
    // another admin's customer uses it in the meantime
    const alice = await shop.call("POST", "/auth/login", { body: { email: "customer001@example.test", password: "demo-password-1234" } });
    const cart = (await shop.call("POST", "/orders", { token: alice.body.token, key: "cart-key-0001" })).body.id;
    await shop.call("POST", `/orders/${cart}/items`, { token: alice.body.token, key: "item-key-0001", body: { sku: "TEE-RED", qty: 1 } });
    const co = await shop.call("POST", `/orders/${cart}/checkout`, { token: alice.body.token, key: "checkout-key-0001", body: { region: "KE", shippingMethodId: "standard", couponCodes: ["FLASH20"] } });
    expect(co.status).toBe(200);
    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, delete it" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("pause it instead");
    expect((await list()).some((p) => p.id === made.id)).toBe(true);
  });
});
