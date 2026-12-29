// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { act, createElement } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Donut } from "@/components/practice-finance/charts";
import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import { DEFAULT_CATEGORIES } from "@/lib/practice-finance/categories";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import type { ExternalIncome } from "@/lib/practice-finance/income";
import { sumEntries } from "@/lib/practice-finance/revenue";
import { NO_STRIPE_FEES } from "@/lib/practice-finance/stripe-fees";
import { memoryApi } from "@/preview/financials/memory-api";
import { syntheticStudio } from "@/preview/financials/synthetic";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
const logs: string[] = [];

function mount(multi = false, taxKnown = false, tweak?: (d: ReturnType<typeof syntheticStudio>["data"]) => void) {
  const { data, visits } = syntheticStudio({ multi, taxKnown });
  tweak?.(data);
  const expenses: { current: readonly PracticeExpense[] } = { current: data.expenses };
  const api = memoryApi(data, visits, { expenses: () => expenses.current, categories: () => data.categories, income: () => data.income }, (s) => logs.push(s));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(PracticeFinanceApp, { data, api })));
  return { data, api };
}
const text = () => host!.textContent ?? "";
const buttons = () => [...host!.querySelectorAll("button")];
const button = (label: string) => buttons().find((b) => b.textContent?.trim() === label) ?? buttons().find((b) => b.textContent?.trim().startsWith(label))!;
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); }); };
const tab = (label: string) => click([...host!.querySelectorAll('nav[aria-label="Books sections"] button')].find((b) => b.textContent?.startsWith(label))!);
const section = (label: string) => click([...host!.querySelectorAll('[aria-label="Expenses sections"] button')].find((b) => b.textContent === label)!);
function setValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
}
const labelled = (label: string, scope: ParentNode = host!) => {
  const l = [...scope.querySelectorAll("label")].find((x) => x.textContent?.includes(label))!;
  return l.querySelector("input,select,textarea") as HTMLInputElement;
};
const dialog = () => host!.querySelector('[role="dialog"]') as HTMLElement;
const submitExpense = async () => { await act(async () => { (host!.querySelector('form[aria-label="Add expense"]') as HTMLFormElement).requestSubmit(); }); };
const count = () => Number(/(\d+) expenses?,/.exec(text())![1]);

afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; logs.length = 0; });

