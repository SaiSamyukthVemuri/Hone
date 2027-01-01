// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PracticeFinanceApi } from "@/components/practice-finance/api";
import { ExpenseForm } from "@/components/practice-finance/expense-form";
import { readReceipt } from "@/lib/document-review/receipt";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/practice-finance/categories";
import { expense } from "../../lib/practice-finance/fixtures";

let approved: Record<string, string>;
vi.mock("@/components/document-review/DocumentReview", () => ({
  DocumentReview: ({ kind, onApply }: { kind: string; onApply: (values: Record<string, string>) => void }) =>
    createElement("button", { type: "button", id: "apply", onClick: () => onApply(approved) }, kind),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const saveExpense = vi.fn(async () => ({ ok: true, expense: expense() }));
const uploadReceipt = vi.fn();
function render(props: Partial<ComponentProps<typeof ExpenseForm>> = {}) {
  act(() => root.render(createElement(ExpenseForm, {
    api: { saveExpense, uploadReceipt } as unknown as PracticeFinanceApi, currency: "CAD", taxLabel: "Tax",
    todayLocal: "2026-11-10", existing: [], editing: null, readingEnabled: false,
    onSaved: vi.fn(), onCancel: vi.fn(), onOpenExisting: vi.fn(), categories: DEFAULT_EXPENSE_CATEGORIES,
    onCategories: vi.fn(), ...props,
  })));
}
function apply() {
  act(() => host.querySelector<HTMLButtonElement>("#apply")!.click());
}

function entries() {
  const [total, tax] = host.querySelectorAll<HTMLInputElement>('input[placeholder="0.00"]');
  return {
    vendor: host.querySelector<HTMLInputElement>('input[placeholder*="Dectro"]')!.value,
    date: host.querySelector<HTMLInputElement>('input[type="date"]')!.value,
    total: total!.value,
    tax: tax!.value,
  };
}

function enter(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_HONE_DOCUMENT_REVIEW", "1");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const receipt = readReceipt("Vendor: Dectro\nDate: 2026-01-12\nSubtotal: 40.00\nHST: 5.20\nTotal: CAD 45.20");
  approved = Object.fromEntries(receipt.fields.map(field => [field.key, field.value]));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Local review in Books", () => {
  it("does not show an unapproved scan or offer to scan over an existing receipt", () => {
    vi.stubEnv("NEXT_PUBLIC_HONE_DOCUMENT_REVIEW", "0");
    render();
    expect(host.querySelector("#apply")).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_HONE_DOCUMENT_REVIEW", "1");
    render({ initialReceipt: { id: "a", label: "Existing receipt" } });
    expect(host.querySelector("#apply")).toBeNull();
    render({ editing: expense() });
    expect(host.querySelector("#apply")).toBeNull();
  });

  it("only applies confirmed expense fields and leaves Save and attachment separate", async () => {
    approved.receiptId = "different";
    approved.categoryKey = "other";
    render();
    expect(entries()).toEqual({ vendor: "", date: "2026-11-10", total: "", tax: "" });
    expect(host.querySelector("#apply")?.closest("form")).toBeNull();
    apply();
    expect(entries()).toEqual({ vendor: "Dectro", date: "2026-01-12", total: "45.20", tax: "5.20" });
    expect(uploadReceipt).not.toHaveBeenCalled();
    expect(saveExpense).not.toHaveBeenCalled();
    await act(async () => { host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(); });
    expect(saveExpense).toHaveBeenCalledWith(expect.objectContaining({
      form: expect.objectContaining({ categoryKey: "supplies", total: "45.20", tax: "5.20", receiptId: null }),
    }));
  });

  it("keeps prior edits, including a corrected date and money", () => {
    render();
    enter('input[placeholder*="Dectro"]', "Updated vendor");
    enter('input[type="date"]', "2026-08-02");
    enter('input[placeholder="0.00"]', "46.50");
    apply();
    expect(entries()).toEqual({ vendor: "Updated vendor", date: "2026-08-02", total: "46.50", tax: "" });
  });

  it.each(["USD", ""])("preserves the studio currency when the review currency is %j", currency => {
    approved.currency = currency;
    render();
    apply();
    expect(entries()).toEqual({ vendor: "Dectro", date: "2026-01-12", total: "", tax: "" });
  });

  it("rejects invalid amounts and dates, including an invalid correction", () => {
    approved.total = "5,900";
    approved.date = "2026-02-30";
    render();
    apply();
    expect(entries()).toEqual({ vendor: "Dectro", date: "2026-11-10", total: "", tax: "" });
  });

  it("does not silently drop an invalid tax correction and fill only the total", () => {
    approved.tax = "45.21";
    render();
    apply();
    expect(entries()).toEqual({ vendor: "Dectro", date: "2026-01-12", total: "", tax: "" });
    expect(host.textContent).toContain("Check the tax and total");
  });

  it("keeps duplicate detection on explicit save", async () => {
    render({ existing: [expense({ incurredOn: "2026-01-12", totalCents: 4520, taxCents: 520, categoryKey: "supplies" })] });
    apply();
    await act(async () => { host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(); });
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(saveExpense).not.toHaveBeenCalled();
  });
});
