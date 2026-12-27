// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { PracticeFinanceApi } from "@/components/practice-finance/api";
import { CurrencyReconcile } from "@/components/practice-finance/currency-panel";
import { checkCurrency, type CurrencyCheck } from "@/lib/practice-finance/currency";
import { memoryApi } from "@/preview/financials/memory-api";
import { syntheticStudio } from "@/preview/financials/synthetic";

const { data, visits } = syntheticStudio({ multi: false, taxKnown: false });
const expenses = data.expenses.slice(0, 2).map((e) => ({ ...e, currency: "USD" }));
const api = memoryApi(data, visits, { expenses: () => expenses, categories: () => data.categories, income: () => data.income }, vi.fn());
const reconcileCurrency = vi.fn<PracticeFinanceApi["reconcileCurrency"]>();
const props = { api: { ...api, reconcileCurrency }, onExpense: vi.fn(), onIncome: vi.fn(), onRecurring: vi.fn(), onGoBudgets: vi.fn() };
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function render(check: CurrencyCheck) {
  act(() => root.render(createElement(CurrencyReconcile, { ...props, check })));
}

const row = (index: number) => host.querySelectorAll("li")[index]!;
const input = (index: number) => row(index).querySelector("input")!;
const button = (index: number) => row(index).querySelector("button")!;

function enter(index: number, amount: string) {
  const field = input(index);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, amount);
  act(() => { field.dispatchEvent(new Event("input", { bubbles: true })); });
}

it("keeps edits and a refusal with their expense when a fresh check reorders rows", async () => {
  const pending = Promise.withResolvers<{ ok: false; message: string }>();
  reconcileCurrency.mockReturnValueOnce(pending.promise).mockImplementationOnce(api.reconcileCurrency);
  render(checkCurrency({ currency: "CAD", expenses, income: [] }));
  enter(0, "10.00");
  await act(async () => button(0).click());
  expect(button(0).disabled).toBe(true);
  expect(button(1).disabled).toBe(false);
  enter(0, "10.01");
  enter(1, "7.20");
  render(checkCurrency({ currency: "CAD", expenses: [...expenses].reverse(), income: [] }));
  expect(button(1).disabled).toBe(true);
  await act(async () => pending.resolve({ ok: false, message: "Try again" }));
  expect(input(0).value).toBe("7.20");
  expect(input(0).hasAttribute("aria-invalid")).toBe(false);
  expect(input(1).value).toBe("10.01");
  expect(row(1).querySelector('[role="alert"]')?.textContent).toBe("Try again");
  enter(1, "10.02");
  await act(async () => button(1).click());
  expect(reconcileCurrency.mock.calls).toEqual([
    [{ kind: "expense", id: expenses[0]!.id, amount: "10.00" }],
    [{ kind: "expense", id: expenses[0]!.id, amount: "10.02" }],
  ]);
  expect(props.onExpense).toHaveBeenCalledWith(expect.objectContaining({ id: expenses[0]!.id, totalCents: 1002 }));
});

it("uses the submitted amount for a repeating expense even after a later edit", async () => {
  const pending = Promise.withResolvers<{ ok: true }>();
  reconcileCurrency.mockReturnValueOnce(pending.promise);
  const schedule = data.recurring[0]!;
  render(checkCurrency({ currency: "USD", expenses: [], income: [], recurring: [schedule], budgets: data.budgets }));
  enter(0, "12.30");
  await act(async () => button(0).click());
  enter(0, "12.34");
  await act(async () => pending.resolve({ ok: true }));
  expect(props.onRecurring).toHaveBeenCalledWith(schedule.id, "12.30");
  expect(input(0).value).toBe("12.34");
  await act(async () => button(1).click());
  expect(props.onGoBudgets).toHaveBeenCalledTimes(1);
  expect(reconcileCurrency.mock.calls).toEqual([[{ kind: "recurring", id: schedule.id, amount: "12.30" }]]);
});