describe("Books V7, mounted with the synthetic Toronto studio", () => {
  it("opens on Overview with V6's panels and a tax-inclusive cash surplus while HST isn't recorded", () => {
    mount();
    for (const t of ["Money in", "Spending", "Cash surplus", "Last 12 months", "Spending by category", "Money in by category", "Budgets and target", "Studio activity", "Outstanding payments", "Revenue per treatment hour"]) expect(text()).toContain(t);
    expect(text()).not.toContain("Est. operating profit");
    expect(text()).toContain("money in and the cash surplus include any HST collected");
    expect(host!.querySelectorAll('[role="progressbar"]').length).toBeGreaterThan(3);
    expect(text()).toMatch(/On track|Near limit|Over budget/);
    expect(text()).toContain("Electrolysis (Hone Statements)");
  });

  it("names both date ranges it compares, with equal days while the period is running", async () => {
    mount();
    expect(text()).toContain("Changes compare Dec 1 to 18, 2026 with Nov 1 to 18, 2026.");
    await click(button("Year over year"));
    expect(text()).toContain("Dec 1 to 18, 2026 against Dec 1 to 18, 2025:");
    expect(text()).toContain("The Dec 2025 bar covers Dec 1 to 18, 2025.");
    await tab("Profit and loss");
    expect(host!.querySelector("thead")!.textContent).toContain("Same days last yearDec 1 to 18, 2025");
    setValue(host!.querySelector("#pf-period") as HTMLSelectElement, "last-month");
    expect(host!.querySelector("thead")!.textContent).toContain("Same period last yearNov 1 to 30, 2025");
    await tab("Overview");
    expect(text()).toContain("Changes compare Nov 1 to 30, 2026 with Oct 1 to 31, 2026.");
  });

  it("money dated later this month: the total keeps it, and an equal-days column stands beside last year", async () => {
    const day = (date: string, cents: number) => ({ date, practitioner: "Avery", grossCollectedCents: cents, refundsCents: 0, netCollectedCents: cents, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 60, taxCollectedCents: null });
    mount(false, false, (d) => Object.assign(d, { income: [], revenue: { ...d.revenue, entries: [...d.revenue.entries.filter((e) => !/^202[56]-12/.test(e.date)), day("2025-12-10", 50000), day("2026-12-10", 50000), day("2026-12-28", 40000)] } }));
    await click(button("Year over year"));
    expect(text()).toContain("The Dec 2026 bar includes $400.00 dated after Dec 18, 2026.");
    await tab("Profit and loss");
    expect([...host!.querySelectorAll("thead th")].map((x) => x.textContent)).toEqual(["Line", "Total", "Up to todayDec 1 to 18, 2026", "Same days last yearDec 1 to 18, 2025"]);
    const net = [...host!.querySelectorAll("tbody tr")].find((r) => r.querySelector("th")!.textContent!.startsWith("Net revenue"))!;
    expect([...net.querySelectorAll("td")].map((x) => x.textContent)).toEqual(["$900.00", "$500.00", "$500.00"]);
    setValue(host!.querySelector("#pf-period") as HTMLSelectElement, "last-month");
    expect(host!.querySelector("thead")!.textContent).not.toContain("Up to today");
  });

  it("a studio with no money last month still reads which days are compared", async () => {
    const day = (date: string, cents: number) => ({ date, practitioner: "Avery", grossCollectedCents: cents, refundsCents: 0, netCollectedCents: cents, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 60, taxCollectedCents: null });
    mount(false, false, (d) => Object.assign(d, { income: [], revenue: { ...d.revenue, entries: [day("2025-12-10", 50000), day("2026-12-10", 50000)] } }));
    expect(text()).toContain("Changes compare Dec 1 to 18, 2026 with Nov 1 to 18, 2026.");
    await click(button("Year over year"));
    expect(text()).toContain("Dec 1 to 18, 2026 against Dec 1 to 18, 2025: No change");
  });

  it("28 February of a leap year: the chart says its bar holds the money dated the 29th", async () => {
    const day = (date: string, cents: number) => ({ date, practitioner: "Avery", grossCollectedCents: cents, refundsCents: 0, netCollectedCents: cents, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 60, taxCollectedCents: null });
    const entries = [day("2027-02-10", 50000), day("2028-02-10", 50000), day("2028-02-29", 40000)];
    const month = (m: string) => ({ month: m, status: "exact" as const, totals: sumEntries(entries.filter((e) => e.date.startsWith(m))) });
    mount(false, false, (d) => Object.assign(d, { todayLocal: "2028-02-28", income: [], months: ["2028-01", "2028-02"], revenue: { entries, months: ["2027-02", "2028-01", "2028-02"].map(month) } }));
    await click(button("Year over year"));
    expect(text()).toContain("The Feb 2028 bar includes $400.00 dated after Feb 28, 2028.");
    expect(text()).not.toContain("The Feb 2027 bar covers");
    await tab("Profit and loss");
    expect([...host!.querySelectorAll("thead th")].map((x) => x.textContent)).toEqual(["Line", "Total", "Up to todayFeb 1 to 28, 2028", "Same period last yearFeb 1 to 28, 2027"]);
  });

  it("a running month only known as a whole: the chart and the table say why the equal days are missing", async () => {
    mount(false, false, (d) => Object.assign(d, { revenue: { months: d.revenue.months.map((m) => (m.month === "2026-12" ? { ...m, status: "month_only" } : m)), entries: d.revenue.entries.filter((e) => !e.date.startsWith("2026-12")) } }));
    await click(button("Year over year"));
    expect(text()).toContain("Dec 2026 is only known for the whole month, so its bar can include money dated after Dec 18, 2026.");
    await tab("Profit and loss");
    expect(host!.querySelector("thead")!.textContent).not.toContain("last year");
    expect(text()).toContain("Last year isn't shown here, because revenue for Dec 2026 is only known for the whole month.");
    setValue(host!.querySelector("#pf-period") as HTMLSelectElement, "last-month");
    expect(host!.querySelector("thead")!.textContent).toContain("Same period last year");
    expect(text()).not.toContain("Last year isn't shown here");
  });

  it("keeps the total and last year alone when nothing is dated later this month", async () => {
    mount();
    await click(button("Year over year"));
    expect(text()).not.toContain("dated after");
    await tab("Profit and loss");
    expect(host!.querySelector("thead")!.textContent).not.toContain("Up to today");
  });

  it("keeps the payment fee file in the export preview only for a complete eligible period", async () => {
    mount(false, true, (d) => Object.assign(d, { stripeFees: { ...NO_STRIPE_FEES, from: "2026-12-01" } }));
    await tab("Export for accountant");
    expect(text()).toContain("Each fee as Stripe recorded it");
    setValue(host!.querySelector<HTMLSelectElement>("#pf-period")!, "last-month");
    expect(text()).not.toContain("Each fee as Stripe recorded it");
  });

  it("does not advertise a fee file if the current period cannot be read", async () => {
    mount(false, true, (d) => Object.assign(d, {
      stripeFees: { ...NO_STRIPE_FEES, from: "2026-12-01" }, revenue: { months: [], entries: [] },
    }));
    await tab("Export for accountant");
    expect(text()).toContain("One file for your accountant");
    expect(text()).not.toContain("Each fee as Stripe recorded it");
  });

  it("hydrates Export and opens the selected report with the saved category and expense", async () => {
    const { data, visits } = syntheticStudio({ multi: false, taxKnown: true });
    const api = memoryApi(data, visits, { expenses: () => [], categories: () => data.categories, income: () => [] }, () => {});
    const app = createElement(PracticeFinanceApp, { api, data: { ...data, expenses: [] }, initialTab: "export" });
    host = document.createElement("div");
    document.body.append(host);
    host.innerHTML = renderToString(app);
    expect(text()).toContain("One file for your accountant");
    const onRecoverableError = vi.fn();
    await act(async () => { root = hydrateRoot(host!, app, { onRecoverableError }); });
    expect(onRecoverableError).not.toHaveBeenCalled();
    await tab("Overview");
    expect(text()).toContain("Spending$0.00");
    await tab("Expenses");
    await click(button("Add expense"));
    setValue(labelled("Category", dialog()), "admin");
    setValue(labelled("Paid to", dialog()), "Stationery");
    setValue(labelled("Total paid", dialog()), "42.00");
    await submitExpense();
    expect(text()).toContain("Expense saved.");
    await tab("Overview");
    expect(text()).toContain("Spending$42.00");
    await tab("Expenses");
    await section("Categories");
    await click(host.querySelector('[aria-label="Rename Administration"]')!);
    setValue(host.querySelector<HTMLInputElement>('[aria-label="New name for Administration"]')!, "Office costs");
    await click(button("Save"));
    expect(text()).toContain("Renamed.");
    await tab("Profit and loss");
    expect(text()).toContain("Office costs");
    expect(text()).not.toContain("Administration");
  });

  it("only reads report entries for the final Export period and reuses them on an unchanged return", async () => {
    let reads = 0;
    mount(false, true, (d) => {
      const entries = d.revenue.entries;
      Object.defineProperty(d.revenue, "entries", { get() { reads++; return entries; } });
    });
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    await tab("Export for accountant");
    setValue(host!.querySelector("#pf-period") as HTMLSelectElement, "this-year");
    setValue(host!.querySelector("#pf-period") as HTMLSelectElement, "last-month");
    expect(text()).toContain("Nov 1, 2026 to Nov 30, 2026");
    expect(reads).toBe(0);

    await tab("Overview");
    expect(text()).toContain("Changes compare Nov 1 to 30, 2026 with Oct 1 to 31, 2026.");
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    await tab("Expenses");
    await tab("Budgets");
    await tab("Profitability");
    expect(text()).toContain("Cancellations and no-shows");
    await tab("Profit and loss");
    expect(text()).toContain("Same period last yearNov 1 to 30, 2025");
    await tab("Overview");
    expect(reads).toBe(0);
  });

  it("uses refreshed revenue for totals, drill tax and refusals after leaving Export", async () => {
    const { data, api } = mount(false, false, (d) => Object.assign(d, { income: [] }));
    const refresh = (revenue: typeof data.revenue) => act(() => {
      root!.render(createElement(PracticeFinanceApp, { api, data: { ...data, revenue } }));
    });
    await tab("Export for accountant");
    const entry = { date: "2026-12-10", practitioner: "Avery", grossCollectedCents: 11300, refundsCents: 0, netCollectedCents: 11300, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 60, taxCollectedCents: 1300 };
    refresh({ ...data.revenue, entries: [entry] });
    await tab("Overview");
    await click(button("Money in$100.00"));
    expect(dialog().textContent).toContain("1 transaction adding up to $100.00.");
    await click(button("Close"));

    await tab("Export for accountant");
    refresh({ months: [], entries: [] });
    for (const label of ["Profitability", "Profit and loss", "Overview"]) {
      await tab(label);
      expect(text()).toContain("Treatment revenue for Dec 2026 isn't available here");
      expect(text()).not.toContain("$100.00");
    }
  });

  it("keeps rejected income out of reports and includes the accepted retry", async () => {
    const { api } = mount(false, true, (d) => Object.assign(d, { income: [], revenue: { ...d.revenue, entries: [] } }));
    vi.spyOn(api, "saveIncome").mockRejectedValueOnce(new Error("offline"));
    const save = async () => {
      await tab("Expenses");
      await section("Income outside Hone");
      setValue(labelled("Amount received"), "123");
      await click(button("Save income"));
    };
    await save();
    expect(text()).toContain("Could not confirm the save.");
    await tab("Overview");
    expect(text()).toContain("Money in$0.00");
    await save();
    expect(text()).toContain("Income saved.");
    await tab("Overview");
    expect(text()).toContain("Money in$123.00");
  });

  it("keeps Add expense and Add receipt on every tab", async () => {
    mount();
    for (const t of ["Profitability", "Expenses", "Profit and loss", "Budgets", "Export for accountant"]) {
      await tab(t);
      expect(buttons().some((b) => b.textContent === "Add expense")).toBe(true);
      expect(buttons().some((b) => b.textContent === "Add receipt")).toBe(true);
    }
  });

  it("drills from the spending tile into transactions that add up to it", async () => {
    mount();
    const tile = buttons().find((b) => b.textContent?.startsWith("Spending$"))!;
    const shown = /Spending(\$[\d,]+\.\d\d)/.exec(tile.textContent!)![1]!;
    await click(tile);
    expect(dialog().textContent).toContain(`adding up to ${shown}.`);
  });

  it("shows all eight profitability metrics with their actual, estimate or what-if labels", async () => {
    mount();
    await tab("Profitability");
    for (const t of ["Revenue per treatment hour", "Cash surplus per billable hour", "Consumables per appointment", "Break-even appointments", "By treatment modality", "By practitioner", "Equipment investment", "Cancellations and no-shows", "Thermolysis", "MultiPlex", "More than one modality", "Actual", "Estimate", "What-if"]) expect(text()).toContain(t);
    expect(host!.querySelectorAll("details").length).toBeGreaterThanOrEqual(8);
    setValue(host!.querySelector("#pf-period") as HTMLSelectElement, "this-year");
    expect(text()).toContain("Apilus xCell Pur");
    expect(text()).toContain("not what the machine itself earned");
  });

  it("updates the reserve without rereading visits and refreshes it when the period or revenue changes", async () => {
    let reads = 0;
    const { data, api } = mount(false, false, (d) => {
      const entry = (date: string, cents: number) => ({
        date, practitioner: "Avery", grossCollectedCents: cents, refundsCents: 0, netCollectedCents: cents,
        waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 60, taxCollectedCents: null,
      });
      const entries = [entry("2026-11-10", 10000), entry("2026-12-10", 5005)];
      if (d.activity.status !== "available") throw new Error("Missing test appointments");
      const appointments = d.activity.appointments;
      Object.defineProperty(d.activity, "appointments", { get() { reads++; return appointments; } });
      Object.assign(d, { income: [], revenue: { ...d.revenue, entries } });
    });
    await tab("Profitability");
    const slider = labelled("Share to set aside");
    expect(text()).toContain("$7.50 toward");
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    setValue(slider, "10");
    expect(text()).toContain("$15.01 toward");
    setValue(slider, "0");
    expect(text()).toContain("$0.00 toward");
    expect(reads).toBe(0);

    setValue(slider, "10");
    expect(reads).toBe(0);
    setValue(labelled("Count cancellations"), "24");
    expect(text()).toContain("less than 24 hours before the start");
    expect(reads).toBeGreaterThan(0);
    setValue(host!.querySelector<HTMLSelectElement>("#pf-period")!, "last-month");
    expect(text()).toContain("$10.00 toward");
    const refresh = (revenue: typeof data.revenue, activity = data.activity) => act(() => {
      root!.render(createElement(PracticeFinanceApp, { api, data: { ...data, revenue, activity } }));
    });
    refresh(data.revenue, { status: "unavailable", reason: "Appointments could not be read." });
    expect(text()).toContain("Appointments could not be read.");
    expect(text()).toContain("$10.00 toward");
    refresh({ ...data.revenue, months: data.revenue.months.filter((m) => m.month !== "2026-04") });
    setValue(slider, "25");
    expect(text()).toContain("Set-aside unavailable");
    expect(text()).not.toMatch(/\$[\d,.]+ toward/);
    refresh({ ...data.revenue, entries: [] });
    expect(text()).toContain("$0.00 toward");
    refresh(data.revenue);
    expect(text()).toContain("$25.00 toward");
  });

  it("a custom partial period shows dated columns, and a period outside the loaded months is refused", async () => {
    mount();
    setValue(host!.querySelector("#pf-period") as HTMLSelectElement, "custom");
    const [from, to] = [...host!.querySelectorAll('input[type="date"]')] as HTMLInputElement[];
    setValue(from!, "2026-03-15");
    setValue(to!, "2026-05-10");
    await tab("Profit and loss");
    expect(text()).toContain("Mar 15 to 31, 2026");
    expect(text()).toContain("May 1 to 10, 2026");
    expect(text()).toContain("Refundable deposits paid");
    expect(text()).toContain("Card disputes are not taken off. Check Stripe.");
    setValue(from!, "2024-11-01");
    expect(text()).toContain("isn't available here");
  });

  it("adds a split receipt with a new category made inline", async () => {
    mount();
    await tab("Expenses");
    const before = count();
    await click(button("Add expense"));
    setValue(labelled("Category", dialog()), "__new");
    setValue(dialog().querySelector('input[aria-label="New category name"]') as HTMLInputElement, "Magnifier lamps");
    setValue(dialog().querySelector('select[aria-label="Reports as"]') as HTMLSelectElement, "equipment");
    await click(button("Add and choose"));
    expect(labelled("Category", dialog()).value).toBe("custom_magnifier_lamps");
    expect(host!.querySelector("#pf-cat")!.textContent).toContain("Magnifier lamps");
    setValue(labelled("Paid to", dialog()), "Medline Canada");
    setValue(labelled("Total paid", dialog()), "113.00");
    setValue(labelled("HST on the receipt", dialog()), "13.00");
    await click(button("Add a part"));
    setValue(dialog().querySelector('input[aria-label="Part 1 amount"]') as HTMLInputElement, "56.50");
    setValue(dialog().querySelector('input[aria-label="Part 1 HST"]') as HTMLInputElement, "6.50");
    setValue(dialog().querySelector('input[aria-label="Part 2 amount"]') as HTMLInputElement, "50.00");
    setValue(dialog().querySelector('input[aria-label="Part 2 HST"]') as HTMLInputElement, "6.50");
    await submitExpense();
    expect(dialog().textContent).toContain("The parts add up to 106.50, not the total of 113.00.");
    setValue(dialog().querySelector('input[aria-label="Part 2 amount"]') as HTMLInputElement, "56.50");
    setValue(dialog().querySelector('select[aria-label="Part 2 category"]') as HTMLSelectElement, "sterilization");
    await submitExpense();
    expect(text()).toContain("Expense saved.");
    expect(count()).toBe(before + 1);
    expect(text()).toContain("Split: Magnifier lamps, Sterilization and disinfectants");
  });

  it("shows money errors instead of saving", async () => {
    mount();
    await click(button("Add expense"));
    setValue(labelled("Total paid", dialog()), "abc");
    await submitExpense();
    expect(dialog().textContent).toContain("Enter the total you paid");
  });

  it("Add receipt saves to the inbox for later, and the inbox turns it into an expense", async () => {
    mount();
    URL.createObjectURL = vi.fn(() => "blob:demo");
    await click(button("Add receipt"));
    const input = dialog().querySelector('input[aria-label="Receipt file"]') as HTMLInputElement;
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const png = Object.assign(new File([bytes], "receipt.png", { type: "image/png" }), { arrayBuffer: async () => bytes.buffer });
    Object.defineProperty(input, "files", { value: [png] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await new Promise((r) => setTimeout(r, 800)); });
    expect(dialog().querySelector<HTMLImageElement>('img[alt="The receipt you added"]')?.src).toBe("blob:demo");
    await click(button("Save for later"));
    expect(text()).toContain("Receipt saved to your inbox");
    await tab("Expenses");
    expect(text()).toContain("Receipt inbox: 3 waiting");
    await click(buttons().find((b) => b.textContent === "Add details")!);
    expect(dialog().textContent).toContain("from your receipt inbox");
    expect(logs.some((l) => l.includes("expense saved"))).toBe(false);
  });

  it("does not reread unchanged rows when opening and closing expense sheets", async () => {
    const readCurrency = vi.fn(() => "CAD");
    mount(false, false, (data) => {
      const month = data.todayLocal.slice(0, 7);
      const rent = data.expenses.find((e) => e.incurredOn.startsWith(month) && e.categoryKey === "rent")!;
      Object.defineProperty(rent, "currency", { get: readCurrency });
    });
    readCurrency.mockClear();
    await tab("Expenses");
    expect(readCurrency).toHaveBeenCalled();
    readCurrency.mockClear();
    const edit = buttons().find((b) => b.textContent?.includes("Toronto Hydro"))!;
    for (const opener of [edit, button("Add expense")]) {
      opener.focus();
      await click(opener);
      expect(document.activeElement).toBe(button("Close"));
      await click(button("Close"));
      expect(document.activeElement).toBe(opener);
    }
    expect(readCurrency).not.toHaveBeenCalled();
  });

  it("keeps the selection on refresh and edits the row returned by the latest API", async () => {
    const { data, api } = mount();
    await tab("Expenses");
    setValue(host!.querySelector<HTMLInputElement>("#pf-search")!, "Toronto Hydro");
    await click(host!.querySelector('li input[type="checkbox"]')!);
    setValue(host!.querySelector<HTMLSelectElement>("#pf-bulk")!, "admin");
    const bulkCategorize = vi.fn(api.bulkCategorize);
    act(() => root!.render(createElement(PracticeFinanceApp, { data, api: { ...api, bulkCategorize } })));
    await click(button("Apply"));
    expect(bulkCategorize).toHaveBeenCalledTimes(1);
    expect(count()).toBe(1);
    await click(buttons().find((b) => b.textContent?.includes("Toronto Hydro"))!);
    expect(labelled("Category", dialog()).value).toBe("admin");
  });

  it("filters missing receipts and moves several expenses to a category at once", async () => {
    mount();
    await tab("Expenses");
    setValue(host!.querySelector("#pf-receipts") as HTMLSelectElement, "missing");
    expect(count()).toBeGreaterThan(0);
    const boxes = [...host!.querySelectorAll('ul input[type="checkbox"]')] as HTMLInputElement[];
    await click(boxes[0]!);
    await click(boxes[1]!);
    setValue(host!.querySelector("#pf-bulk") as HTMLSelectElement, "admin");
    await click(button("Apply"));
    expect(text()).toMatch(/Moved \d expenses? to Administration/);
  });

  it("leaves category rows alone while typing and includes intervening changes on save", async () => {
    const readLabel = vi.fn(() => "Networking");
    const { api } = mount(false, false, (data) => {
      const categories = data.categories.map((c) => c.key === "networking" ? { ...c, get label() { return readLabel(); } } : c);
      Object.assign(data, { categories });
    });
    const save = vi.spyOn(api, "saveCategories");
    await tab("Expenses");
    readLabel.mockClear();
    await section("Categories");
    expect(readLabel).toHaveBeenCalled();
    readLabel.mockClear();
    setValue(labelled("New category"), "Travel");
    setValue(labelled("New category"), "  Travel costs  ");
    setValue(labelled("Reports as"), "deposit");
    expect(readLabel).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();

    await click(buttons().find((b) => b.getAttribute("aria-label") === "Archive Networking")!);
    expect(labelled("New category").value).toBe("  Travel costs  ");
    await click(button("Add category"));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]![0]).toEqual([
      ...save.mock.calls[0]![0],
      { key: "custom_travel_costs", label: "Travel costs", kind: "deposit", consumable: false, builtIn: false, archived: false, mergedInto: null },
    ]);
    expect(text()).toContain("Added Travel costs.");
    expect(labelled("New category").value).toBe("");
    expect(labelled("Reports as").value).toBe("deposit");
  });

  it("keeps edits made during a failed category save and retries with the new draft", async () => {
    const { api } = mount();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const save = vi.spyOn(api, "saveCategories").mockImplementationOnce(async () => {
      await pending;
      return { ok: false, message: "Categories couldn't be saved. Try again." };
    });
    await tab("Expenses");
    await section("Categories");
    setValue(labelled("New category"), "Travel");
    await click(button("Add category"));
    expect(button("Add category").disabled).toBe(true);
    expect(button("Add category").getAttribute("aria-busy")).toBe("true");
    setValue(labelled("New category"), "Teaching");
    setValue(labelled("Reports as"), "income");
    await act(async () => { finish(); });

    expect(text()).toContain("Categories couldn't be saved. Try again.");
    expect(labelled("New category").value).toBe("Teaching");
    expect(labelled("Reports as").value).toBe("income");
    expect(button("Add category").disabled).toBe(false);
    await click(button("Add category"));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[0]![0].at(-1)).toMatchObject({ label: "Travel", kind: "operating" });
    expect(save.mock.calls[1]![0].at(-1)).toMatchObject({ label: "Teaching", kind: "income" });
    expect(text()).toContain("Added Teaching.");
    expect(labelled("New category").value).toBe("");
  });

  it("manages categories: archive and a confirmed merge", async () => {
    mount();
    await tab("Expenses");
    await section("Categories");
    await click(buttons().find((b) => b.getAttribute("aria-label") === "Archive Networking")!);
    expect(text()).toContain("Archived. Past expenses keep it.");
    await click(buttons().find((b) => b.getAttribute("aria-label") === "Merge Uniforms")!);
    await click(button("Merge categories"));
    expect(text()).toContain("Merged.");
    expect(buttons().some((b) => b.getAttribute("aria-label") === "Merge Uniforms")).toBe(false);
  });

  it("refuses treatment income Hone already records", async () => {
    mount();
    await tab("Expenses");
    await section("Income outside Hone");
    setValue(labelled("Income category"), "electrolysis");
    setValue(labelled("Amount received"), "500");
    await act(async () => { (host!.querySelector("form") as HTMLFormElement).requestSubmit(); });
    expect(text()).toContain("Hone Statements already record treatment payments from 2025-03-01");
  });

  it("imports the synthetic Notion export with a reconciled check, then undoes it", async () => {
    mount();
    await tab("Expenses");
    await section("Import from Notion");
    const csv = readFileSync(path.join(__dirname, "../lib/practice-finance/fixtures/willow-notion-synthetic.csv"), "utf8");
    const input = host!.querySelector('input[type="file"][accept*="csv"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [Object.assign(new File([csv], "willow.csv", { type: "text/csv" }), { text: async () => csv })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await new Promise((r) => setTimeout(r, 50)); });
    expect(text()).toContain("All 12 rows, $24,169.58 in the file, are accounted for.");
    await click(buttons().find((b) => /^Import \d+ rows$/.test(b.textContent ?? ""))!);
    expect(text()).toMatch(/Imported \d+ expenses and \d income rows/);
    await click(buttons().filter((b) => b.textContent === "Undo import")[0]!);
    await click(buttons().filter((b) => b.textContent === "Undo import").pop()!);
    expect(text()).toContain("Import undone.");
  });

  it("saves budgets and shows two practitioners with separated tax", async () => {
    mount(true, true);
    expect(text()).toContain("Est. operating profit");
    expect(text()).toContain("Jordan");
    await tab("Budgets");
    setValue(labelled("Monthly money in"), "15000");
    await click(button("Save budgets"));
    expect(text()).toContain("Budgets saved.");
    await tab("Overview");
    expect(text()).toContain("of $15,000.00");
    await tab("Profit and loss");
    expect(text()).toContain("HST collected");
  });

  it("prepares the accountant export", async () => {
    mount();
    URL.createObjectURL = vi.fn(() => "blob:zip");
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await tab("Export for accountant");
    expect(text()).toContain("No treatment notes, photos or health details");
    const exportButtons = buttons().filter((b) => b.textContent?.includes("Export for accountant"));
    await act(async () => { exportButtons[exportButtons.length - 1]!.click(); await new Promise((r) => setTimeout(r, 300)); });
    expect(clicked).toHaveBeenCalled();
    expect(text()).toContain("Your export is downloading.");
  });
});

