// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { ExpensesPanel } from "@/components/practice-finance/expenses-panel";
import { DEFAULT_CATEGORIES } from "@/lib/practice-finance/categories";
import { NO_STRIPE_FEES } from "@/lib/practice-finance/stripe-fees";
import { memoryApi } from "@/preview/financials/memory-api";
import { syntheticStudio } from "@/preview/financials/synthetic";
import { expense } from "@/tests/lib/practice-finance/fixtures";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = ComponentProps<typeof ExpensesPanel>;

function mount(expenses: Props["expenses"]) {
  const { data, visits } = syntheticStudio({ multi: false, taxKnown: false });
  const api = memoryApi(data, visits, {
    expenses: () => expenses, categories: () => DEFAULT_CATEGORIES, income: () => [],
  }, vi.fn());
  const props: Props = {
    expenses, api, categories: DEFAULT_CATEGORIES, currency: "CAD", start: "2026-01-01", end: "2026-12-31",
    recurring: [], inbox: [], onEdit: vi.fn(), onChange: vi.fn(), onUseReceipt: vi.fn(), onDiscarded: vi.fn(),
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (next: Props) => act(() => root.render(createElement(ExpensesPanel, next)));
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
  });
  render(props);
  return { props, render };
}

const checkbox = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label^="Select ${name} on"]`)!;
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === label)!;
const click = async (control: HTMLElement) => act(async () => control.click());

function search(value: string) {
  const input = document.querySelector<HTMLInputElement>("#pf-search")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  act(() => { input.dispatchEvent(new Event("input", { bubbles: true })); });
}

it("uses the current category and studio currency even when the expense is unchanged", () => {
  const item = expense({ vendor: null });
  const { props, render } = mount([item]);
  expect(checkbox("Probes and needles").closest("li")!.textContent).toContain("$113.00");
  const categories = DEFAULT_CATEGORIES.map((c) => c.key === "probes" ? { ...c, label: "Needles" } : c);
  render({ ...props, categories });
  expect(checkbox("Needles")?.closest("li")?.textContent).toContain("Needles");
  render({ ...props, categories, currency: "USD" });
  expect(checkbox("Needles").closest("li")!.textContent).toContain("CA$113.00");
  search("probes");
  expect(document.body.textContent).toContain("No expenses match");
  search("needles");
  expect(checkbox("Needles")).toBeTruthy();
});

it("edits with the latest handler and keeps the selected ID when an expense is replaced", async () => {
  const item = expense({ vendor: "Paper" });
  const { props, render } = mount([item]);
  await click(checkbox("Paper"));
  const onEdit = vi.fn();
  render({ ...props, onEdit });
  await click(checkbox("Paper").closest("li")!.querySelector("button")!);
  expect(props.onEdit).not.toHaveBeenCalled();
  expect(onEdit).toHaveBeenCalledWith(item);

  const revised = {
    ...item, vendor: "Stationery", totalCents: 5000, taxCents: 0, receiptId: "kept",
    recurringTemplateId: "monthly", businessUsePercent: 60,
  };
  render({ ...props, onEdit, expenses: [revised] });
  const box = checkbox("Stationery");
  expect(box.checked).toBe(true);
  const row = box.closest("li")!;
  for (const value of ["$50.00", "repeats", "60% business", "receipt kept"]) expect(row.textContent).toContain(value);
  await click(row.querySelector("button")!);
  expect(onEdit).toHaveBeenLastCalledWith(revised);
  const annotated = { ...revised, notes: "Updated invoice" };
  render({ ...props, onEdit, expenses: [annotated] });
  await click(checkbox("Stationery").closest("li")!.querySelector("button")!);
  expect(onEdit).toHaveBeenLastCalledWith(annotated);

  const remove = vi.spyOn(props.api, "voidExpense");
  await click(button("Remove"));
  expect(remove).not.toHaveBeenCalled();
  await click(button("Remove expense"));
  expect(remove).toHaveBeenCalledWith(item.id);
  expect(props.onChange).toHaveBeenCalledWith({ voided: item.id });
});

it("keeps hidden selections through a failed move and clears them after a successful retry", async () => {
  const plain = expense({ vendor: "Paper" });
  const split = expense({
    vendor: "Mixed", taxCents: 0,
    lines: [
      { categoryKey: "probes", amountCents: 10000, taxCents: 0 },
      { categoryKey: "admin", amountCents: 1300, taxCents: 0 },
    ],
  });
  const { props } = mount([plain, split]);
  const move = vi.spyOn(props.api, "bulkCategorize").mockResolvedValueOnce({ ok: false, message: "Move failed" });
  await click(checkbox("Paper"));
  search("mixed");
  expect(checkbox("Paper")).toBeNull();
  expect(checkbox("Mixed").closest("li")!.textContent).toContain("Split: Probes and needles, Administration");
  await click(checkbox("Mixed"));
  const category = document.querySelector<HTMLSelectElement>("#pf-bulk")!;
  category.value = "rent";
  act(() => { category.dispatchEvent(new Event("change", { bubbles: true })); });
  await click(button("Apply"));
  expect(move).toHaveBeenCalledWith([plain.id, split.id], "rent");
  expect(props.onChange).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Move failed");
  search("");
  expect(checkbox("Paper").checked).toBe(true);
  expect(checkbox("Mixed").checked).toBe(true);
  await click(button("Apply"));
  expect(move).toHaveBeenCalledTimes(2);
  expect(props.onChange).toHaveBeenCalledWith({ upsert: [{ ...plain, categoryKey: "rent" }] });
  expect(document.body.textContent).toContain("1 split receipt was left as they are.");
  expect(document.querySelectorAll("input:checked")).toHaveLength(0);
  expect(document.querySelector("#pf-bulk")).toBeNull();
});

it("updates the fee exclusion on unchanged selected rows when the reporting range changes", async () => {
  const item = expense({
    vendor: "Processing", incurredOn: "2026-03-03", categoryKey: "processing_fees", stripeFeeOverlap: "same",
  });
  const { props, render } = mount([item]);
  const row = () => checkbox("Processing").closest("li")!;
  const excluded = "already in Stripe's records, not added";
  await click(checkbox("Processing"));
  expect(row().textContent).not.toContain(excluded);

  render({ ...props, stripeFees: { ...NO_STRIPE_FEES, from: "2026-03-01" } });
  expect(row().textContent).toContain(excluded);
  expect(checkbox("Processing").checked).toBe(true);

  render({ ...props, stripeFees: { ...NO_STRIPE_FEES, from: "2026-04-01" } });
  expect(row().textContent).not.toContain(excluded);
  expect(checkbox("Processing").checked).toBe(true);
});
