import { beforeEach, describe, expect, it, vi } from "vitest";
import { TAX_TIMEZONE_MISSING_MESSAGE, TAX_UNAVAILABLE_MESSAGE } from "@/lib/billing/tax/refusal-messages";
import { ADJUSTMENT_REASON_REQUIRED_ERROR } from "@/lib/billing/checkout-final-amount";

const identity = {
  practitioner: { id: "prac-1", role: "owner" as string, active: true },
  studio: { id: "studio-1", timezone: "America/Toronto" },
};
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: identity.practitioner, studio: identity.studio }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: async () => {} }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/billing/appointment-settlement", () => ({
  getAppointmentSettlements: async () => ({ ok: true, byAppointmentId: new Map() }),
}));

const db = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  rpcs: [] as Array<{ name: string; args: Record<string, unknown> }>,
  taxActive: false as boolean | "error",
  command: { data: [{ result: "created", attempt_id: "attempt-taxed", subtotal_cents: 8000, tax_cents: 800, amount_cents: 8800 }], error: null } as {
    data: unknown;
    error: { code?: string } | null;
  },
  readyRow: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.insert = (payload: Record<string, unknown>) => {
        if (table === "payment_charge_attempts") db.inserted.push(payload);
        return { select: () => ({ single: async () => ({ data: { id: "attempt-plain" }, error: null }) }) };
      };
      q.update = () => q;
      const chain = () => q;
      q.select = chain;
      q.eq = chain;
      q.is = chain;
      q.maybeSingle = async () => ({ data: db.readyRow, error: null });
      return q;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      db.rpcs.push({ name, args });
      if (name === "studio_tax_active") {
        return db.taxActive === "error" ? { data: null, error: { code: "57014" } } : { data: db.taxActive, error: null };
      }
      if (name === "appointment_sale_tax_rate") {
        return { data: [{ result: "assessed", label: "HST", rate_milli_pct: 10000 }], error: null };
      }
      if (name === "create_taxed_session_charge_attempt") return db.command;
      throw new Error(`unexpected rpc ${name}`);
    },
  }),
}));

vi.mock("@/lib/billing/session-payment-eligibility", () => ({
  getSessionPaymentEligibility: async () => ({
    eligible: true,
    session: { id: "sess-1", modality: "electrolysis", startedAt: null, endedAt: null, pricePaidCents: null },
    appointment: { id: "appt-1", status: "completed", startsAt: null },
    client: { id: "client-1", name: "Test Client" },
    card: { id: "card-1", brand: "visa", last4: "4242", expMonth: 1, expYear: 2030 },
    cardAuthorization: { signatureId: "sig-1", templateVersion: 1, signedAt: "2026-01-01T00:00:00.000Z" },
    stripeAccountId: "acct_1",
    stripeCustomerId: "cus_1",
    stripePaymentMethodId: "pm_1",
    existingAttempts: [],
    jurisdiction: { country: "CA", currency: "cad" },
  }),
}));
vi.mock("@/lib/billing/authoritative-session-payment", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getAuthoritativeSessionPaymentAmount: async () => ({
    ok: true,
    result: { kind: "resolved", amountCents: 8000, source: "service_price", serviceName: "Visit", durationMinutes: 60, customPricingNote: null },
    appointmentId: "appt-1",
  }),
}));

const { prepareSessionPaymentChargeAction, cancelReadySessionPaymentAction } = await import(
  "@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions"
);

function form(final: string, reason?: string): FormData {
  const fd = new FormData();
  fd.set("session_id", "sess-1");
  fd.set("expected_amount_cents", "8000");
  fd.set("expected_currency", "cad");
  fd.set("final_amount_dollars", final);
  if (reason) fd.set("adjustment_reason", reason);
  return fd;
}

beforeEach(() => {
  db.inserted.length = 0;
  db.rpcs.length = 0;
  db.taxActive = false;
  db.command = { data: [{ result: "created", attempt_id: "attempt-taxed", subtotal_cents: 8000, tax_cents: 800, amount_cents: 8800 }], error: null };
  db.readyRow = null;
});

const commandCalls = () => db.rpcs.filter((r) => r.name === "create_taxed_session_charge_attempt");

