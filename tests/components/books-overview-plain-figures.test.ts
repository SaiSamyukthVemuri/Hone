// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CHICAGO, HALIFAX, KIT_STUDIO, dayBefore, decemberWithRefunds, instant, kitDatabase, studioKit, type Region, type Rows, type StudioKit } from "../lib/finance/fixtures/studio-kit";

const h = vi.hoisted(() => ({ rows: {} as Rows, region: null as unknown as Region }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => kitDatabase(() => h.rows) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => kitDatabase(() => h.rows) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/record-keeping/queries", () => ({ getClientProcedureRecords: async () => [] }));
vi.mock("@/lib/dashboard/unpaid-gate", () => ({ dashboardUnpaidEnabled: () => true }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: h.region.country, currency: h.region.currency } }) }));

import type { PracticeFinanceApi } from "@/components/practice-finance/api";
import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import { localDateString } from "@/lib/booking/tz";
import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { loadPracticeMoneyFigures } from "@/lib/finance/practice-money";
import { loadStatementView } from "@/lib/finance/statement-read";
import { money } from "@/lib/practice-finance/format";
import { withOlder } from "@/lib/practice-finance/older-books";
import { loadOutstanding } from "@/lib/practice-finance/outstanding-read";
import { loadPracticeFinance } from "@/lib/practice-finance/repository";
import { overviewRange } from "@/lib/practice-finance/service-book";
import { loadServiceBook } from "@/lib/practice-finance/service-book-read";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; vi.useRealTimers(); });

const who = () => ({ practitioner: { id: "prac-a", role: "owner" }, studio: { id: KIT_STUDIO, name: "Synthetic", timezone: h.region.timezone } });

async function read(region: Region, k: StudioKit, local: string) {
  const now = instant(local, region.timezone);
  Object.assign(h, { region, rows: k.rows });
  vi.useFakeTimers({ now, toFake: ["Date"] });
  const today = localDateString(now, region.timezone);
  const [service, owed, books] = [await loadServiceBook(who(), region.currency, overviewRange(today), now), await loadOutstanding(who(), region.currency, now), await loadPracticeFinance(who(), { country: region.country, currency: region.currency } as never)];
  if (books.access !== "granted" || !books.ok) throw new Error("books not available");
  return { today, service, owed, data: withOlder(books.data, await books.data.older!) };
}
type Page = Awaited<ReturnType<typeof read>>;

async function show(p: Page, api: Partial<PracticeFinanceApi> = {}) {
  if (!root) { host = document.createElement("div"); document.body.append(host); root = createRoot(host); }
  await act(async () => { root!.render(createElement(PracticeFinanceApp, { data: p.data, api: api as PracticeFinanceApi, reads: { service: Promise.resolve(p.service), owed: Promise.resolve(p.owed) } })); });
  await act(async () => {});
}
async function open(region: Region, local: string, build: (k: StudioKit) => void) {
  const k = studioKit(region);
  build(k);
  const p = await read(region, k, local);
  await show(p);
  return p;
}