describe("Books V7.1 corrections, mounted", () => {
  it("imports Willow's own Notion columns, asks for the bank amount on a US-dollar row, and skips income already recorded", async () => {
    mount();
    await tab("Expenses");
    await section("Import from Notion");
    const csv = readFileSync(path.join(__dirname, "../lib/practice-finance/fixtures/willow-notion-columns-synthetic.csv"), "utf8");
    const input = host!.querySelector('input[type="file"][accept*="csv"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [Object.assign(new File([csv], "willow.csv", { type: "text/csv" }), { text: async () => csv })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await new Promise((r) => setTimeout(r, 50)); });
    expect(text()).toContain("Needs bank amount");
    expect(text()).toContain("Not in CAD: US$29.00");
    expect(text()).toContain("Already in your income.");
    setValue(host!.querySelector('input[aria-label="Bank amount in CAD for row 5"]') as HTMLInputElement, "39.12");
    expect(text()).toContain("All 14 rows, $20,092.12 in the file, are accounted for.");
    expect(text()).not.toContain("Not in CAD");
    await click(buttons().find((b) => b.textContent === "Import 7 rows")!);
    expect(text()).toMatch(/Imported 5 expenses and 2 income rows/);
  });

  it("keeps bank edits focused and updates later duplicate rows before importing", async () => {
    const { api } = mount();
    const save = vi.spyOn(api, "importBatch").mockResolvedValue({ ok: false, message: "Import refused." });
    await tab("Expenses");
    await section("Import from Notion");
    const csv = [
      "Date,Amount,Category,Vendor",
      "2026-01-03,USD 9.00,Supplies,Sample supplier",
      "2026-01-03,USD 10.00,Supplies,Sample supplier",
    ].join("\n");
    const file = host!.querySelector<HTMLInputElement>('input[accept*="csv"]')!;
    Object.defineProperty(file, "files", { value: [Object.assign(new File([csv], "bank.csv"), { text: async () => csv })] });
    await act(async () => { file.dispatchEvent(new Event("change", { bubbles: true })); });

    const first = host!.querySelector<HTMLInputElement>('[aria-label="Bank amount in CAD for row 2"]')!;
    const second = host!.querySelector<HTMLInputElement>('[aria-label="Bank amount in CAD for row 3"]')!;
    expect(button("Import 0 rows").disabled).toBe(true);
    setValue(first, "12.50");
    second.focus();
    setValue(second, "12.50");
    expect(document.activeElement).toBe(second);
    expect(second.closest("tr")!.textContent).toContain("Repeats an earlier row in this file.");
    expect(text()).toContain("Already there1 · $12.50");

    first.focus();
    setValue(first, "");
    expect(first.closest("tr")!.textContent).toContain("Recorded as US$9.00");
    expect(second.closest("tr")!.textContent).toContain("Will import");
    expect(text()).toContain("Not in CAD: US$9.00");
    setValue(first, "0");
    expect(first.closest("tr")!.textContent).toContain("Enter the bank amount in CAD");
    setValue(first, "13.75");
    expect(document.activeElement).toBe(first);
    expect(second.value).toBe("12.50");
    expect(text()).toContain("Will import2 · $26.25");
    await click(button("Import 2 rows"));
    expect(save.mock.calls[0]?.[0].expenses).toMatchObject([
      { total: "13.75", foreignAmount: "9.00" },
      { total: "12.50", foreignAmount: "10.00" },
    ]);
    expect(text()).toContain("Import refused.");
    expect(first.isConnected).toBe(true);
    expect(first.value).toBe("13.75");
  });

  it("pauses reports while a record is in another currency, then resumes once its CAD amount is entered", async () => {
    mount(false, false, (d) => {
      const first = d.expenses[0]!;
      (d as { expenses: unknown }).expenses = [{ ...first, id: "usd-0001-0000-4000-8000-000000000000", currency: "USD", totalCents: 2900, taxCents: 0, taxRecoverable: false, vendor: "Booking software" }, ...d.expenses];
    });
    expect(text()).toContain("Reports are paused until these are in CAD");
    expect(text()).not.toContain("Spending by category");
    setValue(labelled("Amount in CAD"), "39.12");
    await click(button("Save"));
    expect(text()).not.toContain("Reports are paused");
    expect(text()).toContain("Spending by category");
    expect(logs.join(" ")).toContain("USD 29 recorded as CAD 39.12; both kept");
  });

  it("shows the studio's currency once in the header and offers refunds and foreign purchases on the form", async () => {
    mount();
    expect(text()).toContain("Amounts in CAD");
    await click(button("Add expense"));
    expect(text()).toContain("This is a refund or credit");
    expect(text()).toContain("Bought in another currency");
  });
});

it("keeps edits during a receipt upload and prevents parallel uploads and premature submission", async () => {
  const { api } = mount();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const upload = vi.spyOn(api, "uploadReceipt").mockImplementation(async () => {
    await pending;
    return { ok: true, receiptId: "file-one", sha256: "hash", read: { status: "off" }, previewFile: null };
  });
  await click(button("Add expense"));
  const input = dialog().querySelector<HTMLInputElement>('input[aria-label="Receipt file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["x"], "receipt.png")] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  setValue(labelled("Paid to", dialog()), "New vendor");
  const disabled = button("Save expense").disabled;
  await act(async () => { finish(); await pending; });
  expect(labelled("Paid to", dialog()).value).toBe("New vendor");
  expect(upload).toHaveBeenCalledTimes(1);
  expect(disabled).toBe(true);
  expect(button("Save expense").disabled).toBe(false);
  expect(dialog().textContent).toContain("Receipt saved");
});

it("opens the saved expense without reusing the duplicate draft or its warning", async () => {
  mount();
  await tab("Expenses");
  for (const note of ["Saved note", "Unsaved note"]) {
    await click(button("Add expense"));
    setValue(labelled("Paid to", dialog()), "Synthetic vendor");
    setValue(labelled("Total paid", dialog()), "171.00");
    setValue(labelled("Notes", dialog()), note);
    await submitExpense();
  }
  await click(button("Open existing"));
  expect(labelled("Notes", dialog()).value).toBe("Saved note");
  expect(dialog().textContent).not.toContain("Save anyway");
});

it("keeps income history out of draft edits and refreshes it when only categories change", async () => {
  const readAmount = vi.fn(() => -1700);
  const { api } = mount(false, false, (data) => {
    const refund: ExternalIncome = {
      id: "refund", receivedOn: "2026-12-10", categoryKey: "retail", description: "Return",
      get amountCents() { return readAmount(); },
      taxCents: 0, currency: "CAD", importBatchId: "batch", voidedAt: null,
    };
    Object.assign(data, { categories: DEFAULT_CATEGORIES, income: [refund] });
  });
  await tab("Expenses");
  readAmount.mockClear();
  await section("Income outside Hone");
  const row = () => host!.querySelector("li")!.textContent;
  expect(row()).toContain("Retail · imported");
  expect(row()).toContain("-$17.00");
  expect(readAmount).toHaveBeenCalled();

  readAmount.mockClear();
  const description = labelled("Description");
  description.focus();
  setValue(description, "S");
  setValue(description, "Sale");
  setValue(labelled("Amount received"), "12");
  expect(document.activeElement).toBe(description);
  expect(readAmount).not.toHaveBeenCalled();

  vi.spyOn(api, "saveCategories").mockImplementation(async (set) => ({
    ok: true,
    set: set.map((c) => c.key === "retail" ? { ...c, label: "Products" } : c),
  }));
  setValue(labelled("Income category"), "__new");
  setValue(host!.querySelector<HTMLInputElement>('[aria-label="New category name"]')!, "Classes");
  await click(button("Add and choose"));
  expect(row()).toContain("Products · imported");
  expect(row()).toContain("-$17.00");
  expect(labelled("Description").value).toBe("Sale");
  expect(labelled("Amount received").value).toBe("12");
});

it("updates income history only after successful saves and confirmed removals", async () => {
  const { api } = mount(false, false, (data) => Object.assign(data, { income: [] }));
  const save = vi.spyOn(api, "saveIncome").mockRejectedValueOnce(new Error("offline"));
  const remove = vi.spyOn(api, "voidIncome").mockResolvedValueOnce({ ok: false, message: "Removal failed" });
  await tab("Expenses");
  await section("Income outside Hone");
  setValue(labelled("Description"), "Retail sale");
  setValue(labelled("Amount received"), "12");
  await click(button("Save income"));
  expect(text()).toContain("Could not confirm the save");
  expect(text()).toContain("No income recorded outside Hone.");
  expect(labelled("Description").value).toBe("Retail sale");
  await click(button("Save income"));
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  expect(labelled("Description").value).toBe("");
  expect(host!.querySelector("li")!.textContent).toContain("Retail sale");
  expect(host!.querySelector("li")!.textContent).toContain("$12.00");

  await click(button("Remove"));
  await click(button("Cancel"));
  expect(remove).not.toHaveBeenCalled();
  await click(button("Remove"));
  await click(button("Remove income"));
  expect(text()).toContain("Removal failed");
  expect(host!.querySelector("li")!.textContent).toContain("Retail sale");
  await click(button("Remove"));
  await click(button("Remove income"));
  expect(remove).toHaveBeenCalledTimes(2);
  expect(remove.mock.calls[1]).toEqual(remove.mock.calls[0]);
  expect(text()).toContain("No income recorded outside Hone.");
});

it("serializes income submissions and keeps the amount immutable while saving", async () => {
  const { api } = mount();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const submit = vi.spyOn(api, "saveIncome").mockImplementation(async () => {
    await pending;
    return { ok: false, message: "Retry" };
  });
  await tab("Expenses");
  await section("Income outside Hone");
  setValue(labelled("Amount received"), "100");
  const form = host!.querySelector("form")!;
  await act(async () => { form.requestSubmit(); form.requestSubmit(); });
  const locked = labelled("Amount received").matches(":disabled");
  await act(async () => { finish(); await pending; });
  expect(submit).toHaveBeenCalledTimes(1);
  expect(locked).toBe(true);
  expect(labelled("Amount received").matches(":disabled")).toBe(false);
  await act(async () => { form.requestSubmit(); });
  expect(submit.mock.calls[1][0].clientRequestId).toBe(submit.mock.calls[0][0].clientRequestId);
  setValue(labelled("Amount received"), "200");
  await act(async () => { form.requestSubmit(); });
  expect(submit.mock.calls[2][0].clientRequestId).not.toBe(submit.mock.calls[0][0].clientRequestId);
});

it("never resubmits a saved schedule awaiting catch-up, including same-tick submits", async () => {
  const { api } = mount();
  const submit = vi.spyOn(api, "saveRecurring").mockResolvedValue({ ok: false, saved: true, message: "Schedule saved. Refresh Books." });
  await tab("Expenses");
  await click(button("Add expense"));
  setValue(labelled("Paid to", dialog()), "Synthetic schedule");
  setValue(labelled("Total paid", dialog()), "171.00");
  await click(labelled("This repeats", dialog()));
  const form = dialog().querySelector("form")!;
  await act(async () => { form.requestSubmit(); form.requestSubmit(); });
  expect(submit).toHaveBeenCalledTimes(1);
  expect(dialog().textContent).toContain("Schedule saved. Refresh Books.");
  await act(async () => form.requestSubmit());
  expect(submit).toHaveBeenCalledTimes(1);
});

it("shows net refunds separately without inflating the positive share", () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(Donut, {
    parts: [{ key: "rent", label: "Rent", cents: 10000, color: "red" }, { key: "ppe", label: "PPE", cents: -5000, color: "blue" }],
    total: 5000, format: String, centerLabel: "Total",
  })));
  expect(text()).toContain("Total5000");
  expect(host.querySelectorAll("circle")).toHaveLength(1);
  act(() => buttons()[0]!.focus());
  expect(text()).toContain("100.0%");
  act(() => buttons()[1]!.focus());
  expect(text()).toContain("Net refund-5000");
});

it("checks historical CSV dates beyond the dashboard window and blocks an incomplete lookup", async () => {
  const { api } = mount();
  const lookup = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
    expenses: [{ incurredOn: "2023-01-08", vendor: "Ballet Probes Canada", totalCents: 21570, categoryKey: "ppe", receiptReference: null, voidedAt: null }],
    income: [],
  });
  api.importHistory = lookup;
  await tab("Expenses");
  await section("Import from Notion");
  const csv = readFileSync(path.join(__dirname, "../lib/practice-finance/fixtures/willow-notion-synthetic.csv"), "utf8").split("\n").slice(0, 2).join("\n").replace("2025", "2023");
  const input = host!.querySelector('input[type="file"][accept*="csv"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [Object.assign(new File([csv], "old.csv"), { text: async () => csv })] });
  const choose = () => act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await choose();
  expect(lookup).toHaveBeenCalledWith("2023-01-08", "2023-01-08");
  expect(text()).toContain("Could not check existing transactions");
  expect(text()).not.toContain("Will import");
  await choose();
  expect(text()).toContain("Already in your expenses");
  expect(text()).toContain("Will import0");
  expect(buttons().find(b => b.textContent === "Import 0 rows")?.disabled).toBe(true);
});
