// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { refresh, undo } = vi.hoisted(() => ({ refresh: vi.fn(), undo: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/(app)/appointment-settlement-actions", () => ({
  recordAppointmentSettlementAction: vi.fn(), waiveAppointmentFeeAction: vi.fn(), finishVisitAndWaiveFeeAction: vi.fn(),
  supersedeAppointmentSettlementAction: vi.fn(), undoRecordedPaymentAction: undo,
}));
import { AppointmentSettlementControls } from "@/components/appointment-settlement-controls";
import { UndonePaymentsNote } from "@/components/undone-payments-note";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const onRecorded = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const q = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
async function show(props: Record<string, unknown> = {}) {
  await act(async () => root.render(createElement(AppointmentSettlementControls, {
    appointmentId: "visit", isOwner: true, settledMethod: "paid_cash", settledId: "record", settledAmountCents: 4500,
    settledQuotedCents: 4500, defaultAmountCents: 4500, onRecorded, ...props,
  } as never)));
}
const click = (id: string) => act(async () => q(id)!.click());
async function type(value: string) {
  const input = q<HTMLInputElement>("settlement-undo-reason")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("who is offered the undo", () => {
  it.each(["paid_cash", "paid_e_transfer", "paid_other_external"])("the owner, on a %s record", async (settledMethod) => {
    await show({ settledMethod });
    expect(q("settlement-undo-open")?.textContent).toBe("Undo this payment record");
  });
  it.each(["waived", "still_owes"])("nobody, on a %s record, which is not a payment", async (settledMethod) => {
    await show({ settledMethod });
    expect(q("settlement-undo-open")).toBeNull();
  });
  it("nobody who is not the owner, and nobody when the record id is unknown", async () => {
    await show({ isOwner: false });
    expect(q("settlement-undo-open")).toBeNull();
    await show({ settledId: null });
    expect(q("settlement-undo-open")).toBeNull();
  });
});

describe("the confirmation step", () => {
  it("says what happens before anything is sent", async () => {
    await show();
    await click("settlement-undo-open");
    const text = q("settlement-undo")!.textContent!;
    expect(text).toContain("The visit goes back to unpaid, and $45.00 stops counting");
    expect(text).toContain("No money moves");
    expect(text).toContain("If the client already has a receipt");
    expect(text).toContain("sends them nothing");
    expect(text).not.toContain("The fee on this record");
    expect(undo).not.toHaveBeenCalled();
  });
  it("warns when the recorded fee is not today's price, without saying why", async () => {
    await show({ settledQuotedCents: 4000 });
    await click("settlement-undo-open");
    expect(q("settlement-undo")!.textContent).toContain("The fee on this record is not today’s price for the visit. Enter the fee you agreed when you take payment.");
  });
  it("needs a reason, then sends the record the owner saw and reloads checkout", async () => {
    undo.mockResolvedValue({ ok: true, code: "undone", message: "", settlementId: "record" });
    await show();
    await click("settlement-undo-open");
    await click("settlement-undo-confirm");
    expect(undo).not.toHaveBeenCalled();
    expect(q("settlement-undo-error")?.textContent).toMatch(/Say why/);
    await type(" wrong method ");
    await click("settlement-undo-confirm");
    expect(Object.fromEntries(undo.mock.calls[0][0])).toEqual({ settlement_id: "record", reason: "wrong method" });
    expect(onRecorded).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("keeps the form and the reason after a refusal or a lost answer", async () => {
    await show();
    await click("settlement-undo-open");
    await type("wrong method");
    undo.mockResolvedValueOnce({ ok: false, code: "card_charge_exists", message: "There is a card payment." });
    await click("settlement-undo-confirm");
    expect(q("settlement-undo-error")?.textContent).toBe("There is a card payment.");
    undo.mockRejectedValueOnce(new Error("network"));
    await click("settlement-undo-confirm");
    expect(q("settlement-undo-error")?.textContent).toMatch(/could not confirm.*Trying again is safe/);
    expect(q<HTMLInputElement>("settlement-undo-reason")!.value).toBe("wrong method");
    expect(onRecorded).not.toHaveBeenCalled();
  });
});

describe("the kept record", () => {
  const note = (undone: unknown) => act(async () => root.render(createElement(UndonePaymentsNote, { undone } as never)));
  it("shows what was undone, by whom and why", async () => {
    await note({ ok: true, records: [{ id: "r", method: "paid_e_transfer", amountCents: 4500, recordedAt: "2026-12-01T10:00:00Z", undoneAt: "2026-12-02T10:00:00Z", undoneBy: "Owner", reason: "Client paid by card" }] });
    expect(host.textContent).toContain("Undone · E-transfer · $45.00");
    expect(host.textContent).toContain("by Owner.");
    expect(host.textContent).toContain("Reason: Client paid by card");
  });
  it("says so when it could not be read, and shows nothing when nothing was undone", async () => {
    await note({ ok: false });
    expect(host.textContent).toContain("could not be loaded");
    await note({ ok: true, records: [] });
    expect(host.textContent).toBe("");
  });
});
