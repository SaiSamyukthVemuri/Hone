// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ posted: [] as Array<Record<string, string>>, result: { ok: true } as unknown, refreshed: 0 }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => { h.refreshed += 1; } }) }));
vi.mock("@/app/(app)/settings/payments/tax-actions", () => ({
  createStudioTaxAction: vi.fn(),
  endStudioTaxAction: vi.fn(),
  withdrawStudioTaxAction: vi.fn(),
  setServiceTaxAction: vi.fn(),
  disableTaxCollectionAction: async (data: FormData) => {
    h.posted.push(Object.fromEntries([...data.entries()].map(([k, v]) => [k, String(v)])));
    return h.result;
  },
}));

import { TurnOffTaxButton } from "@/app/(app)/settings/payments/TaxForms";

let root: Root | null = null;
let host: HTMLElement;
const byText = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;

beforeEach(() => {
  h.posted = [];
  h.result = { ok: true };
  h.refreshed = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(TurnOffTaxButton, { version: 4 })));
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("TurnOffTaxButton", () => {
  it("asks for confirmation, and Cancel changes nothing", async () => {
    await act(async () => byText("Turn off tax collection").click());
    const dialog = document.querySelector("[role='alertdialog']")!;
    expect(dialog.textContent).toContain("Past bills, receipts and refunds keep their tax details.");
    await act(async () => byText("Cancel").click());
    expect(document.querySelector("[role='alertdialog']")).toBeNull();
    expect(h.posted).toEqual([]);
  });

  it("turns collection off with the loaded version only after the owner confirms", async () => {
    await act(async () => byText("Turn off tax collection").click());
    await act(async () => byText("Turn off").click());
    expect(h.posted).toEqual([{ version: "4", disable: "on" }]);
    expect(h.refreshed).toBe(1);
  });

  it("keeps the dialog open with the reason when the server refuses", async () => {
    h.result = { ok: false, error: "Refresh to check the current tax settings." };
    await act(async () => byText("Turn off tax collection").click());
    await act(async () => byText("Turn off").click());
    expect(document.querySelector("[role='alertdialog']")!.textContent).toContain("Refresh to check the current tax settings.");
  });
});
