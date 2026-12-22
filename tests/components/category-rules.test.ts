// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PracticeFinanceApi } from "@/components/practice-finance/api";
import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { memoryApi } from "@/preview/financials/memory-api";
import { syntheticStudio } from "@/preview/financials/synthetic";
import { syntheticReads } from "@/preview/financials/synthetic-overview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
const text = (el: ParentNode | null = host) => (el as HTMLElement | null)?.textContent ?? "";
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const click = async (el: Element | undefined | null) => { if (!el) throw new Error("nothing to click"); await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const dialog = () => host!.querySelector('[role="dialog"]') as HTMLElement;
const inside = (scope: ParentNode, label: string) => [...scope.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
const field = (scope: ParentNode, label: string) => [...scope.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))!.querySelector("input,select") as HTMLInputElement;
function type(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
}
const submit = async (form: Element) => { await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await settle(); };

async function mount(tweak?: (api: PracticeFinanceApi) => void) {
  const { data, visits } = syntheticStudio({ multi: false, taxKnown: false });
  const expenses: { current: readonly PracticeExpense[] } = { current: data.expenses };
  const api = memoryApi(data, visits, { expenses: () => expenses.current, categories: () => data.categories, income: () => data.income }, () => undefined);
  tweak?.(api);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(PracticeFinanceApp, { data, api, reads: syntheticReads(data, visits, false).reads, initialTab: "expenses" })); });
  await settle();
  return { data, visits, api };
}
const openRules = async () => { await click(inside(host!, "Add a rule") ?? inside(host!, "Open rules")); };
async function addRule(vendor: string, category: string, match = "is") {
  const form = dialog().querySelector('form[aria-label="New rule"]')!;
  type(field(form, "Paid to"), vendor);
  type(field(form, "Match"), match);
  type(field(form, "File under"), category);
  return form;
}
const amazon = (data: { expenses: readonly PracticeExpense[] }) => data.expenses.filter((e) => e.vendor === "Amazon");

afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