describe("preparing a card payment while the studio's tax is off", () => {
  it("writes the attempt exactly as before: the price, no tax columns, no tax command", async () => {
    const res = await prepareSessionPaymentChargeAction(form("80.00"));
    expect(res).toEqual({ ok: true, attemptId: "attempt-plain" });
    expect(db.inserted).toHaveLength(1);
    expect(db.inserted[0].amount_cents).toBe(8000);
    for (const col of ["tax_settings_id", "tax_date", "subtotal_cents", "tax_cents"]) expect(db.inserted[0]).not.toHaveProperty(col);
    expect(commandCalls()).toEqual([]);
  });
});

describe("preparing a card payment while the studio's tax is on", () => {
  it("asks the database to tax the price and write the attempt, with the price before tax", async () => {
    db.taxActive = true;
    const res = await prepareSessionPaymentChargeAction(form("80.00"));
    expect(res).toEqual({ ok: true, attemptId: "attempt-taxed" });
    expect(db.inserted).toEqual([]);
    expect(commandCalls()).toHaveLength(1);
    expect(commandCalls()[0].args).toMatchObject({
      p_studio_id: "studio-1",
      p_client_id: "client-1",
      p_appointment_id: "appt-1",
      p_session_id: "sess-1",
      p_practitioner_id: "prac-1",
      p_subtotal_cents: 8000,
      p_currency: "cad",
      p_client_payment_method_id: "card-1",
      p_card_authorization_signature_id: "sig-1",
      p_stripe_account_id: "acct_1",
      p_stripe_customer_id: "cus_1",
      p_stripe_payment_method_id: "pm_1",
      p_stripe_livemode: false,
    });
  });

  it("taxes an adjusted price: the owner's final price is the price before tax", async () => {
    db.taxActive = true;
    await prepareSessionPaymentChargeAction(form("70.00", "Loyalty discount"));
    expect(commandCalls()[0].args.p_subtotal_cents).toBe(7000);
  });

  it("refuses, and charges nothing, when the tax command is missing", async () => {
    db.taxActive = true;
    db.command = { data: null, error: { code: "PGRST202" } };
    const res = await prepareSessionPaymentChargeAction(form("80.00"));
    expect(res).toMatchObject({ ok: false });
    expect(db.inserted).toEqual([]);
  });

  it("refuses with the time zone message when the studio has no time zone", async () => {
    db.taxActive = true;
    db.command = { data: [{ result: "tax_timezone_missing", attempt_id: null, subtotal_cents: null, tax_cents: null, amount_cents: null }], error: null };
    const res = await prepareSessionPaymentChargeAction(form("80.00"));
    expect(res).toEqual({ ok: false, error: TAX_TIMEZONE_MISSING_MESSAGE });
    expect(db.inserted).toEqual([]);
  });

  it("refuses when the tax cannot be worked out", async () => {
    db.taxActive = true;
    db.command = { data: [{ result: "tax_unavailable", attempt_id: null, subtotal_cents: null, tax_cents: null, amount_cents: null }], error: null };
    expect(await prepareSessionPaymentChargeAction(form("80.00"))).toEqual({ ok: false, error: TAX_UNAVAILABLE_MESSAGE });
  });

  it("keeps the duplicate-attempt answer for a second ready attempt", async () => {
    db.taxActive = true;
    db.command = { data: null, error: { code: "23505" } };
    const res = await prepareSessionPaymentChargeAction(form("80.00"));
    expect(res).toMatchObject({ ok: false });
    expect((res as { error: string }).error).toMatch(/already/i);
  });

  it("collects a taxed still-owes balance once: the card form's pre-tax $80.00 makes one attempt taxed once, and a second is refused", async () => {
    db.taxActive = true;
    expect(await prepareSessionPaymentChargeAction(form("80.00"))).toEqual({ ok: true, attemptId: "attempt-taxed" });
    expect(commandCalls()).toHaveLength(1);
    expect(commandCalls()[0].args.p_subtotal_cents).toBe(8000);
    expect(db.inserted).toEqual([]);
    db.command = { data: null, error: { code: "23505" } };
    const again = await prepareSessionPaymentChargeAction(form("80.00"));
    expect(again).toMatchObject({ ok: false });
    expect(db.inserted).toEqual([]);
  });

  it.each([
    ["exceeds_owed_balance", /more than the recorded balance before tax/],
    ["visit_billed", /visit's bill/],
  ] as const)("a request sent without the form (88.00 with a reason) is refused when the command answers %s, and nothing is inserted", async (result, message) => {
    db.taxActive = true;
    db.command = { data: [{ result, attempt_id: null, subtotal_cents: null, tax_cents: null, amount_cents: null }], error: null };
    const res = await prepareSessionPaymentChargeAction(form("88.00", "Collect recorded outstanding balance"));
    expect(res).toMatchObject({ ok: false });
    expect((res as { error: string }).error).toMatch(message);
    expect(commandCalls()[0].args.p_subtotal_cents).toBe(8800);
    expect(db.inserted).toEqual([]);
  });

  it("refuses when it cannot tell whether tax is on", async () => {
    db.taxActive = "error";
    const res = await prepareSessionPaymentChargeAction(form("80.00"));
    expect(res).toEqual({ ok: false, error: TAX_UNAVAILABLE_MESSAGE });
    expect(db.inserted).toEqual([]);
  });
});

describe("changing the amount of a prepared taxed payment", () => {
  it("gives back the price before tax, so preparing again does not tax the tax", async () => {
    db.readyRow = { id: "attempt-taxed", amount_cents: 8800, subtotal_cents: 8000 };
    const fd = new FormData();
    fd.set("attempt_id", "attempt-taxed");
    fd.set("session_id", "sess-1");
    const res = await cancelReadySessionPaymentAction(fd);
    expect(res).toEqual({ ok: true, previousAmountCents: 8000 });
  });

  it("gives back the amount for an untaxed one", async () => {
    db.readyRow = { id: "attempt-plain", amount_cents: 8000, subtotal_cents: null };
    const fd = new FormData();
    fd.set("attempt_id", "attempt-plain");
    fd.set("session_id", "sess-1");
    expect(await cancelReadySessionPaymentAction(fd)).toEqual({ ok: true, previousAmountCents: 8000 });
  });
});

describe("session checkout records the booked price and the adjustment reason in their own fields (QA-P23-01)", () => {
  it("tax off: an adjusted price writes the booked price and the reason as typed, beside the unchanged audit note", async () => {
    const res = await prepareSessionPaymentChargeAction(form("70.00", "  Loyalty   discount "));
    expect(res).toEqual({ ok: true, attemptId: "attempt-plain" });
    expect(db.inserted[0]).toMatchObject({ amount_cents: 7000, reference_amount_cents: 8000, adjustment_reason: "Loyalty discount" });
    expect(db.inserted[0].internal_note).toBe("Checkout adjusted from $80.00 to $70.00. Reason: Loyalty discount");
  });
  it("tax off: an unchanged price writes the booked price and no reason, even when one was typed", async () => {
    await prepareSessionPaymentChargeAction(form("80.00", "Loyalty discount"));
    expect(db.inserted[0]).toMatchObject({ reference_amount_cents: 8000, adjustment_reason: null });
  });
  it("tax on: the command gets the booked price and the reason", async () => {
    db.taxActive = true;
    await prepareSessionPaymentChargeAction(form("70.00", "Loyalty discount"));
    expect(commandCalls()[0].args).toMatchObject({ p_subtotal_cents: 7000, p_reference_amount_cents: 8000, p_adjustment_reason: "Loyalty discount" });
    db.rpcs.length = 0;
    await prepareSessionPaymentChargeAction(form("80.00"));
    expect(commandCalls()[0].args).toMatchObject({ p_reference_amount_cents: 8000, p_adjustment_reason: null });
  });
  it("tax on: the database's refusal shows the reason message and nothing is inserted", async () => {
    db.taxActive = true;
    db.command = { data: [{ result: "adjustment_reason_required", attempt_id: null, subtotal_cents: null, tax_cents: null, amount_cents: null }], error: null };
    const res = await prepareSessionPaymentChargeAction(form("70.00", "Loyalty discount"));
    expect(res).toEqual({ ok: false, error: ADJUSTMENT_REASON_REQUIRED_ERROR });
    expect(db.inserted).toEqual([]);
  });
});
