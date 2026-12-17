// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ result: { ok: true } as { ok: true } | { ok: false; error: string }, posted: [] as Array<Record<string, string>> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/(app)/settings/payments/tax-actions", () => ({
  createStudioTaxAction: vi.fn(),
  endStudioTaxAction: vi.fn(),
  withdrawStudioTaxAction: vi.fn(),
  setServiceTaxAction: vi.fn(),
  disableTaxCollectionAction: vi.fn(),
  confirmTaxCollectionAction: vi.fn(),
  changeStudioTaxRateAction: async (data: FormData) => {
    h.posted.push(Object.fromEntries([...data.entries()].map(([k, v]) => [k, String(v)])));
    return h.result;
  },
}));

import { TaxesCard } from "@/app/(app)/settings/payments/TaxesCard";

let root: Root | null = null;
let host: HTMLElement | null = null;
const ROWS = [
  { id: "t-hst", label: "HST", rate: "13%", starts: null, withdrawable: false },
  { id: "future", label: "PST", rate: "7%", starts: "Starts Jan 1, 2027", withdrawable: true },
];

function mount() {
  act(() => root!.render(createElement(TaxesCard, { rows: ROWS, services: [] })));
}
const button = (text: string) => [...host!.querySelectorAll("button")].find((b) => b.textContent === text);

beforeEach(() => {
  h.result = { ok: true };
  h.posted = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  root = null;
  host = null;
});

describe("Change rate (D-4: a rate change keeps older visits on the older rate)", () => {
  it("is offered for a rate that has started, and not for one that can still be withdrawn", () => {
    mount();
    const changes = [...host!.querySelectorAll("button")].filter((b) => b.textContent === "Change rate");
    expect(changes).toHaveLength(1);
    expect(changes[0].closest("li")?.textContent).toContain("HST");
  });
  it("sends the tax, the new rate, its start date and the confirmation", async () => {
    mount();
    await act(async () => button("Change rate")!.click());
    const form = host!.querySelector<HTMLFormElement>('[data-testid="change-tax-rate-form"]')!;
    expect(form.textContent).toContain("Visits before the start date keep the current rate.");
    form.querySelector<HTMLInputElement>('input[name="rate"]')!.value = "15";
    form.querySelector<HTMLInputElement>('input[name="effective_from"]')!.value = "2027-01-01";
    form.querySelector<HTMLInputElement>('input[name="rate_confirmed"]')!.checked = true;
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(h.posted).toEqual([{ studio_tax_id: "t-hst", rate: "15", effective_from: "2027-01-01", rate_confirmed: "on" }]);
  });
  it("shows the server's refusal", async () => {
    h.result = { ok: false, error: "The new rate must start after the current rate started." };
    mount();
    await act(async () => button("Change rate")!.click());
    const form = host!.querySelector<HTMLFormElement>('[data-testid="change-tax-rate-form"]')!;
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(host!.querySelector('[role="alert"]')?.textContent).toBe("The new rate must start after the current rate started.");
  });
});
