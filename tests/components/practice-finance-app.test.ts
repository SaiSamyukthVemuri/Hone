// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { act, createElement } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Donut } from "@/components/practice-finance/charts";
import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { sumEntries } from "@/lib/practice-finance/revenue";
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

it("retries a failed duplicate read in place and ignores a stale response after replacing the file", async () => {
  const { api } = mount();
  let release!: () => void;
  const lookup = vi.fn().mockRejectedValueOnce(new Error("internal detail"))
    .mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(null); }))
    .mockResolvedValueOnce({ expenses: [], income: [] });
  api.importHistory = lookup;
  api.importBatch = vi.fn();
  await tab("Expenses");
  await section("Import from Notion");
  const input = host!.querySelector('input[type="file"][accept*="csv"]') as HTMLInputElement;
  async function choose(day: string) {
    const csv = "Date,Amount,Category,Vendor\n" + day + ",12,Supplies,Example";
    Object.defineProperty(input, "files", { configurable: true, value: [Object.assign(new File([csv], "books.csv"), { text: async () => csv })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  }
  await choose("2023-01-01");
  expect(text()).not.toContain("internal detail");
  expect(text()).toContain("Retry duplicate check");
  await click(button("Retry duplicate check"));
  expect(text()).toContain("Checking existing transactions");
  expect(text()).not.toContain("Will import");
  await choose("2023-02-02");
  await act(async () => release());
  expect(lookup.mock.calls).toEqual([["2023-01-01", "2023-01-01"], ["2023-01-01", "2023-01-01"], ["2023-02-02", "2023-02-02"]]);
  expect(text()).toContain("Will import");
  expect(text()).not.toContain("Retry duplicate check");
  expect(api.importBatch).not.toHaveBeenCalled();
});
