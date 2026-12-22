// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OverviewReads, PracticeFinanceApi } from "@/components/practice-finance/api";
import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import { money } from "@/lib/practice-finance/format";
import { owedTotal, type OutstandingRead } from "@/lib/practice-finance/outstanding";
import { revenueForPeriod } from "@/lib/practice-finance/revenue";
import { aheadPeriod, overviewRange, scopePeriod, serviceTotals, sumOf, visitsIn, type ServiceBook, type ServiceBookRead } from "@/lib/practice-finance/service-book";
import { memoryApi } from "@/preview/financials/memory-api";
import { emptyStudio, syntheticStudio } from "@/preview/financials/synthetic";
import { syntheticReads, type ReadMode } from "@/preview/financials/synthetic-overview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;

async function mount(over: { mode?: ReadMode; studio?: ReturnType<typeof syntheticStudio>; reads?: Partial<OverviewReads>; api?: Partial<PracticeFinanceApi> } = {}) {
  const { data, visits } = over.studio ?? syntheticStudio({ multi: true, taxKnown: true });
  const overview = syntheticReads(data, visits, true, over.mode ?? "Working");
  const api = { ...memoryApi(data, visits, { expenses: () => data.expenses, categories: () => data.categories, income: () => data.income }, () => {}, overview), ...over.api };
  const reads = { ...overview.reads, ...over.reads };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(PracticeFinanceApp, { data, api, reads })); });
  const read = over.mode === "Loading" ? null : await reads.service;
  return { data, api, book: read?.ok ? read.book : (null as unknown as ServiceBook) };
}
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; });

const text = (el: Element = host) => (el.textContent ?? "").replace(/\s+/g, " ");
const panel = (label: string) => host.querySelector(`section[aria-label="${label}"]`)!;
const service = () => host.querySelector("#service-value")!;
const button = (start: string, scope: ParentNode = host) => [...scope.querySelectorAll("button")].find((b) => text(b).trim().startsWith(start) || b.getAttribute("aria-label")?.startsWith(start))!;
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
const dialog = () => host.querySelector('[role="dialog"]')!;
const close = () => click(button("Close", dialog()));
const choose = (value: string) => act(async () => {
  const el = host.querySelector("#pf-period") as HTMLSelectElement;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("change", { bubbles: true }));
});

describe("Books Overview: service value", () => {
  it("shows booked, completed, still to happen and past for today, this week and this month, with cancelled and no-show outside", async () => {
    const { book } = await mount();
    for (const scope of ["today", "week", "month"] as const) {
      const card = text(service().querySelector(`[data-scope="${scope}"]`)!);
      const t = serviceTotals(visitsIn(book, scopePeriod(book.today, scope))!);
      expect(card).toContain(`Booked service value${money(t.booked.cents, "CAD")}`);
      expect(card).toMatch(new RegExp(`Completed service value\\s?${t.completed.visits}\\${money(t.completed.cents, "CAD")}`));
      expect(card.indexOf("Not in booked")).toBeLessThan(card.indexOf("Cancelled"));
      expect(card.indexOf("Past, still confirmed")).toBeLessThan(card.indexOf("Not in booked"));
    }
  });

  it("every figure opens the visits behind it, and they add up to it", async () => {
    const { book } = await mount();
    const month = service().querySelector('[data-scope="month"]')!;
    const t = serviceTotals(visitsIn(book, scopePeriod(book.today, "month"))!);
    for (const [label, group] of [["Completed service value", "completed"], ["Still to happen", "upcoming"], ["Past, still confirmed", "past_open"], ["Cancelled", "cancelled"], ["No-show", "no_show"]] as const) {
      await click(button(label, month));
      expect(text(dialog())).toContain(`${t[group].visits} visit${t[group].visits === 1 ? "" : "s"} adding up to ${money(t[group].cents, "CAD")}.`);
      expect(dialog().querySelector("a[href^='/calendar/']")).not.toBeNull();
      await close();
    }
  });

  it("a visit without a price is counted and named, never a silent zero", async () => {
    const { book } = await mount();
    const t = serviceTotals(visitsIn(book, scopePeriod(book.today, "month"))!);
    expect(t.upcoming.unpriced).toBeGreaterThan(0);
    const month = service().querySelector('[data-scope="month"]')!;
    expect(text(month)).toContain(`${t.booked.unpriced} without a price`);
    await click(button("Still to happen", month));
    expect(text(dialog())).toContain("no price and count as $0.00");
    expect(text(dialog())).toContain("No price");
  });

  it("uses the same names as the Financials page, and each links to the other", async () => {
    await mount();
    const landing = readFileSync("app/(app)/financials/practice-figures.tsx", "utf8");
    for (const name of ["Booked service value", "Completed service value", "Outstanding payments"]) {
      expect(landing).toContain(name);
      expect(text()).toContain(name);
    }
    expect(landing).toContain('href="/financials/books#service-value"');
    expect(service().querySelector('a[href^="/financials?"]')).not.toBeNull();
  });
});

