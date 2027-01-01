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
  setServiceTaxAction: async (data: FormData) => {
    h.posted.push(Object.fromEntries([...data.entries()].map(([k, v]) => [k, String(v)])));
    return h.result;
  },
}));

import { ServiceTaxSelect } from "@/app/(app)/settings/payments/TaxForms";

let root: Root | null = null;
let host: HTMLElement | null = null;
const TAXES = [
  { id: "t-hst", label: "HST", rate: "13%", starts: null, withdrawable: false },
  { id: "future", label: "HST", rate: "12%", starts: "Starts Jan 1, 2027", withdrawable: true },
];

function mount(props: { taxId: string | null; decided: boolean; endedLabel?: string }) {
  act(() => root!.render(createElement(ServiceTaxSelect, { serviceId: "svc-1", name: "Facial", taxes: TAXES, endedLabel: null, ...props })));
  return host!.querySelector("select")!;
}

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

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

describe("ServiceTaxSelect", () => {
  it("distinguishes saved rates with the same name and submits the selected id", async () => {
    const select = mount({ taxId: null, decided: false });
    expect(select.options[2].text).toBe("HST (13%)");
    expect(select.options[3].text).toBe("HST (12%) · Starts Jan 1, 2027");
    await choose(select, "t-hst");
    expect(h.posted).toEqual([{ service_id: "svc-1", studio_tax_id: "t-hst" }]);
    expect(select.value).toBe("t-hst");
  });

  it("after a failed save, returns to the stored choice and shows the error (review P3)", async () => {
    h.result = { ok: false, error: "That tax has ended. Choose another." };
    const select = mount({ taxId: null, decided: true });
    expect(select.value).toBe("exempt");
    await choose(select, "t-hst");
    expect(h.posted).toEqual([{ service_id: "svc-1", studio_tax_id: "t-hst" }]);
    expect(select.value).toBe("exempt");
    expect(host!.querySelector('[role="alert"]')?.textContent).toBe("That tax has ended. Choose another.");
  });

  it("keeps the new choice after a successful save", async () => {
    const select = mount({ taxId: "t-hst", decided: true });
    await choose(select, "exempt");
    expect(h.posted).toEqual([{ service_id: "svc-1", studio_tax_id: "exempt" }]);
    expect(select.value).toBe("exempt");
    expect(host!.querySelector('[role="alert"]')).toBeNull();
  });

  it("an undecided service can store Not taxed explicitly (review P2)", async () => {
    const select = mount({ taxId: null, decided: false });
    expect(select.value).toBe("");
    await choose(select, "exempt");
    expect(h.posted).toEqual([{ service_id: "svc-1", studio_tax_id: "exempt" }]);
  });

  it("names a tax that has ended, and can still store Not taxed or a newer tax", async () => {
    const select = mount({ taxId: null, decided: true, endedLabel: "Old tax" });
    expect(select.value).toBe("");
    expect(select.options[select.selectedIndex].text).toBe("Old tax (ended)");
    await choose(select, "exempt");
    expect(h.posted).toEqual([{ service_id: "svc-1", studio_tax_id: "exempt" }]);
    expect(select.value).toBe("exempt");
  });
});
