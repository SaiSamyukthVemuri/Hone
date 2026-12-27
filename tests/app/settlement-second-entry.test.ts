import { beforeEach, describe, expect, it, vi } from "vitest";

const { whoami, client, rpc, entry, filters, revalidate } = vi.hoisted(() => ({
  whoami: vi.fn(), client: vi.fn(), rpc: vi.fn(), entry: vi.fn(), filters: vi.fn(), revalidate: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: whoami }));
vi.mock("@/lib/supabase/server", () => ({ createClient: client }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/insurance/visit-copay", () => ({ visitCopay: async () => null }));
vi.mock("@/lib/billing/freeze-receipt", () => ({ freezeReceiptOnceRecorded: () => undefined }));
vi.mock("@/lib/billing/appointment-settlement", () => ({ resolveAppointmentQuotedAmountCents: async () => 9000, getAppointmentSettlements: vi.fn() }));

import { recordAppointmentSettlementAction } from "@/app/(app)/appointment-settlement-actions";

const ME = "owner-one";
const cash = { method: "paid_cash", amount_cents: 9000, quoted_amount_cents: 9000, currency: "cad", recorded_by_practitioner_id: ME };
const press = (fields: Record<string, string> = {}) => {
  const fd = new FormData();
  for (const [key, value] of Object.entries({ appointment_id: "visit", method: "paid_cash", amount_cents: "9000", ...fields })) fd.set(key, value);
  return recordAppointmentSettlementAction(fd);
};

beforeEach(() => {
  vi.resetAllMocks();
  whoami.mockResolvedValue({ practitioner: { id: ME, role: "owner", active: true }, studio: { id: "studio", timezone: "UTC" } });
  rpc.mockResolvedValue({ data: [{ result: "already_settled", settlement_id: "first" }], error: null });
  entry.mockResolvedValue({ data: cash, error: null });
  const query = { select: () => query, eq: (...f: unknown[]) => { filters(...f); return query; }, is: (...f: unknown[]) => { filters(...f); return query; }, maybeSingle: entry };
  client.mockResolvedValue({ rpc, from: () => query });
});

describe("a payment that is already recorded when the button is pressed", () => {
  it("the same press by the same person stays a quiet success", async () => {
    expect(await press()).toMatchObject({ ok: true, code: "already_settled", settlementId: "first" });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(filters.mock.calls).toEqual([["studio_id", "studio"], ["appointment_id", "visit"], ["id", "first"], ["superseded_at", null]]);
  });

  it.each([
    ["another method", { method: "paid_e_transfer" }, {}, "A payment is already recorded for this visit: Cash, $90.00 CAD. Your entry was not saved."],
    ["another amount", { amount_cents: "4000" }, {}, "A payment is already recorded for this visit: Cash, $90.00 CAD. Your entry was not saved."],
    ["another person, same method and amount", {}, { recorded_by_practitioner_id: "owner-two" }, "Someone else already recorded a payment for this visit: Cash, $90.00 CAD. Your entry was not saved."],
    ["another person in a US studio", {}, { recorded_by_practitioner_id: "owner-two", method: "paid_other_external", amount_cents: 12050, currency: "usd" },
      "Someone else already recorded a payment for this visit: Other external, $120.50 USD. Your entry was not saved."],
    ["a record without a known person", {}, { recorded_by_practitioner_id: null }, "A payment is already recorded for this visit: Cash, $90.00 CAD. Your entry was not saved."],
    ["an amount still owed", {}, { method: "still_owes" },
      "This visit is already recorded as still owing $90.00 CAD. Your entry was not saved. When the money arrives, record it from Checkout."],
    ["a waived fee", {}, { method: "waived" }, "The fee for this visit is already waived ($90.00 CAD). Your entry was not saved."],
  ])("%s is told plainly", async (_name, pressed, recorded, message) => {
    entry.mockResolvedValue({ data: { ...cash, ...recorded }, error: null });
    expect(await press(pressed)).toEqual({ ok: false, code: "already_settled", message });
    expect(revalidate, "a refresh would close the open checkout before the answer is read").not.toHaveBeenCalled();
  });

  it("a different agreed fee is not the same press", async () => {
    const agreed = { reference_fee_cents: "9000", final_fee_cents: "5000", fee_adjustment_reason: "Friend", amount_cents: "5000" };
    entry.mockResolvedValue({ data: { ...cash, amount_cents: 5000, quoted_amount_cents: 9000 }, error: null });
    expect(await press(agreed)).toMatchObject({ ok: false, code: "already_settled" });
    entry.mockResolvedValue({ data: { ...cash, amount_cents: 5000, quoted_amount_cents: 5000 }, error: null });
    expect(await press(agreed)).toMatchObject({ ok: true, code: "already_settled" });
  });

  it("an unchanged fee is not the same press as a record with an agreed fee", async () => {
    const unchanged = { reference_fee_cents: "9000", final_fee_cents: "9000", amount_cents: "5000" };
    entry.mockResolvedValue({ data: { ...cash, amount_cents: 5000, quoted_amount_cents: 5000 }, error: null });
    expect(await press(unchanged)).toMatchObject({ ok: false, code: "already_settled" });
    entry.mockResolvedValue({ data: { ...cash, amount_cents: 5000, quoted_amount_cents: 9000 }, error: null });
    expect(await press(unchanged)).toMatchObject({ ok: true, code: "already_settled" });
  });

  it.each([
    ["cannot be read", () => entry.mockResolvedValue({ data: null, error: { code: "57014" } })],
    ["is gone", () => entry.mockResolvedValue({ data: null, error: null })],
    ["read breaks off", () => entry.mockRejectedValue(new Error("offline"))],
  ])("claims no success when the record %s", async (_name, arrange) => {
    arrange();
    expect(await press()).toMatchObject({ ok: false, code: "already_settled" });
  });

  it("a first payment reads nothing back", async () => {
    rpc.mockResolvedValue({ data: [{ result: "recorded", settlement_id: "first" }], error: null });
    expect(await press()).toMatchObject({ ok: true, code: "recorded" });
    expect(entry).not.toHaveBeenCalled();
    expect(revalidate).toHaveBeenCalled();
  });
});