describe("Books Overview: money collected", () => {
  it("payments taken less refunds is net collected, and the note ends on Money in", async () => {
    const { data } = await mount();
    const r = revenueForPeriod(data.revenue, scopePeriod(data.todayLocal, "month"));
    if (!r.ok) throw new Error("not available");
    const shown = text(panel("Money collected"));
    expect(shown).toContain(`Net collected${money(r.totals.netCollectedCents, "CAD")}`);
    expect(shown).toContain(`Payments taken${money(r.totals.grossCollectedCents, "CAD")}`);
    expect(shown).toContain(`Refunds${money(-r.totals.refundsCents, "CAD")}`);
    const moneyIn = /is the Money in of (\$[\d,.]+\d) under Performance/.exec(shown)![1]!;
    expect(text(button("Money in"))).toContain(moneyIn);
  });

  it("each method opens payments that add up to it", async () => {
    const { data } = await mount();
    const r = revenueForPeriod(data.revenue, scopePeriod(data.todayLocal, "month"));
    if (!r.ok) throw new Error("not available");
    for (const [label, key] of [["Card", "card"], ["Cash", "cash"], ["E-transfer", "e_transfer"]] as const) {
      await click(button(label, panel("Money collected")));
      expect(text(dialog())).toContain(`adding up to ${money(r.totals.grossByMethod![key]!, "CAD")}.`);
      await close();
    }
  });

  it("offers only the units that fit, and changes with the period", async () => {
    await mount();
    await choose("this-year");
    const p = panel("Money collected");
    expect([button("Day", p).disabled, button("Week", p).disabled, button("Month", p).getAttribute("aria-pressed")]).toEqual([true, true, "true"]);
    await choose("last-month");
    expect(button("Day", p).disabled).toBe(false);
    await click(button("Day", p));
    expect(p.querySelectorAll("[data-bar]")).toHaveLength(30);
  });
});

describe("Books Overview: outstanding payments", () => {
  const owed = (over: object = {}): Promise<OutstandingRead> => Promise.resolve({ status: "ok", complete: true, unchecked: 0, visits: [
    { appointmentId: "v1", clientId: "c1", client: "Client One", date: "2026-12-02", owedCents: 5000, paidCents: 2500 },
    { appointmentId: "v2", clientId: "c1", client: "Client One", date: "2026-12-09", owedCents: 3000, paidCents: 0 },
    { appointmentId: "v3", clientId: "c2", client: "Client Two", date: "2024-02-09", owedCents: 1000, paidCents: null },
  ], ...over });

  it("totals the balances, and each client opens to visits that link to the calendar", async () => {
    await mount({ reads: { owed: owed() } });
    const p = panel("Outstanding payments");
    expect(text(p)).toContain("Total outstanding$90.00");
    expect(text(p)).not.toContain("At least");
    expect(text(p)).toContain("3 visits: 1 unpaid, 1 part paid, 1 where the paid amount isn't loaded");
    expect(p.querySelector("a[href='/calendar/v1']")).toBeNull();
    const row = button("Client One", p);
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(text(p.querySelector("a[href='/calendar/v1']")!)).toContain("$25.00 paid so farPart paid$50.00");
    expect(text(p.querySelector("a[href='/calendar/v2']")!)).toContain("Unpaid$30.00");
  });

  it("the clients add up to the total", async () => {
    const { data } = await mount();
    const read = await syntheticReads(data, syntheticStudio({ multi: true, taxKnown: true }).visits, true).loadOutstanding();
    if (read.status !== "ok") throw new Error("not available");
    const p = panel("Outstanding payments");
    expect(text(p)).toContain(`Total outstanding${money(owedTotal(read.visits), "CAD")}`);
    await click(button("Show all", p));
    const shown = [...p.querySelectorAll("button[aria-expanded] > b")].map((b) => Number(text(b).replace(/[$,.]/g, "")));
    expect(shown.reduce((a, b) => a + b, 0)).toBe(owedTotal(read.visits));
  });

  it("says at least when the list is capped, and names what could not be checked", async () => {
    await mount({ reads: { owed: owed({ complete: false, unchecked: 2 }) } });
    const p = text(panel("Outstanding payments"));
    expect(p).toContain("At least $90.00");
    expect(p).toContain("more may be owed");
    expect(p).toContain("The balance of 2 visits could not be worked out");
  });

  it("switched off is said plainly, with no figure and no link to a list that is not there", async () => {
    await mount({ reads: { owed: Promise.resolve({ status: "off" }) } });
    const p = panel("Outstanding payments");
    expect(text(p)).toContain("not turned on for your studio yet");
    expect(text(p)).not.toContain("$");
    expect(p.querySelector("a")).toBeNull();
  });
});

