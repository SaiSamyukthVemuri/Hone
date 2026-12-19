// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { memoryApi } from "@/preview/financials/memory-api";
import { syntheticStudio } from "@/preview/financials/synthetic";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;
const logs: string[] = [];

function mount(multi = false, taxKnown = false) {
  const { data, visits } = syntheticStudio({ multi, taxKnown });
  const expenses: { current: readonly PracticeExpense[] } = { current: data.expenses };
  const api = memoryApi(data, visits, () => expenses.current, (s) => logs.push(s));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(PracticeFinanceApp, { data, api })));
  return { data, api };
}
const text = () => host!.textContent ?? "";
const button = (label: string) => [...host!.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); }); };
function setValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
}
const labelled = (label: string) => {
  const l = [...host!.querySelectorAll("label")].find((x) => x.textContent?.includes(label))!;
  return l.querySelector("input,select,textarea") as HTMLInputElement;
};

afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; logs.length = 0; });

describe("Books, mounted with the synthetic Toronto studio", () => {
  it("opens on Overview with this month's money in, spending and estimated profit", () => {
    mount();
    expect(text()).toContain("Money in, after refunds");
    expect(text()).toContain("Estimated profit");
    expect(text()).toContain("still includes any HST");
    expect(host!.querySelector('svg[role="img"]')).not.toBeNull();
  });

  it("changes the period and shows the profit and loss month by month with last year's column hidden when there is none", async () => {
    mount();
    setValue(host!.querySelector("#pf-period") as HTMLSelectElement, "this-quarter");
    await click(button("Profit and loss"));
    expect(text()).toContain("Net revenue");
    expect(text()).toContain("Estimated operating profit");
    expect(text()).toContain("Oct 2026");
    expect(text()).toContain("Equipment bought");
    expect(text()).not.toContain("Same period last year");
  });

  it("adds an expense, warns about a duplicate, and saves on Save anyway", async () => {
    mount();
    await click(button("Expenses"));
    const before = Number(/(\d+) expenses?,/.exec(text())![1]);
    await click(button("Add expense"));
    setValue(labelled("Paid to"), "Sanis Health");
    setValue(labelled("Total paid"), "96.05");
    setValue(labelled("HST on the receipt"), "11.05");
    await act(async () => { (host!.querySelector('form[aria-label="Add expense"]') as HTMLFormElement).requestSubmit(); });
    expect(text()).toContain("Expense saved.");
    expect(Number(/(\d+) expenses?,/.exec(text())![1])).toBe(before + 1);
    await click(button("Add expense"));
    setValue(labelled("Paid to"), "Sanis Health");
    setValue(labelled("Total paid"), "96.05");
    await act(async () => { (host!.querySelector('form[aria-label="Add expense"]') as HTMLFormElement).requestSubmit(); });
    expect(text()).toContain("This looks like the $96.05 Sanis Health expense");
    await click(button("Save anyway"));
    expect(Number(/(\d+) expenses?,/.exec(text())![1])).toBe(before + 2);
  });

  it("shows field errors instead of saving bad money", async () => {
    mount();
    await click(button("Expenses"));
    await click(button("Add expense"));
    setValue(labelled("Total paid"), "abc");
    expect(labelled("Total paid").value).toBe("");
    await act(async () => { (host!.querySelector('form[aria-label="Add expense"]') as HTMLFormElement).requestSubmit(); });
    expect(text()).toContain("Enter the total you paid");
  });

  it("reads a synthetic receipt into the form for review and never saves on its own", async () => {
    mount();
    await click(button("Expenses"));
    await click(button("Add expense"));
    const input = host!.querySelector('input[aria-label="Receipt file"]') as HTMLInputElement;
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const png = Object.assign(new File([bytes], "receipt.png", { type: "image/png" }), { arrayBuffer: async () => bytes.buffer });
    Object.defineProperty(input, "files", { value: [png] });
    URL.createObjectURL = vi.fn(() => "blob:demo");
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await new Promise((r) => setTimeout(r, 800)); });
    expect(text()).toContain("Check each highlighted field");
    expect(labelled("Paid to").value).toBe("Sanis Health Inc.");
    expect(labelled("Total paid").value).toBe("96.05");
    expect(logs.some((l) => l.includes("expense saved"))).toBe(false);
  });

  it("removes an expense through the confirm dialog", async () => {
    mount();
    await click(button("Expenses"));
    const before = Number(/(\d+) expenses?,/.exec(text())![1]);
    await click([...host!.querySelectorAll("button")].find((b) => b.textContent === "Remove")!);
    await click(button("Remove expense"));
    expect(Number(/(\d+) expenses?,/.exec(text())![1])).toBe(before - 1);
  });

  it("shows money in by practitioner only for a multi-practitioner studio, and separated tax when Hone reports it", async () => {
    mount(true, true);
    expect(text()).toContain("Money in by practitioner");
    expect(text()).toContain("Jordan");
    expect(text()).not.toContain("still includes any HST");
    await click(button("Profit and loss"));
    expect(text()).toContain("HST collected");
  });

  it("prepares the accountant export", async () => {
    mount();
    URL.createObjectURL = vi.fn(() => "blob:zip");
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await click(button("Export for accountant"));
    expect(text()).toContain("No treatment notes, photos or health details");
    await act(async () => { button("Export for accountant").click(); await new Promise((r) => setTimeout(r, 50)); });
    const exportButtons = [...host!.querySelectorAll("button")].filter((b) => b.textContent?.includes("Export for accountant"));
    await act(async () => { exportButtons[exportButtons.length - 1]!.click(); await new Promise((r) => setTimeout(r, 300)); });
    expect(clicked).toHaveBeenCalled();
    expect(text()).toContain("Your export is downloading.");
  });
});
