// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  result: { ok: true, saved: { country: "CA", currency: "cad" } } as unknown,
  posted: [] as Array<Record<string, string>>,
  refreshed: 0,
  fail: false,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => { h.refreshed += 1; } }) }));
vi.mock("@/components/settings/unsaved-changes", () => ({ useUnsavedChangesGuard: () => {} }));
vi.mock("@/app/(app)/settings/payments/country-actions", () => ({
  saveStudioCountryAction: async (data: FormData) => {
    h.posted.push(Object.fromEntries([...data.entries()].map(([k, v]) => [k, String(v)])));
    if (h.fail) throw new Error("network");
    return h.result;
  },
}));

import { CountryCurrencyForm } from "@/app/(app)/settings/payments/country/CountryCurrencyForm";
import type { StudioCountryView } from "@/lib/billing/studio-country";

let root: Root | null = null;
let host: HTMLElement | null = null;

function mount(view: StudioCountryView) {
  act(() => root!.render(createElement(CountryCurrencyForm, { view })));
  return host!;
}
async function choose(value: string) {
  const select = host!.querySelector("select")!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function submit() {
  const formEl = host!.querySelector("form")!;
  await act(async () => {
    formEl.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
const button = () => host!.querySelector<HTMLButtonElement>("button[type=submit]")!;

beforeEach(() => {
  h.result = { ok: true, saved: { country: "CA", currency: "cad" } };
  h.posted = [];
  h.refreshed = 0;
  h.fail = false;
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

describe("CountryCurrencyForm", () => {
  it("starts with no country chosen, and the currency follows the choice", async () => {
    mount({ saved: null, hasPrices: false, blocked: null });
    const select = host!.querySelector("select")!;
    expect(select.value).toBe("");
    expect([...select.options].map((o) => [o.value, o.text, o.disabled])).toEqual([
      ["", "Choose a country", true],
      ["CA", "Canada", false],
      ["US", "United States", false],
    ]);
    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe("Save country");
    expect(host!.querySelector("[name=prices_confirmed]")).toBeNull();
    await choose("US");
    expect(host!.textContent).toContain("Clients pay in US dollars (USD).");
    expect(button().disabled).toBe(false);
  });

  it("asks the owner to confirm existing prices in the chosen currency, and posts the choice", async () => {
    h.result = { ok: true, saved: { country: "US", currency: "usd" } };
    mount({ saved: null, hasPrices: true, blocked: null });
    expect(host!.querySelector("[name=prices_confirmed]")).toBeNull();
    await choose("US");
    const box = host!.querySelector<HTMLInputElement>("[name=prices_confirmed]")!;
    expect(box.required).toBe(true);
    expect(box.closest("label")!.textContent).toContain("My existing prices and fees are in US dollars.");
    box.checked = true;
    await submit();
    expect(h.posted).toEqual([{ expected_country: "", country: "US", prices_confirmed: "on" }]);
    expect(host!.querySelector("[role=status]")!.textContent).toBe("Saved. Clients pay in US dollars.");
    expect(h.refreshed).toBe(1);
  });

  it("keeps the Saved message when the refreshed page shows the new country, and then follows it", async () => {
    mount({ saved: null, hasPrices: false, blocked: null });
    await choose("CA");
    await submit();
    mount({ saved: { country: "CA", currency: "cad" }, hasPrices: false, blocked: null });
    expect(host!.querySelector("[role=status]")!.textContent).toBe("Saved. Clients pay in Canadian dollars.");
    expect(button().disabled).toBe(true);
    mount({ saved: { country: "US", currency: "usd" }, hasPrices: false, blocked: null });
    expect(host!.querySelector("select")!.value).toBe("US");
  });

  it("a tick given for one currency does not carry over to the other", async () => {
    mount({ saved: null, hasPrices: true, blocked: null });
    await choose("CA");
    host!.querySelector<HTMLInputElement>("[name=prices_confirmed]")!.checked = true;
    await choose("US");
    expect(host!.querySelector<HTMLInputElement>("[name=prices_confirmed]")!.checked).toBe(false);
  });

  it("does not ask about prices while the saved country is still the one shown", async () => {
    mount({ saved: { country: "CA", currency: "cad" }, hasPrices: true, blocked: null });
    expect(host!.querySelector("[name=prices_confirmed]")).toBeNull();
    await choose("US");
    expect(host!.querySelector("[name=prices_confirmed]")).not.toBeNull();
  });

  it("shows the saved pair, sends it as the expected country, and allows a change only to the other country", async () => {
    mount({ saved: { country: "CA", currency: "cad" }, hasPrices: false, blocked: null });
    expect(host!.querySelector("[data-testid=country-currency-saved]")!.textContent).toBe("Saved: Canada · Canadian dollars (CAD)");
    expect([...host!.querySelector("select")!.options].map((o) => o.value)).toEqual(["CA", "US"]);
    expect(button().textContent).toBe("Change country");
    expect(button().disabled).toBe(true);
    await choose("US");
    await submit();
    expect(h.posted[0]).toMatchObject({ expected_country: "CA", country: "US" });
  });

  it("shows why the country is locked instead of a form once money or Stripe exists", () => {
    mount({ saved: { country: "US", currency: "usd" }, hasPrices: true, blocked: "payment_history" });
    expect(host!.querySelector("form")).toBeNull();
    expect(host!.querySelector("[data-testid=country-currency-locked]")!.textContent).toBe("Your studio already has payments or bills, so its country can't be changed here. If it is wrong, email hello@hone.care.");
  });

  it("links a studio locked by tax collection to Taxes", () => {
    mount({ saved: { country: "CA", currency: "cad" }, hasPrices: false, blocked: "tax_collection_on" });
    expect(host!.querySelector("[data-testid=country-currency-locked] a")!.getAttribute("href")).toBe("/settings/payments/taxes");
  });

  it("a lost answer tells the owner to check before trying again", async () => {
    h.fail = true;
    mount({ saved: null, hasPrices: false, blocked: null });
    await choose("CA");
    await submit();
    expect(host!.querySelector("[role=alert]")!.textContent).toBe("We couldn't confirm that the country was saved. Refresh the page to check, then try again.");
  });

  it("shows a refusal with a link to the step that fixes it", async () => {
    h.result = { ok: false, error: "Turn off tax collection before you change the country.", fix: "taxes" };
    mount({ saved: { country: "CA", currency: "cad" }, hasPrices: false, blocked: null });
    await choose("US");
    await submit();
    const alert = host!.querySelector("[role=alert]")!;
    expect(alert.textContent).toContain("Turn off tax collection");
    expect(alert.querySelector("a")!.getAttribute("href")).toBe("/settings/payments/taxes");
    expect(h.refreshed).toBe(0);
  });
});
