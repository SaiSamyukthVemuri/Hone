// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import { memoryApi } from "@/preview/financials/memory-api";
import { syntheticStudio } from "@/preview/financials/synthetic";

function mount(withBatch = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { data, visits } = syntheticStudio({ multi: false, taxKnown: false });
  const api = memoryApi(data, visits, { expenses: () => data.expenses, categories: () => data.categories, income: () => data.income }, vi.fn());
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  act(() => root.render(createElement(PracticeFinanceApp, {
    data: withBatch ? { ...data, importBatches: [{ id: "prior", createdAt: "2023-01-03T00:00:00Z", source: "Prior CSV", expenseCount: 1, incomeCount: 0, reversedAt: null }] } : data,
    api,
  })));
  const text = () => host.textContent ?? "";
  const button = (label: string, selector = "button") => [...host.querySelectorAll<HTMLButtonElement>(selector)].find((b) => b.textContent?.trim().startsWith(label))!;
  const click = async (control: HTMLButtonElement) => act(async () => control.click());
  const tab = (label: string) => click(button(label, 'nav[aria-label="Books sections"] button'));
  const section = (label: string) => click(button(label, '[aria-label="Expenses sections"] button'));
  return { api, host, text, button, click, tab, section };
}

it("retries a failed duplicate read in place and ignores a stale response after replacing the file", async () => {
  const { api, host, text, click, button, tab, section } = mount();
  let release!: () => void;
  const lookup = vi.fn().mockRejectedValueOnce(new Error("internal detail"))
    .mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(null); }))
    .mockResolvedValueOnce({ expenses: [], income: [] });
  api.importHistory = lookup;
  api.importBatch = vi.fn();
  await tab("Expenses");
  await section("Import from Notion");
  const input = host.querySelector('input[type="file"][accept*="csv"]') as HTMLInputElement;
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

it.each(["loaded", "retry", "failure"])("rechecks the same preview after undo and rejects old history (%s)", async (mode) => {
  const { api, host, text, click, button, tab, section } = mount(true);
  const old = { expenses: [{ incurredOn: "2023-01-01", totalCents: 1200, vendor: "Example", categoryKey: "ppe", receiptReference: null, voidedAt: null }], income: [] };
  const lookup = vi.fn();
  let deliverOld!: () => void;
  if (mode === "retry") {
    lookup.mockResolvedValueOnce(null).mockImplementationOnce(() => new Promise(resolve => { deliverOld = () => resolve(old); }));
  } else lookup.mockResolvedValueOnce(old);
  if (mode === "failure") lookup.mockResolvedValueOnce(null);
  api.importHistory = lookup.mockResolvedValue({ expenses: [], income: [] });
  api.reverseBatch = vi.fn().mockResolvedValue({ ok: true });
  api.importBatch = vi.fn().mockResolvedValue({ ok: false, message: "Paused" });
  await tab("Expenses");
  await section("Import from Notion");
  const input = host.querySelector('input[type="file"][accept*="csv"]')!;
  const csv = "Date,Amount,Category,Vendor\n2023-01-01,12,Supplies & Equipment,Example\n2023-01-02,34,Supplies & Equipment,Another";
  Object.defineProperty(input, "files", { value: [Object.assign(new File([csv], "books.csv"), { text: async () => csv })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  if (mode === "retry") await click(button("Retry duplicate check"));
  else expect(text()).toContain("Import 1 rows");
  await click(button("Undo import"));
  await click([...host.querySelectorAll("button")].filter(b => b.textContent === "Undo import").at(-1)!);
  expect(api.reverseBatch).toHaveBeenCalledExactlyOnceWith("prior");
  if (mode === "retry") await act(async () => deliverOld());
  if (mode === "failure") {
    expect(text()).toContain("Retry duplicate check");
    expect(text()).not.toContain("Import 1 rows");
    await click(button("Retry duplicate check"));
  }
  expect(lookup).toHaveBeenLastCalledWith("2023-01-01", "2023-01-02");
  expect(text()).toContain("Import 2 rows");
  expect(api.importBatch).not.toHaveBeenCalled();
  await click(button("Import 2 rows"));
  expect(vi.mocked(api.importBatch).mock.calls[0]![0].expenses).toHaveLength(2);
});
