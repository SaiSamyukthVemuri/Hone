// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoicePage, InvoiceRow } from "@/lib/subscriptions/billing-overview";
import { InvoiceHistory } from "@/app/(app)/settings/subscription/invoice-history";
import { loadOlderInvoices } from "@/app/(app)/settings/subscription/actions";

vi.mock("@/app/(app)/settings/subscription/actions", () => ({ loadOlderInvoices: vi.fn() }));

const read = vi.mocked(loadOlderInvoices);
const row = (id: string, refunded: number | null): InvoiceRow => ({
  id, date: 1798639200, currency: "usd", status: "paid", total: 4900, tax: 0, amountPaid: 4900,
  refunded, credited: 0, hosted: null, pdf: null, payable: false, former: false,
});
let box: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  read.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

async function show(initial: InvoicePage, studioId = "studio-a") {
  await act(async () => root.render(
    createElement(InvoiceHistory, { key: studioId + ":" + (initial.next ?? ""), studioId, initial, timezone: "UTC" }),
  ));
}
async function more() {
  const button = box.querySelector("button");
  expect(button?.textContent).toBe("Load more");
  await act(async () => button!.click());
}
const error = () => box.querySelector('[role="alert"]');
const count = () => box.querySelectorAll("tbody tr").length;

describe("older subscription invoices", () => {
  it.each([true, false])("keeps the previous page after a cursor loop and retries the same cursor (visible invoice %s)", async visible => {
    await show({ rows: visible ? [row("in_a", 0)] : [], next: "in_a" });
    read.mockResolvedValueOnce({ rows: [row("in_b", 4900)], next: "in_b" })
      .mockResolvedValueOnce({ rows: [row("in_wrong", 2900)], next: "in_a" })
      .mockResolvedValueOnce({ rows: [row("in_c", 900)], next: null });
    await more();
    expect(error()).toBeNull();
    expect(box.textContent).toContain("Refunded");
    const previous = count();
    await more();
    expect(error()?.textContent).toContain("Try again");
    expect(count()).toBe(previous);
    expect(box.textContent).not.toContain("$29.00");
    await more();
    expect(error()).toBeNull();
    expect(box.textContent).toContain("$9.00 USD refunded");
    expect(count()).toBe(previous + 1);
    expect(box.querySelector("button")).toBeNull();
    expect(read.mock.calls).toEqual([["studio-a", "in_a"], ["studio-a", "in_b"], ["studio-a", "in_b"]]);
  });

  it("can advance through unseen drafts, recover a failed request and avoid double rendering", async () => {
    await show({ rows: [], next: "in_a" });
    read.mockResolvedValueOnce({ rows: [], next: "in_b" })
      .mockRejectedValueOnce(new Error("synthetic transport detail"))
      .mockResolvedValueOnce({ rows: [row("in_c", null)], next: "in_c" })
      .mockResolvedValueOnce({ rows: [row("in_c", null), row("in_d", 4900)], next: null });
    await more();
    expect(box.textContent).toContain("No finalized invoices on this page.");
    await more();
    expect(error()).not.toBeNull();
    expect(box.textContent).not.toContain("synthetic transport detail");
    await more();
    expect(count()).toBe(1);
    expect(box.textContent).toContain("Refund status unavailable");
    await more();
    expect(count()).toBe(2);
    expect(read.mock.calls.map(([, cursor]) => cursor)).toEqual(["in_a", "in_b", "in_b", "in_c"]);
    expect(box.querySelector("button")).toBeNull();
  });

  it("never carries earlier pages or a cursor error across a studio change", async () => {
    await show({ rows: [row("in_a", 0)], next: "in_a" });
    read.mockResolvedValueOnce({ rows: [row("in_b", 4900)], next: "in_b" }).mockResolvedValueOnce(null);
    await more();
    await more();
    expect(count()).toBe(2);
    expect(error()).not.toBeNull();
    await show({ rows: [row("in_x", 0)], next: "in_x" }, "studio-b");
    expect(count()).toBe(1);
    expect(error()).toBeNull();
    expect(box.textContent).not.toContain("Refunded");
    read.mockResolvedValueOnce({ rows: [], next: null });
    await more();
    expect(read).toHaveBeenLastCalledWith("studio-b", "in_x");
  });
});
