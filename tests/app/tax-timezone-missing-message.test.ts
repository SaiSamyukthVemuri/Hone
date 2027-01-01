import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
// The split-bill refusal re-reads the ledger through the service-role client; without this mock that is a real network call.
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
// The commands' own refusals are under test here, so the earlier tax read finds nothing to refuse.
vi.mock("@/lib/billing/tax/sale-tax-rate-server", () => ({ getAppointmentSaleTax: async () => ({ kind: "off" }) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/billing/appointment-settlement", () => ({ resolveAppointmentQuotedAmountCents: vi.fn(async () => 8000) }));
import {
  recordAppointmentSettlementAction,
  supersedeAppointmentSettlementAction,
} from "@/app/(app)/appointment-settlement-actions";
import { refundExternalPaymentAction, startSplitBillAction } from "@/app/(app)/visit-payment-actions";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";

// Sam, 7 Dec: when collection is on and the studio has no time zone, staff are told exactly what to fix.
const TIMEZONE = /Set your studio's time zone in Settings → Booking window before charging; tax can't be worked out without it\./;
const GENERIC = [
  "You are not authorized to do that.",
  "That did not go through and nothing was changed. Reload the page and check before trying again.",
];
const STUDIO = "0b5f3c1e-7a2d-4c8e-9f10-2a3b4c5d6e7f";
const APPT = "1c6e4d2f-8b3e-4d9f-a021-3b4c5d6e7f80";
const SETTLEMENT = "2d7f5e30-9c4f-4ea0-b132-4c5d6e7f8091";
let rpc: Mock;

beforeEach(() => {
  (getCurrentPractitionerWithStudio as unknown as Mock).mockResolvedValue({
    practitioner: { id: "prac-1", role: "owner" },
    studio: { id: STUDIO, timezone: "America/Toronto" },
  });
  rpc = vi.fn(async (fn: string) =>
    fn === "ensure_visit_bill" || /settlement/.test(fn)
      ? { data: [{ result: "tax_timezone_missing" }], error: null }
      : { data: null, error: { code: "PGRST116", message: "no rows" } });
  const from = () => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "order", "limit", "in"]) q[m] = () => q;
    q.maybeSingle = async () => ({ data: { appointment_id: APPT }, error: null });
    q.then = (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
    return q;
  };
  (createClient as unknown as Mock).mockResolvedValue({ rpc, from });
  (createAdminClient as unknown as Mock).mockReturnValue({ rpc, from });
});

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe.each([
  ["record", "record_appointment_settlement",
    () => recordAppointmentSettlementAction(form({ appointment_id: APPT, method: "paid_cash", amount_cents: "8000" }))],
  ["record adjusted", "record_adjusted_appointment_settlement",
    () => recordAppointmentSettlementAction(form({
      appointment_id: APPT, method: "paid_cash", amount_cents: "7000", reference_fee_cents: "8000", final_fee_cents: "7000",
      fee_adjustment_reason: "Loyalty price",
    }))],
  ["correct", "supersede_appointment_settlement",
    () => supersedeAppointmentSettlementAction(form({
      settlement_id: SETTLEMENT, appointment_id: APPT, method: "paid_cash", amount_cents: "8000", reason: "Typed the wrong method",
    }))],
] as const)("settlement %s refused for a missing studio time zone", (_label, fn, run) => {
  it("names the setting to fix, never a generic error", async () => {
    const r = await run();
    expect(rpc).toHaveBeenCalledWith(fn, expect.anything());
    expect(r).toMatchObject({ ok: false, code: "tax_timezone_missing" });
    expect(r.message).toMatch(TIMEZONE);
    expect(GENERIC).not.toContain(r.message);
  });
});

describe("split bill refused for a missing studio time zone", () => {
  it("names the setting to fix, never a generic error", async () => {
    const r = await startSplitBillAction(form({ appointment_id: APPT, reference_fee_cents: "8000" }));
    expect(rpc).toHaveBeenCalledWith("ensure_visit_bill", expect.anything());
    expect(r).toMatchObject({ ok: false, code: "tax_timezone_missing" });
    expect(r.note.tone).toBe("blocked");
    expect(r.note.message).toMatch(TIMEZONE);
    expect(GENERIC).not.toContain(r.note.message);
  });
});

describe("other tax refusals", () => {
  it("a settlement refused for another tax reason gets its own message, not the time zone one and not a generic error", async () => {
    rpc.mockResolvedValue({ data: [{ result: "tax_unavailable" }], error: null });
    const r = await recordAppointmentSettlementAction(form({ appointment_id: APPT, method: "paid_cash", amount_cents: "8000" }));
    expect(r).toMatchObject({ ok: false, code: "tax_unavailable" });
    expect(r.message).not.toMatch(TIMEZONE);
    expect(GENERIC).not.toContain(r.message);
  });
});

describe("a price reduction on a bill with tax recorded", () => {
  it("tells the owner the price can't be reduced yet and that a payment refund still works, never a generic error", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "request_payment_refund"
        ? { data: [{ result: "tax_reduction_unsupported" }], error: null }
        : { data: null, error: { code: "PGRST116", message: "no rows" } });
    const r = await refundExternalPaymentAction(form({
      appointment_id: APPT, payment_id: SETTLEMENT, kind: "price_reduction", submission_id: STUDIO, amount_dollars: "10.00", reason: "Synthetic reduction",
    }));
    expect(rpc).toHaveBeenCalledWith("request_payment_refund", expect.objectContaining({ p_kind: "price_reduction" }));
    expect(r).toMatchObject({ ok: false, code: "tax_reduction_unsupported" });
    if (!r.ok) {
      expect(r.note.tone).toBe("blocked");
      expect(r.note.message).toMatch(/tax recorded, so its price can't be reduced yet\. Nothing was changed\./);
      expect(r.note.message).toMatch(/refund of the payment instead/);
      expect(GENERIC).not.toContain(r.note.message);
    }
  });
});