describe("category rules in Books", () => {
  it("saves a rule, shows the expenses first, moves the chosen ones and undoes it", async () => {
    const { data, api } = await mount();
    const apply = vi.spyOn(api.rules, "apply");
    await openRules();
    expect(text(dialog())).toContain("No rules yet.");
    const total = amazon(data).length;
    const form = await addRule("amazon", "disposables");
    expect(text(form)).toContain(`Matches Amazon. ${total} expenses would move.`);
    await submit(form);
    expect(apply).not.toHaveBeenCalled();
    expect(text(dialog())).toContain("Nothing has moved yet.");
    expect(text(dialog())).toContain(`${total} of ${total} selected`);
    expect(text(dialog())).toContain("Amounts, tax and dates stay the same.");
    await click(dialog().querySelector('input[type="checkbox"]'));
    await click(inside(dialog(), `Move ${total - 1} expenses`));
    expect(apply.mock.calls[0]![0]).toHaveLength(total - 1);
    expect(text(dialog())).toContain(`Moved ${total - 1} expenses.`);
    expect(text(dialog())).toContain(`${total - 1} to Disposable supplies`);
    await click(inside(dialog(), "Undo"));
    expect(text(dialog())).toContain(`Put ${total - 1} expenses back.`);
    expect(text(dialog())).toContain("Undone");
    expect(text(host)).toContain(`${total} expenses can move`);
  });

  it("explains a rule that can't be saved and keeps what was typed", async () => {
    await mount();
    await openRules();
    const form = await addRule("co", "rent", "contains");
    await submit(form);
    expect(text(form.querySelector('[role="alert"]'))).toContain("at least 3 letters");
    expect(field(form, "Paid to").value).toBe("co");
  });

  it("suggests a rule after the owner moves two expenses, and only then", async () => {
    await mount();
    expect(text(host)).not.toContain("suggestion");
    type(host!.querySelector("#pf-period") as HTMLSelectElement, "this-year");
    for (const box of [...host!.querySelectorAll('input[aria-label^="Select Amazon"]')].slice(0, 2)) await click(box);
    type(host!.querySelector("#pf-bulk") as HTMLSelectElement, "disposables");
    await click(inside(host!, "Apply"));
    await click(inside(host!, "Open rules") ?? inside(host!, "Add a rule"));
    expect(text(dialog())).toContain("You filed 2 Amazon expenses under Disposable supplies.");
    await click(inside(dialog(), "Make a rule for Amazon"));
    expect(text(dialog())).toContain("Check before moving");
  });

  it("starts an expense the owner filed by hand unselected", async () => {
    const { data, visits, api } = await mount();
    const mine = amazon(data).at(-1)!;
    await api.bulkCategorize([mine.id], "decor");
    await api.rules.save({ match: "is", vendor: "Amazon", categoryKey: "disposables" });
    const book = await api.rules.load();
    expect(book.ok && Object.entries(book.book.filed).filter(([, f]) => f.by !== "other")).toEqual([[mine.id, { categoryKey: "decor", by: "correction" }]]);
    act(() => root!.unmount());
    root = createRoot(host!);
    const current = data.expenses.map((e) => (e.id === mine.id ? { ...e, categoryKey: "decor" } : e));
    await act(async () => { root!.render(createElement(PracticeFinanceApp, { data: { ...data, expenses: current }, api, reads: syntheticReads(data, visits, false).reads, initialTab: "expenses" })); });
    await settle();
    await openRules();
    await click(inside(dialog(), `Preview ${amazon(data).length} expenses for Amazon`));
    expect(text(dialog())).toContain("You chose Studio Decor");
    expect(text(dialog())).toContain(`${amazon(data).length - 1} of ${amazon(data).length} selected`);
  });

  it("never offers a new expense the owner has just filed against the rule", async () => {
    const { data, api } = await mount();
    await api.rules.save({ match: "is", vendor: "Dectro Lamps", categoryKey: "probes" });
    await openRules();
    await click(inside(dialog(), "Close"));
    expect(text(host)).toContain("1 rule, nothing to update.");
    await click(inside(host!, "Add expense"));
    const form = host!.querySelector('form[aria-label="Add expense"]')!;
    type(field(form, "Paid to"), "Dectro Lamps");
    type(field(form, "Category"), "decor");
    type(field(form, "Total paid"), "40.00");
    await submit(form);
    expect(text(host)).toContain("Dectro Lamps");
    expect(text(host)).toContain("1 rule, nothing to update.");
    await click(inside(host!, "Open rules"));
    await click(inside(dialog(), "Preview 1 expense for Dectro Lamps"));
    expect(text(dialog())).toContain("0 of 1 selected");
    expect(text(dialog())).toContain("You chose Studio Decor");
    expect(data.expenses.some((e) => e.vendor === "Dectro Lamps")).toBe(false);
  });

  it("doesn't claim an expense changed when an interrupted move never reached it", async () => {
    await mount((api) => {
      const { apply, undo } = api.rules;
      api.rules.apply = async (changes) => { const r = await apply(changes.slice(0, 1)); return r.ok ? { ...r, leftAlone: changes.length - 1, complete: false } : r; };
      api.rules.undo = async (id) => { const r = await undo(id); return r.ok ? { ...r, leftAlone: 1 } : r; };
    });
    await openRules();
    await submit(await addRule("Amazon", "disposables"));
    await click([...dialog().querySelectorAll("button")].find((b) => b.textContent?.startsWith("Move ")));
    expect(text(dialog())).toContain("Stopped after 1 expense.");
    await click(inside(dialog(), "Undo"));
    expect(text(dialog())).toContain("Put 1 expense back.");
    expect(text(dialog())).toContain("1 expense was left as it is. It was already in its old category, or was changed since.");
    expect(text(dialog())).not.toContain("changed again");
  });

  it("warns when a move changes profit figures", async () => {
    await mount();
    await openRules();
    await submit(await addRule("Amazon", "machines"));
    expect(text(dialog())).toContain("so your profit figures will change");
  });

  it("puts a removed rule back", async () => {
    const { api } = await mount();
    await api.rules.save({ match: "is", vendor: "Stripe", categoryKey: "processing_fees" });
    await openRules();
    await click(inside(dialog(), "Remove rule for Stripe"));
    expect(text(dialog())).toContain("Expenses keep the category they have.");
    expect(text(dialog())).toContain("No rules yet.");
    await click(inside(dialog(), "Put it back"));
    expect(inside(dialog(), "Remove rule for Stripe")).toBeTruthy();
  });

  it("says when rules can't be read, and a retry recovers", async () => {
    let broken = true;
    await mount((api) => { const load = api.rules.load; (api.rules as { load: typeof load }).load = async () => (broken ? { ok: false, message: "Try again." } : load()); });
    expect(text(host)).toContain("Your rules couldn't be read.");
    expect(text(host)).not.toContain("nothing to update");
    await click(inside(host!, "Open rules"));
    broken = false;
    await click(inside(dialog(), "Try again"));
    expect(text(dialog())).toContain("No rules yet.");
  });

  it("says a lost reply is unconfirmed instead of claiming a result", async () => {
    await mount((api) => { api.rules.apply = async () => { throw new Error("network"); }; });
    await openRules();
    await submit(await addRule("Amazon", "disposables"));
    await click([...dialog().querySelectorAll("button")].find((b) => b.textContent?.startsWith("Move ")));
    expect(text(dialog())).toContain("We couldn't confirm the change.");
    expect(text(dialog())).not.toContain("Moved");
  });
});

describe("adding an expense", () => {
  const form = () => host!.querySelector('form[aria-label="Add expense"]')!;
  const category = () => field(form(), "Category");

  it("starts in the rule's category and says why, until the owner chooses another", async () => {
    const { api } = await mount();
    await api.rules.save({ match: "contains", vendor: "Dectro", categoryKey: "probes" });
    const save = vi.spyOn(api, "saveExpense");
    await click(inside(host!, "Add expense"));
    expect(category().value).toBe("supplies");
    type(field(form(), "Paid to"), "Dectro International");
    expect(category().value).toBe("probes");
    expect(text(form())).toContain("Chosen by your rule for Dectro.");
    type(field(form(), "Total paid"), "40.00");
    await submit(form());
    expect(save.mock.calls[0]![0].form.categoryKey).toBe("probes");
  });

  it("never overrides a category the owner picked, and lets go when the name no longer matches", async () => {
    const { api } = await mount();
    await api.rules.save({ match: "is", vendor: "Dectro", categoryKey: "probes" });
    await click(inside(host!, "Add expense"));
    type(field(form(), "Paid to"), "Dectro");
    type(field(form(), "Paid to"), "Dectro Lamps");
    expect(category().value).toBe("supplies");
    type(category(), "decor");
    type(field(form(), "Paid to"), "Dectro");
    expect(category().value).toBe("decor");
    expect(text(form())).not.toContain("Chosen by your rule");
  });
});