const text = (el: Element | null = host) => (el?.textContent ?? "").replace(/\s+/g, " ");
const panel = (label: string) => host.querySelector('section[aria-label="' + label + '"]')!;
const scope = (name: string) => text(host.querySelector('[data-scope="' + name + '"]'));
const button = (start: string, within: ParentNode = host) => [...within.querySelectorAll("button")].find((b) => text(b).trim().startsWith(start))!;
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
const choose = (value: string) => act(async () => {
  const el = host.querySelector("#pf-period") as HTMLSelectElement;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
const day = (n: number) => String(n).padStart(2, "0");

describe("balances from older visits", () => {
  it("700 finished visits, the five oldest still owe $65.00: all five are found", async () => {
    await open(CHICAGO, "2026-12-31 14:00", (k) => {
      for (let n = 0; n < 700; n += 1) { const id = "v" + n; k.visit(id, dayBefore("2026-12-30", Math.floor(n / 10)) + " " + day(8 + (n % 10)) + ":00", "s30"); k.settle(id, n >= 695 ? "still_owes" : "paid_cash", 6500); }
    });
    const p = text(panel("Outstanding payments"));
    expect(p).toContain("Total outstanding$325.00");
    expect(p).toContain("5 visits");
    expect(p).toContain("All dates");
    expect(p).not.toMatch(/At least|not checked/);
  }, 60_000);

  it("more finished visits than it checks, all the recent ones paid: no zero, no nothing found, no every date", async () => {
    const k = studioKit(CHICAGO);
    for (let n = 0; n < 6100; n += 1) { const id = "v" + n; k.visit(id, dayBefore("2026-12-30", Math.floor(n / 14)) + " " + day(7 + (n % 14)) + ":10", "s30"); k.settle(id, n >= 6060 ? "still_owes" : "paid_cash", 6500); }
    Object.assign(h, { region: CHICAGO, rows: k.rows });
    const now = instant("2026-12-31 14:00", CHICAGO.timezone);
    vi.useFakeTimers({ now, toFake: ["Date"] });
    const owed = await loadOutstanding(who(), "usd", now);
    expect(owed).toEqual({ status: "ok", visits: [], unchecked: 0, complete: false, limit: { checked: 6000, since: dayBefore("2026-12-30", 428) } });
    h.rows = studioKit(CHICAGO).rows;
    await show({ ...(await read(CHICAGO, studioKit(CHICAGO), "2026-12-31 14:00")), owed });
    const p = text(panel("Outstanding payments"));
    expect(p).toContain("Total outstandingNot known");
    expect(p).toContain("checks your 6,000 most recent finished visits, back to Oct 28, 2025");
    expect(p).toContain("Older visits are not checked");
    expect(p).not.toMatch(/\$0\.00|No unpaid|every date|All dates/);
  }, 60_000);
});

describe.each([["a Canadian studio", HALIFAX, "$1,726.25", "$1,875.50", "$149.25"], ["a US studio", CHICAGO, "$1,535.00", "$1,670.00", "$135.00"]] as const)("money collected beside Statements and Analytics: %s", (_name, region, net, theirs, apart) => {
  it("names their figure, the refunds they list separately, and the three add up", async () => {
    const p = await read(region, decemberWithRefunds(region), "2026-12-31 14:00");
    await show(p);
    const statement = await loadStatementView(who().practitioner as never, who().studio as never, "2026-12", region.currency, kitDatabase(() => h.rows) as never);
    if (statement.access !== "granted" || !statement.ok) throw new Error("statement not available");
    const analytics = await loadOverview(who().practitioner as never, who().studio as never, region.currency, { period: "custom", from: "2026-12-01", to: "2026-12-31" } as never, { strict: false, appointmentReads: "separate", clients: { sort: "spend", chip: "all", page: 1 } } as never, new Date(), kitDatabase(() => h.rows) as never);
    const shown = text(panel("Money collected"));
    expect(shown).toContain("Net collected" + net);
    expect(money(statement.statement.all.collectedCents, "CAD")).toBe(theirs);
    expect((analytics as { view: { collected: { value: { headlineCents: number } } } }).view.collected.value.headlineCents).toBe(statement.statement.all.collectedCents);
    expect(shown).toContain("Statements and Analytics show " + theirs + " collected for these dates. They list " + apart + " of refunds separately. Books takes those refunds off, which leaves " + net + ".");
    await click(button("Show the steps"));
    expect(text()).not.toMatch(/same way as Statements|same as Statements/);
  });
});

describe("a period that is still running", () => {
  const samePace = (k: StudioKit) => {
    for (const [month, days] of [["2026-11", 30], ["2026-12", 10]] as const) for (let d = 1; d <= days; d += 1) { const id = month + "-" + day(d); k.visit(id, id + " 10:00"); k.settle(id, "paid_cash", 12000); }
    k.expense("2026-11-01", "rent", 90000);
    k.expense("2026-12-01", "rent", 90000);
  };

  it("ten days at the same pace as last month are no change, and the dates compared are named", async () => {
    await open(CHICAGO, "2026-12-10 18:00", samePace);
    expect(text(button("Money in"))).toBe("Money in$1,200.00No change");
    expect(text(button("Spending"))).toBe("Spending$900.00No change");
    expect(text()).toContain("Cash surplus$300.00No change");
    expect(text()).toContain("Changes compare Dec 1 to 10 with Nov 1 to 10.");
  });

  it("a finished month is compared with the whole month before it, as before", async () => {
    await open(CHICAGO, "2026-12-10 18:00", (k) => { samePace(k); k.visit("oct", "2026-10-31 10:00"); k.settle("oct", "paid_cash", 12000); });
    await choose("last-month");
    expect(text(button("Money in"))).toBe("Money in$3,600.00▲Up 2900.0%");
    expect(text()).toContain("Changes compare Nov 1 to 30 with Oct 1 to 31.");
  });
});

it("1,200 completed visits at $65.00 in a month are all in the Financials figure", async () => {
  const k = studioKit(CHICAGO);
  for (let n = 0; n < 1200; n += 1) { const id = "v" + n; k.visit(id, "2026-12-" + day(1 + (n % 30)) + " " + day(8 + (Math.floor(n / 30) % 12)) + ":" + day(Math.floor(n / 360) * 5), "s30"); }
  Object.assign(h, { region: CHICAGO, rows: k.rows });
  vi.useFakeTimers({ now: instant("2026-12-31 14:00", CHICAGO.timezone), toFake: ["Date"] });
  const f = await loadPracticeMoneyFigures(KIT_STUDIO, CHICAGO.timezone, "month", { viewerIsOwner: true });
  expect([f.bookedValueCents, f.completedValueCents]).toEqual([7_800_000, 7_800_000]);
});

describe("labels say what is counted", () => {
  it("one visit paid and one waived are two paid or waived visits", async () => {
    await open(CHICAGO, "2026-12-15 14:00", (k) => { k.visit("a", "2026-12-14 10:00"); k.settle("a", "paid_cash", 12000); k.visit("w", "2026-12-13 10:00"); k.settle("w", "waived", 12000); });
    const p = text(panel("Studio activity"));
    expect(p).toContain("Paid or waived visits2");
    expect(p).toContain("Average per paid or waived visit$60.00");
    expect(p).not.toMatch(/Paid visits|Average visit/);
  });

  it("two paid hours and eight unpaid: the hourly figure says whose hours it uses", async () => {
    await open(CHICAGO, "2026-12-15 14:00", (k) => {
      for (let i = 0; i < 2; i += 1) { k.visit("a" + i, "2026-12-14 1" + i + ":00"); k.settle("a" + i, "paid_cash", 12000); }
      for (let i = 0; i < 8; i += 1) { k.visit("u" + i, "2026-12-0" + (i + 1) + " 10:00"); k.settle("u" + i, "still_owes", 12000); }
    });
    expect(text()).toContain("Revenue per treatment hour, paid or waived visits only$120.00");
    expect(text()).toContain("Completed visits with no payment yet are left out of these figures.");
    await click(button("Profitability"));
    expect(text()).toContain("Revenue per treatment hour, paid or waived visits only");
  });

  it("a visit charged $100.00 whose list price later went to $120.00 is not blamed for a price change", async () => {
    await open(CHICAGO, "2026-12-15 14:00", (k) => { k.visit("a", "2026-12-02 10:00"); k.settle("a", "paid_cash", 10000); });
    await click(button("Show the steps"));
    const step = host.querySelector('[data-step="price_changed"]')!;
    expect(text(step)).toContain("Different from today's list price-$20.00");
    expect(text(step)).toContain("the list price may have changed since");
    expect(text()).not.toContain("Price changed at the visit");
    await click(step.querySelector("button")!);
    expect(text(host.querySelector('[role="dialog"]'))).toContain("today's list $120.00, recorded $100.00");
  });

  it("says that a part refund made in Stripe itself can be missing", async () => {
    await open(CHICAGO, "2026-12-15 14:00", (k) => { k.visit("a", "2026-12-14 10:00"); k.card("a", 12000); });
    expect(text(panel("Money collected"))).toContain("A part refund made in Stripe instead of Hone can be missing here.");
  });

  it("a balance left after one card payment is not in the list, and the list says where it is", async () => {
    await open(CHICAGO, "2026-12-15 14:00", (k) => { k.visit("a", "2026-12-14 10:00"); k.settle("a", "still_owes", 12000); k.card("a", 5000); });
    expect(text(panel("Outstanding payments"))).toContain("A visit paid by card without a bill is treated as paid here, even when the payment was less than the price.");
    await click(button("Show the steps"));
    expect(text(host.querySelector('[data-step="not_collected"]'))).toContain("Not collected yet-$70.00");
  });
});

describe("a visit in progress", () => {
  const visit = (k: StudioKit) => k.visit("a", "2026-12-15 13:30", "s60", "confirmed");

  it("is still to happen at 14:00 when it runs from 13:30 to 14:30", async () => {
    await open(CHICAGO, "2026-12-15 14:00", visit);
    expect(scope("today")).toContain("Still to happen1$120.00");
    expect(scope("today")).toContain("Past, still confirmed0$0.00");
    expect(text(panel("Looking ahead"))).toContain("$120.00");
    await click(button("Still to happen", host.querySelector('[data-scope="today"]')!));
    expect(text(host.querySelector('[role="dialog"]'))).toContain("not over yet");
  });

  it("is past from the minute it ends", async () => {
    await open(CHICAGO, "2026-12-15 14:30", visit);
    expect(scope("today")).toContain("Past, still confirmed1$120.00");
  });
});

it("new figures from the server replace every figure on an open Overview", async () => {
  const k = studioKit(CHICAGO);
  k.visit("a", "2026-12-14 10:00"); k.settle("a", "still_owes", 12000);
  await show(await read(CHICAGO, k, "2026-12-15 14:00"));
  expect(text(panel("Outstanding payments"))).toContain("Total outstanding$120.00");
  vi.useRealTimers();
  k.rows.appointment_settlements!.length = 0;
  k.settle("a", "paid_cash", 12000); k.visit("b", "2026-12-15 09:00"); k.settle("b", "paid_cash", 12000);
  await show(await read(CHICAGO, k, "2026-12-15 14:00"));
  expect(scope("month")).toContain("Booked service value$240.00");
  expect(text(panel("Money collected"))).toContain("Net collected$240.00");
  expect(text(panel("Outstanding payments"))).toContain("No unpaid visits");
  expect(text(panel("How the numbers fit together"))).toContain("Booked service value$240.00");
});

describe("small points", () => {
  it("a visit from 23:30 to 00:30 has the same date in every list", async () => {
    const p = await open(CHICAGO, "2026-12-15 14:00", (k) => { k.visit("a", "2026-12-13 23:30"); k.settle("a", "paid_cash", 5000, { quoted_amount_cents: 12000 }); });
    if (p.owed.status !== "ok" || !p.service.ok) throw new Error("not available");
    expect([p.owed.visits[0]!.date, p.service.book.visits[0]!.date]).toEqual(["2026-12-13", "2026-12-13"]);
  });

  it("US cash in a Canadian studio is not called no payments", async () => {
    await open(HALIFAX, "2026-12-15 14:00", (k) => { k.visit("a", "2026-12-14 10:00", "ex"); k.settle("a", "paid_cash", 8000, { currency: "usd" }); });
    const p = text(panel("Money collected"));
    expect(p).toContain("1 visit has a payment in another currency, which is not counted here.");
    expect(p).not.toMatch(/No (confirmed )?payments in these dates/);
  });

  it("a card payment with a refund that is still settling is not called no payments", async () => {
    await open(CHICAGO, "2026-12-15 14:00", (k) => { k.visit("a", "2026-12-14 10:00"); k.card("a", 12000, { refund_status: "pending_stripe", refund_amount_cents: 12000 }); });
    const p = text(panel("Money collected"));
    expect(p).toContain("1 payment is still settling, so it is not counted yet.");
    expect(p).not.toMatch(/No (confirmed )?payments in these dates/);
  });

  it("a card payment still going through is called not confirmed, not no payment", async () => {
    await open(CHICAGO, "2026-12-15 14:00", (k) => { k.visit("a", "2026-12-14 10:00"); k.card("a", 12000, { status: "pending_stripe", charged_at: null }); });
    expect(text(panel("Money collected"))).toContain("No confirmed payments in these dates");
  });

  it("a range that is too long says so", async () => {
    const k = studioKit(CHICAGO);
    k.visit("a", "2026-12-14 10:00"); k.settle("a", "paid_cash", 12000);
    await show(await read(CHICAGO, k, "2026-12-15 14:00"), { loadServiceBook: async () => ({ ok: false, reason: "too_long" }) });
    await choose("last-month");
    await click(button("Show the steps"));
    const p = text(panel("How the numbers fit together"));
    expect(p).toContain("These dates are too long to add up here");
    expect(p).not.toContain("too many visits");
  });
});
