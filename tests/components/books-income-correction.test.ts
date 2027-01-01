// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import { incomeForPeriod, type ExternalIncome } from "@/lib/practice-finance/income";
import { memoryApi } from "@/preview/financials/memory-api";
import { syntheticStudio } from "@/preview/financials/synthetic";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const entry: ExternalIncome = {
  id: "original", categoryKey: "retail", receivedOn: "2026-01-20", amountCents: 12345, taxCents: 100,
  currency: "CAD", description: "Test sale", voidedAt: null, importBatchId: "import",
};

const click = (button: HTMLButtonElement) => act(async () => button.click());
const button = (text: string) => [...document.querySelectorAll("button")].find(b => b.textContent === text)!;
const field = (text: string) => [...document.querySelectorAll("label")].find(l => l.textContent?.includes(text))!.querySelector("input")!;
function change(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function open(item = entry) {
  const { data, visits } = syntheticStudio({ multi: false, taxKnown: false });
  const api = memoryApi(data, visits, { categories: () => data.categories, expenses: () => data.expenses, income: () => [item] }, vi.fn());
  const save = vi.spyOn(api, "saveIncome");
  const remove = vi.spyOn(api, "voidIncome");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => { act(() => root.unmount()); host.remove(); });
  act(() => root.render(createElement(PracticeFinanceApp, { data: { ...data, income: [item] }, api, initialTab: "expenses" })));
  await click(button("Income outside Hone"));
  return { save, remove };
}

it("cancelling restores the unfinished new entry, including its request, without changing the saved row", async () => {
  const { save, remove } = await open();
  change(field("Amount received"), "300");
  save.mockRejectedValueOnce(new Error("lost"));
  await click(button("Save income"));
  await click(button("Edit"));
  expect(field("Amount received").value).toBe("123.45");
  change(field("Amount received"), "200");
  await click(button("Cancel"));
  expect(field("Amount received").value).toBe("300");
  expect(document.body.textContent).toContain("$123.45");
  expect(save).toHaveBeenCalledTimes(1);
  expect(remove).not.toHaveBeenCalled();
  await click(button("Save income"));
  expect(save.mock.calls[0]![0]).toEqual(save.mock.calls[1]![0]);
});

it("retries the same correction and counts just the corrected amount in its new period", async () => {
  const { save, remove } = await open();
  await click(button("Edit"));
  change(field("Amount received"), "200.00");
  change(field("Date received"), "2026-02-01");
  save.mockRejectedValueOnce(new Error("lost"));
  await click(button("Save changes"));
  expect(field("Amount received").value).toBe("200.00");
  expect(document.body.textContent).toContain("$123.45");
  await click(button("Save changes"));
  expect(save.mock.calls[0]![0]).toEqual(save.mock.calls[1]![0]);
  expect(remove).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("$123.45");
  expect(document.body.textContent?.match(/\$200\.00/g)).toHaveLength(1);
  expect(document.body.textContent).toContain("Income updated.");
  const result = await save.mock.results[1]!.value;
  expect(result.income.importBatchId).toBe("import");
  expect(incomeForPeriod([result.income], "2026-01-01", "2026-01-31", "CAD").grossCents).toBe(0);
  expect(incomeForPeriod([result.income], "2026-02-01", "2026-02-28", "CAD").grossCents).toBe(20000);
});

it("preserves foreign refund signs, tax, category and original amount when only the description changes", async () => {
  const refund = { ...entry, amountCents: -12345, taxCents: -100, originalCurrency: "USD", originalAmountCents: -9100 };
  const { save } = await open(refund);
  await click(button("Edit"));
  expect(field("This is a refund").checked).toBe(true);
  change(field("Description"), "Refund");
  await click(button("Save changes"));
  const { id, ...expected } = refund;
  const result = await save.mock.results[0]!.value;
  expect(result.income).toMatchObject({ ...expected, description: "Refund" });
  expect(result.income.id).not.toBe(id);
});
