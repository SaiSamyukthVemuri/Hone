// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  calls: [] as unknown[],
  result: { ok: true } as unknown,
  refreshed: 0,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => { h.refreshed += 1; } }) }));
vi.mock("@/components/settings/unsaved-changes", () => ({ useUnsavedChangesGuard: () => {} }));
vi.mock("@/app/(app)/settings/payments/country-actions", () => ({ saveStudioCountryAction: vi.fn() }));
vi.mock("@/app/(app)/settings/payments/tax-actions", () => ({
  enableTaxesFromSetupAction: async (input: unknown) => {
    h.calls.push(JSON.parse(JSON.stringify(input)));
    return h.result;
  },
}));

import { TaxSetupFlow, type TaxSetupFlowProps } from "@/app/(app)/settings/payments/taxes/TaxSetupFlow";
import { draftStorageKey } from "@/lib/billing/tax/setup-draft";

const SERVICES = [
  { serviceId: "svc-1", name: "Facial", priceCents: 8000, choice: null },
  { serviceId: "svc-2", name: "Peel", priceCents: 12_000, choice: null },
];
const PROPS: TaxSetupFlowProps = {
  studioId: "studio-a",
  userId: "owner-1",
  version: 0,
  country: "CA",
  currency: "cad",
  countryView: { saved: { country: "CA", currency: "cad" }, hasPrices: true, blocked: null },
  registration: null,
  savedRates: [],
  services: SERVICES,
};

let root: Root | null = null;
let host: HTMLElement;