describe("Books Overview: looking ahead", () => {
  it.each([[7, 7], [30, 5], [60, 9], [90, 13]] as const)("the next %i days are scheduled, drawn apart from money received, and open to their visits", async (days, bars) => {
    const { book } = await mount();
    const p = panel("Looking ahead");
    await click(button(`${days} days`, p));
    const total = sumOf(visitsIn(book, aheadPeriod(book.today, days))!, "upcoming");
    expect(text(p)).toContain(`Scheduled service value, next ${days} days${money(total.cents, "CAD")}`);
    expect(text(p)).toContain("Scheduled, not received");
    expect(p.querySelectorAll("[data-bar]")).toHaveLength(bars);
    expect(p.querySelectorAll("[data-bar][data-scheduled]")).toHaveLength(bars);
    expect(panel("Money collected").querySelectorAll("[data-scheduled]")).toHaveLength(0);
    await click(button("Scheduled service value", p));
    expect(text(dialog())).toContain(`${total.visits} visits adding up to ${money(total.cents, "CAD")}.`);
    expect(text(dialog())).toContain("None of this is money received.");
  });
});

describe("Books Overview: how the numbers fit together", () => {
  const cents = (s: string) => Number(s.replace(/[$,.+]/g, ""));
  const fit = () => panel("How the numbers fit together");
  const stepRows = () => [...fit().querySelectorAll("ol > li")].map((li) => ({ key: li.getAttribute("data-step")!, el: li, cents: cents(text(li.querySelector("span > span:nth-child(2)")!)) }));

  it("shows the three figures and one sentence first, and the steps after a tap", async () => {
    const { data, book } = await mount();
    const t = serviceTotals(visitsIn(book, scopePeriod(book.today, "month"))!);
    const r = revenueForPeriod(data.revenue, scopePeriod(data.todayLocal, "month"));
    if (!r.ok) throw new Error("not available");
    expect(text(fit().querySelector("dl")!)).toBe(`Booked service value${money(t.booked.cents, "CAD")}Completed service value${money(t.completed.cents, "CAD")}Net collected${money(r.totals.netCollectedCents, "CAD")}`);
    expect(text(fit())).toContain(`${money(t.booked.cents - t.completed.cents, "CAD")} of what is booked is not completed.`);
    expect(fit().querySelector("ol")).toBeNull();
    expect(button("Show the steps", fit()).getAttribute("aria-expanded")).toBe("false");
    await click(button("Show the steps", fit()));
    expect(button("Hide the steps", fit()).getAttribute("aria-expanded")).toBe("true");
  });

  it("the steps on screen add up, and each opens visits that add up to it", async () => {
    await mount();
    await click(button("Show the steps", fit()));
    const rows = stepRows();
    const at = (key: string) => rows.find((r) => r.key === key)!.cents;
    const between = (from: string, to: string) => rows.slice(rows.findIndex((r) => r.key === from) + 1, rows.findIndex((r) => r.key === to)).reduce((n, r) => n + r.cents, 0);
    expect(at("booked") + between("booked", "completed")).toBe(at("completed"));
    expect(at("completed") + between("completed", "collected")).toBe(at("collected"));
    expect(rows.length).toBeGreaterThan(6);
    for (const r of rows) {
      await click(r.el.querySelector("button")!);
      expect(text(dialog())).toContain(`adding up to ${money(r.cents, "CAD")}.`);
      if (r.key === "price_changed") expect(text(dialog())).toMatch(/list \$[\d.]+, recorded \$/);
      if (r.key === "not_collected") expect(text(dialog())).toMatch(/due \$[\d.]+, paid \$/);
      await close();
    }
  });

  it("reads other dates only when asked, once, and keeps the keyboard on the button", async () => {
    const { data, visits } = syntheticStudio({ multi: true, taxKnown: true });
    const load = vi.fn(syntheticReads(data, visits, true).loadServiceBook);
    await mount({ api: { loadServiceBook: load } });
    await choose("last-month");
    expect(load).not.toHaveBeenCalled();
    expect(text(fit())).not.toContain("$");
    await click(button("Show the steps", fit()));
    expect(load.mock.calls).toEqual([["2026-11-01", "2026-11-30"]]);
    expect(stepRows().length).toBeGreaterThan(3);
    expect(document.activeElement).toBe(button("Hide the steps", fit()));
    await choose("this-month");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("a failed read of other dates says so and tries those dates again", async () => {
    const load = vi.fn().mockResolvedValueOnce({ ok: false, reason: "read_failed" }).mockImplementation(syntheticReads(...((s) => [s.data, s.visits, true] as const)(syntheticStudio({ multi: true, taxKnown: true }))).loadServiceBook);
    await mount({ api: { loadServiceBook: load } });
    await choose("last-month");
    await click(button("Show the steps", fit()));
    expect(text(fit())).toContain("The steps couldn't be read");
    expect(text(fit())).not.toContain("$");
    await click(button("Try again", fit()));
    expect(load.mock.calls).toEqual([["2026-11-01", "2026-11-30"], ["2026-11-01", "2026-11-30"]]);
    expect(stepRows().length).toBeGreaterThan(3);
  });

  it("payments known only as a monthly total are not matched to visits", async () => {
    const studio = syntheticStudio({ multi: true, taxKnown: true });
    const month = studio.data.todayLocal.slice(0, 7);
    const revenue = { entries: studio.data.revenue.entries.filter((e) => !e.date.startsWith(month)), months: studio.data.revenue.months.map((m) => (m.month === month ? { ...m, status: "month_only" as const } : m)) };
    await mount({ studio: { ...studio, data: { ...studio.data, revenue } } });
    expect(text(fit())).toContain("only known as a monthly total");
    expect(text(fit())).not.toContain("$");
  });
});

describe("Books Overview: loading, failed and empty", () => {
  it("what Books already had shows while the new sections load", async () => {
    await mount({ mode: "Loading" });
    expect(host.querySelectorAll('[role="status"][aria-label^="Loading"]')).toHaveLength(4);
    for (const t of ["Net collected", "Money in", "Last 12 months"]) expect(text()).toContain(t);
    expect(text(service())).not.toContain("$");
  });

  it("a failed read shows no figure, and Try again reads the same dates once more", async () => {
    const good = syntheticReads(...((s) => [s.data, s.visits, true] as const)(syntheticStudio({ multi: true, taxKnown: true })));
    const load = vi.fn(good.loadServiceBook);
    const { data } = await mount({ mode: "Failed", api: { loadServiceBook: load, loadOutstanding: good.loadOutstanding } });
    for (const el of [service(), panel("Outstanding payments"), panel("Looking ahead")]) {
      expect(el.querySelector('[role="alert"]')).not.toBeNull();
      expect(text(el)).not.toContain("$");
    }
    await click(button("Try again", service()));
    const range = overviewRange(data.todayLocal);
    expect(load.mock.calls).toEqual([[range.start, range.end]]);
    expect(text(service())).toContain("Booked service value$");
    expect(text(panel("Looking ahead"))).toContain("Scheduled service value");
    await click(button("Try again", panel("Outstanding payments")));
    expect(text(panel("Outstanding payments"))).toContain("Total outstanding$");
  });

  it("a request that is cut off is a failed read, not a broken page", async () => {
    await mount({ mode: "Failed", api: { loadServiceBook: () => Promise.reject(new Error("offline")) as Promise<ServiceBookRead> } });
    await click(button("Try again", service()));
    expect(text(service())).toContain("Service value couldn't be read");
  });

  it("a new studio is told what will show here", async () => {
    await mount({ studio: emptyStudio() });
    expect(text(service())).toContain("No visits on the calendar yet");
    expect(text(panel("Money collected"))).toContain("No confirmed payments in these dates");
    expect(text(panel("Outstanding payments"))).toContain("No unpaid visits");
    expect(text(panel("Looking ahead"))).toContain("No visits booked");
  });
});
