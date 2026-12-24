// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import type { StripeFeeBook } from "@/lib/practice-finance/stripe-fees";
import { memoryApi } from "@/preview/financials/memory-api";
import { syntheticStudio, TODAY } from "@/preview/financials/synthetic";
import { syntheticFees } from "@/preview/financials/synthetic-fees";
import { syntheticReads } from "@/preview/financials/synthetic-overview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
type Fees = "off" | "not started" | "on" | "with Hone fee";
function mount(fees: Fees, over: Partial<StripeFeeBook> = {}) {
  const made = syntheticStudio({ multi: false, taxKnown: true });
  const activity = made.data.activity.status === "available" ? made.data.activity.appointments : [];
  const data = { ...made.data, ...(fees === "off" ? {} : { stripeFees: syntheticFees(made.visits, activity, fees === "not started" ? null : "2026-11-01", fees === "with Hone fee") }) };
  if ("stripeFees" in data && data.stripeFees) data.stripeFees = { ...data.stripeFees, ...over };
  if (fees === "with Hone fee") data.expenses = [...data.expenses, { ...data.expenses[0]!, id: "00000000-0000-4000-8000-0000000000f1", vendor: "Hone", categoryKey: "platform_fees", lines: null, incurredOn: "2026-11-12", totalCents: 900, taxCents: 0, taxRecoverable: false, receiptId: null, recurringTemplateId: null, stripeFeeOverlap: null }];
  const expenses: { current: readonly PracticeExpense[] } = { current: data.expenses };
  const api = memoryApi(data, made.visits, { expenses: () => expenses.current, categories: () => data.categories, income: () => data.income }, () => {});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(PracticeFinanceApp, { data, api, reads: syntheticReads(data, made.visits, false).reads })));
}
const text = () => host!.textContent ?? "";
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); }); };
const button = (label: string | RegExp) => [...host!.querySelectorAll("button")].find((b) => (typeof label === "string" ? b.textContent?.trim() === label : label.test(b.getAttribute("aria-label") ?? "")))!;
const tab = (label: string) => click([...host!.querySelectorAll('nav[aria-label="Books sections"] button')].find((b) => b.textContent?.startsWith(label))!);
const lines = () => [...host!.querySelectorAll("tbody tr")].map((tr) => [tr.querySelector("th")!.textContent!, tr.querySelector("td")!.textContent!] as const);
const line = (label: string) => lines().find(([l]) => l === label)?.[1];
const cents = (s: string) => Math.round(Number(s.replace(/\(.*\)/, "").replace(/[$,]/g, "")) * 100);
const period = (value: string) => act(() => {
  const el = host!.querySelector("#pf-period") as HTMLSelectElement;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
const dialog = () => host!.querySelector('[role="dialog"]') as HTMLElement;

afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

describe("Stripe's fees on the Books screens", () => {
  it("shows no trace of them while the switch is off", async () => {
    mount("off");
    expect(text()).not.toMatch(/Stripe processing fees|Net after payment fees|Use the fees Stripe recorded/);
    await tab("Profit and loss");
    expect(lines().map(([l]) => l)).toContain("Payment processing fees");
    expect(text()).not.toMatch(/Stripe processing fees|Net after payment fees|Use the fees Stripe recorded/);
  });

  it("says on the test site that test payments are not counted, before and after the start, and never on the live site", async () => {
    for (const [fees, testMode, said] of [["not started", true, true], ["on", true, true], ["not started", false, false], ["on", false, false]] as const) {
      mount(fees, { testMode });
      await tab("Profit and loss");
      expect(text().includes("Test payments are not counted.")).toBe(said);
      expect(text()).toContain("If a client paid before the first month for a visit in or after it, that fee counts too.");
      act(() => root!.unmount()); host!.remove();
    }
    mount("on");
  });

  it("says when Hone has not checked its own fee yet, and does not show it as final", async () => {
    mount("with Hone fee", { unchecked: ["2026-11-20"] });
    await tab("Profit and loss");
    period("last-month");
    expect(line("Hone transaction fee")).toMatch(/\(1 to check\)$/);
    const note = "Hone hasn't checked its transaction fee with Stripe for 1 card payment yet. The fee is in the totals and may still change.";
    expect(text()).toContain(`${note} Press Check Stripe now, or wait for the daily check.`);
    await tab("Overview");
    period("last-month");
    expect(text()).toContain(note);
    expect(text()).not.toContain("aren't in the totals");
  });

  it("offers whole months only, up to this one", async () => {
    mount("not started");
    await tab("Profit and loss");
    const months = [...[...host!.querySelectorAll("label")].find((l) => l.textContent!.startsWith("First month"))!.querySelectorAll("option")];
    expect(months).toHaveLength(36);
    expect(months.every((o) => o.value.endsWith("-01"))).toBe(true);
    expect(months[0]!.value).toBe(`${TODAY.slice(0, 7)}-01`);
  });

  it("changes no figure before the owner starts, then puts the lines in the asked order", async () => {
    mount("off");
    await tab("Profit and loss");
    period("last-month");
    const before = lines();
    act(() => root!.unmount()); host!.remove();
    mount("not started");
    await tab("Profit and loss");
    period("last-month");
    expect(lines()).toEqual(before);
    period("this-month");
    await click(button("Use Stripe's fees"));
    const labels = lines().map(([l]) => l);
    const at = (l: string) => labels.indexOf(l);
    expect(at("Net revenue")).toBeLessThan(at("Stripe processing fees"));
    expect(at("Net after payment fees")).toBeGreaterThan(at("Stripe processing fees"));
    expect(at("Operating expenses")).toBeGreaterThan(at("Net after payment fees"));
    expect(labels).not.toContain("Payment processing fees");
    expect(cents(line("Net after payment fees")!)).toBe(cents(line("Net revenue")!) + cents(line("Stripe processing fees")!));
    period("last-month");
    expect(lines()).toEqual(before);
  });

  it("shows costs recorded by hand last year on their own line, so every column adds up", async () => {
    mount("on");
    await tab("Profit and loss");
    period("last-month");
    const lastYear = (label: string) => [...host!.querySelectorAll("tbody tr")].find((tr) => tr.querySelector("th")!.textContent === label)?.querySelector("td:last-child")?.textContent ?? "";
    expect(lastYear("Stripe processing fees")).toBe("Not used");
    expect(cents(lastYear("Processing fees you recorded"))).toBeLessThan(0);
    expect(cents(lastYear("Net after payment fees"))).toBe(cents(lastYear("Net revenue")) + cents(lastYear("Processing fees you recorded")));
  });

  it("opens the fee line into Stripe's records that add up to it", async () => {
    mount("on");
    await tab("Profit and loss");
    period("last-month");
    const shown = line("Stripe processing fees")!;
    await click(button(/^Stripe processing fees, Total/));
    expect(dialog().textContent).toContain(`adding up to ${shown.replace("-", "")}.`);
    expect(dialog().textContent).toContain("from Stripe's records");
  });

  it("asks about a cost recorded by hand, and adds it only as a different cost", async () => {
    mount("on");
    await tab("Profit and loss");
    period("last-month");
    const net = cents(line("Net after payment fees")!);
    expect(text()).toContain("2 costs to answer");
    const row = [...host!.querySelectorAll('[role="group"]')].find((g) => g.getAttribute("aria-label") === "Stripe, Nov 28, 2026")!;
    await click(row.querySelectorAll("button")[1]!);
    expect(text()).toContain("1 cost to answer");
    const recorded = cents(line("Processing fees you recorded")!);
    expect(recorded).toBeLessThan(0);
    expect(cents(line("Net after payment fees")!)).toBe(net + recorded);
    const again = [...host!.querySelectorAll('[role="group"]')].find((g) => g.getAttribute("aria-label") === "Stripe, Nov 28, 2026")!;
    await click(again.querySelectorAll("button")[0]!);
    expect(cents(line("Processing fees you recorded")!)).toBe(0);
    expect(cents(line("Net after payment fees")!)).toBe(net);
  });

  it("adds Hone's own line under Stripe's, only for a studio that pays it", async () => {
    mount("on");
    await tab("Profit and loss");
    expect(text()).not.toContain("Hone transaction fee");
    act(() => root!.unmount()); host!.remove();
    mount("with Hone fee");
    expect(text()).toContain("Hone transaction fee");
    await tab("Profit and loss");
    period("last-month");
    const labels = lines().map(([l]) => l);
    expect(labels.indexOf("Hone transaction fee")).toBe(labels.indexOf("Stripe processing fees") + 1);
    const sum = ["Net revenue", "Stripe processing fees", "Hone transaction fee"].reduce((n, l) => n + cents(line(l)!), 0);
    expect(cents(line("Net after payment fees")!)).toBe(sum);
    await click(button(/^Hone transaction fee, Total/));
    expect(dialog().textContent).toContain(`adding up to ${line("Hone transaction fee")!.replace("-", "")}.`);
  });

  it("asks whether a platform cost is Hone's fee, and says what is counted", async () => {
    mount("with Hone fee");
    expect(text()).toMatch(/costs? you recorded may already be in Stripe's records/);
    await tab("Profit and loss");
    const group = () => [...host!.querySelectorAll('[role="group"]')].find((g) => g.getAttribute("aria-label")?.startsWith("Hone, "))!;
    expect([...group().querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Already in Hone's transaction fee", "A different cost"]);
    expect(group().parentElement!.textContent).toContain("Platform Fees · not added until you answer");
    await click(group().querySelectorAll("button")[0]!);
    expect(group().parentElement!.textContent).toContain("not added, the fee in Stripe's records is counted");
    await click(group().querySelectorAll("button")[1]!);
    expect(group().parentElement!.textContent).toContain("added as its own cost");
  });

  it("says pending instead of zero, on the overview too", async () => {
    mount("on");
    expect(text()).toContain("1 card payment is waiting for Stripe's fee record.");
    await tab("Profit and loss");
    expect(line("Stripe processing fees")).toMatch(/\(1 pending\)$/);
  });

  it("refuses the accountant's copy while a cost is unanswered", async () => {
    mount("on");
    period("last-month");
    await tab("Export for accountant");
    expect(text()).toContain("Payment fees");
    await click([...host!.querySelectorAll("button")].filter((b) => b.textContent === "Export for accountant").at(-1)!);
    expect(text()).toContain("Nothing was exported. 1 cost you recorded may already be in Stripe's records.");
  });
});