async function mount(props: Partial<TaxSetupFlowProps> = {}) {
  await act(async () => root!.render(createElement(TaxSetupFlow, { ...PROPS, ...props })));
}
const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const text = () => host.textContent ?? "";
function button(name: string | RegExp): HTMLButtonElement {
  const found = [...host.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")));
  if (!found) throw new Error(`no button ${name}; buttons: ${[...host.querySelectorAll("button")].map((b) => b.textContent).join(" | ")}`);
  return found;
}
async function click(el: HTMLElement) {
  await act(async () => el.click());
}
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function blur(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}
function currentStep(): string {
  return q("[aria-current='step']")?.textContent ?? "";
}
async function fillRate(label: string, rate: string, starts: string) {
  await type(q<HTMLInputElement>("input[name='rate-label']")!, label);
  await blur(q("input[name='rate-label']")!);
  await type(q<HTMLInputElement>("input[name='rate-percent']")!, rate);
  await type(q<HTMLInputElement>("input[name='rate-starts']")!, starts);
}
async function toReview() {
  await toStep3();
  await click(button("Continue"));
}
async function toStep3() {
  await mount();
  await click(button("Enable tax collection"));
  await fillRate("hst", "13", "2027-01-01");
  await click(q("input[name='rates-confirmed']")!);
  await click(button("Continue"));
}

beforeEach(() => {
  h.calls = [];
  h.result = { ok: true };
  h.refreshed = 0;
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  root = null;
});

describe("TaxSetupFlow step 1", () => {
  it("shows that collection is off, with one prominent action that starts setup", async () => {
    await mount();
    expect(text()).toContain("Tax collection is off");
    expect(currentStep()).toContain("Turn on");
    await click(button("Enable tax collection"));
    expect(currentStep()).toContain("Tax rates");
    expect(q("input[name='rate-label']")).not.toBeNull();
  });

  it("handles a missing country inline instead of a dead end", async () => {
    await mount({ country: null, currency: null, countryView: { saved: null, hasPrices: false, blocked: null } });
    await click(button("Enable tax collection"));
    expect(currentStep()).toContain("Turn on");
    expect(text()).toContain("First, choose your studio's country");
    expect(q("select[name='country']")).not.toBeNull();
    expect(q("input[name='rate-label']")).toBeNull();
  });
});

describe("TaxSetupFlow step 2", () => {
  it("capitalizes a common abbreviation when the owner leaves the name field", async () => {
    await mount();
    await click(button("Enable tax collection"));
    await type(q<HTMLInputElement>("input[name='rate-label']")!, "gst/pst");
    await blur(q("input[name='rate-label']")!);
    expect(q<HTMLInputElement>("input[name='rate-label']")!.value).toBe("GST/PST");
  });

  it("stays on the step and names each problem until the rates are complete and confirmed", async () => {
    await mount();
    await click(button("Enable tax collection"));
    await click(button("Continue"));
    expect(currentStep()).toContain("Tax rates");
    expect(text()).toContain("Enter a tax name of up to 50 characters.");
    expect(text()).toContain("Confirm that the rates are correct before you continue.");
  });

  it("adds a second rate and goes Back to step 1", async () => {
    await mount();
    await click(button("Enable tax collection"));
    await click(button("Add another rate"));
    expect(host.querySelectorAll("input[name='rate-label']")).toHaveLength(2);
    await click(button("Back"));
    expect(currentStep()).toContain("Turn on");
  });
});

describe("TaxSetupFlow step 3", () => {
  it("lists every active service with live before and after prices from the tax engine", async () => {
    await toStep3();
    expect(currentStep()).toContain("Services");
    const facial = q("[data-service='svc-1']")!;
    expect(facial.textContent).toContain("$80.00 CAD");
    expect(facial.textContent).toContain("$90.40 CAD");
    const peel = q("[data-service='svc-2']")!;
    expect(peel.textContent).toContain("$135.60 CAD");
  });

  it("excludes a service, then applies the rate to all services again", async () => {
    await toStep3();
    await click(q("[data-service='svc-2'] input[type='checkbox']")!);
    expect(q("[data-service='svc-2']")!.textContent).toContain("Not taxed");
    expect(q("[data-service='svc-2']")!.textContent).not.toContain("$135.60 CAD");
    await click(button("Apply to all services"));
    expect(q("[data-service='svc-2']")!.textContent).toContain("$135.60 CAD");
  });

  it("asks for at least one taxed service before the review", async () => {
    await toStep3();
    await click(q("[data-service='svc-1'] input[type='checkbox']")!);
    await click(q("[data-service='svc-2'] input[type='checkbox']")!);
    await click(button("Continue"));
    expect(currentStep()).toContain("Services");
    expect(text()).toContain("Choose at least one service to tax.");
  });
});

describe("TaxSetupFlow step 4", () => {
  it("reviews the rates, registration number and each service before anything is sent", async () => {
    await mount();
    await click(button("Enable tax collection"));
    await fillRate("hst", "13", "2027-01-01");
    await type(q<HTMLInputElement>("input[name='registration']")!, "123456789RT0001");
    await click(q("input[name='rates-confirmed']")!);
    await click(button("Continue"));
    await click(q("[data-service='svc-2'] input[type='checkbox']")!);
    await click(button("Continue"));
    expect(currentStep()).toContain("Review");
    const review = q("[data-testid='tax-review']")!.textContent!;
    expect(review).toContain("HST 13%");
    expect(review).toContain("123456789RT0001");
    expect(q("[data-review-service='svc-1']")!.textContent).toContain("$90.40 CAD");
    expect(q("[data-review-service='svc-2']")!.textContent).toContain("Not taxed");
    expect(h.calls).toEqual([]);
  });

  it("calls no server command on any step, and enables taxes only on the final confirmation", async () => {
    await toStep3();
    await click(button("Back"));
    await click(button("Continue"));
    await click(button("Continue"));
    expect(currentStep()).toContain("Review");
    expect(h.calls).toEqual([]);
    await click(button("Confirm and enable taxes"));
    expect(h.calls).toEqual([]);
    expect(text()).toContain("Confirm your tax responsibilities to continue.");

    await click(q("input[name='responsibility']")!);
    await click(button("Confirm and enable taxes"));
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({
      version: 0,
      responsibility: true,
      draft: {
        rates: [{ kind: "new", label: "HST", ratePercent: "13", effectiveFrom: "2027-01-01" }],
        ratesConfirmed: true,
      },
    });
    const sent = h.calls[0] as { draft: { rates: Array<{ key: string }>; assignments: Record<string, string> } };
    expect(sent.draft.assignments).toEqual({ "svc-1": sent.draft.rates[0].key, "svc-2": sent.draft.rates[0].key });
    expect(h.refreshed).toBe(1);
    expect(sessionStorage.getItem(draftStorageKey("studio-a", "owner-1"))).toBeNull();
  });

  it("keeps rates the server already created when the confirmation is refused, so a retry reuses them", async () => {
    await toReview();
    await click(q("input[name='responsibility']")!);
    const key = (JSON.parse(sessionStorage.getItem(draftStorageKey("studio-a", "owner-1"))!) as { rates: Array<{ key: string }> }).rates[0].key;
    h.result = { ok: false, error: "Tax settings have changed. Refresh and review them before continuing.", created: { [key]: "t-new" } };
    await click(button("Confirm and enable taxes"));
    expect(text()).toContain("Tax settings have changed.");
    h.result = { ok: true };
    await click(button("Confirm and enable taxes"));
    expect(h.calls[1]).toMatchObject({
      draft: { rates: [{ kind: "existing", id: "t-new" }], assignments: { "svc-1": "t-new", "svc-2": "t-new" } },
    });
  });

  it("points a studio with no active services to Services", async () => {
    await mount({ services: [] });
    await click(button("Enable tax collection"));
    await fillRate("HST", "13", "2027-01-01");
    await click(q("input[name='rates-confirmed']")!);
    await click(button("Continue"));
    expect(text()).toContain("Add a service first");
    expect(q("a[href='/settings/services']")).not.toBeNull();
    expect(button("Continue").disabled).toBe(true);
  });
});

describe("TaxSetupFlow interrupted setup", () => {
  it("sends a service the screen shows as Not taxed as exempt, even one missing from a restored draft", async () => {
    sessionStorage.setItem(draftStorageKey("studio-a", "owner-1"), JSON.stringify({
      schema: 1, step: 4, registration: "", ratesConfirmed: true, assignments: { "svc-1": "r1" },
      rates: [{ kind: "new", key: "r1", label: "HST", ratePercent: "13", effectiveFrom: "2027-01-01" }],
    }));
    await mount();
    expect(q("[data-review-service='svc-2']")!.textContent).toContain("Not taxed");
    await click(q("input[name='responsibility']")!);
    await click(button("Confirm and enable taxes"));
    expect((h.calls[0] as { draft: { assignments: Record<string, string> } }).draft.assignments).toEqual({ "svc-1": "r1", "svc-2": "exempt" });
  });

  it("restores what the owner entered for the same studio and person, and nothing for another person", async () => {
    await toStep3();
    act(() => root!.unmount());
    root = createRoot(host);
    await mount();
    expect(currentStep()).toContain("Services");
    await click(button("Back"));
    expect(q<HTMLInputElement>("input[name='rate-label']")!.value).toBe("HST");
    expect(q<HTMLInputElement>("input[name='rate-percent']")!.value).toBe("13");

    act(() => root!.unmount());
    root = createRoot(host);
    await mount({ userId: "owner-2" });
    expect(currentStep()).toContain("Turn on");
  });
});
