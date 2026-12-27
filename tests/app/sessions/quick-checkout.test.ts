import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CheckoutButton } from "@/components/checkout-button";
import { resolveQuickCheckoutContext } from "@/lib/billing/quick-checkout";
import { createClient } from "@/lib/supabase/server";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
const reads = vi.hoisted(() => ({
  settlements: vi.fn(),
  quote: vi.fn(),
  tax: vi.fn(),
  eligibility: vi.fn(),
  price: vi.fn(),
  jurisdiction: vi.fn(),
}));
vi.mock("@/lib/billing/appointment-settlement", () => ({
  getAppointmentSettlements: reads.settlements,
  resolveAppointmentQuotedAmountCents: reads.quote,
}));
vi.mock("@/lib/billing/tax/sale-tax-rate-server", () => ({ getAppointmentSaleTax: reads.tax }));
vi.mock("@/lib/billing/session-payment-eligibility", () => ({ getSessionPaymentEligibility: reads.eligibility }));
vi.mock("@/lib/billing/authoritative-session-payment", () => ({ getAuthoritativeSessionPaymentAmount: reads.price }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: reads.jurisdiction }));

const eligible = { eligible: true, existingAttempts: [], card: null, client: null };
const args = { studioId: "studio", appointmentId: "appointment", studioTimezone: "America/Toronto", viewerIsOwner: true };
const visit = { id: "appointment", client_id: "client", status: "completed" };
const emptySettlement = { ok: true, byAppointmentId: new Map() };

beforeEach(() => {
  reads.settlements.mockReset().mockResolvedValue(emptySettlement);
  reads.quote.mockReset().mockResolvedValue(9000);
  reads.tax.mockReset().mockResolvedValue({ kind: "off" });
  reads.eligibility.mockReset().mockResolvedValue(eligible);
  reads.price.mockReset().mockResolvedValue({ ok: false });
  reads.jurisdiction.mockReset().mockResolvedValue({ ok: true, jurisdiction: { currency: "cad" } });
});

function hold<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { release = resolve; });
  return { promise, release };
}

function mockCheckoutRows(session: { id: string } | null, appt: typeof visit | null = visit) {
  const sessionRead = vi.fn(async () => ({ data: session ? [session] : [], error: null }));
  vi.mocked(createClient).mockResolvedValue({
    from(table: string) {
      const query = {
        select: () => query, eq: () => query, is: () => query, neq: () => query, order: () => query,
        maybeSingle: async () => ({ data: table === "appointments" ? appt : null, error: null }),
        then: (resolve: (v: unknown) => unknown) => sessionRead().then(resolve),
      };
      return query;
    },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
  return sessionRead;
}

it("overlaps independent reads while keeping appointment, settlement and chart gates", async () => {
  const sessionRead = mockCheckoutRows({ id: "session" });
  const settlement = hold<typeof emptySettlement>();
  const quote = hold<number>();
  const eligibility = hold<typeof eligible>();
  reads.settlements.mockReturnValueOnce(settlement.promise);
  reads.quote.mockReturnValueOnce(quote.promise);
  reads.eligibility.mockReturnValueOnce(eligibility.promise);
  const pending = resolveQuickCheckoutContext(args);
  try {
    await vi.waitFor(() => expect(reads.settlements).toHaveBeenCalled());
    expect(reads.quote).not.toHaveBeenCalled();
    expect(reads.tax).not.toHaveBeenCalled();
    expect(sessionRead).not.toHaveBeenCalled();
    settlement.release(emptySettlement);
    await vi.waitFor(() => expect(reads.quote).toHaveBeenCalled());
    expect(reads.tax).toHaveBeenCalledWith("studio", "appointment");
    expect(sessionRead).toHaveBeenCalled();
    expect(reads.eligibility).not.toHaveBeenCalled();
    quote.release(9000);
    await vi.waitFor(() => expect(reads.eligibility).toHaveBeenCalledWith({ studioId: "studio", sessionId: "session" }));
    expect(reads.price).toHaveBeenCalledWith({ studioId: "studio", sessionId: "session", studioTimezone: "America/Toronto", viewerIsOwner: true });
    expect(reads.jurisdiction).toHaveBeenCalledWith("studio");
  } finally {
    settlement.release(emptySettlement);
    quote.release(9000);
    eligibility.release(eligible);
  }
  expect(await pending).toMatchObject({
    ok: true, sessionId: "session", eligibility: eligible,
    settlement: { quotedAmountCents: 9000, currency: "cad", saleTax: { kind: "off" } },
  });
});

it("does not start checkout data reads for a missing scoped appointment", async () => {
  const sessionRead = mockCheckoutRows(null, null);
  expect(await resolveQuickCheckoutContext(args)).toMatchObject({ ok: false, settlement: null });
  expect(reads.settlements).not.toHaveBeenCalled();
  expect(reads.quote).not.toHaveBeenCalled();
  expect(reads.tax).not.toHaveBeenCalled();
  expect(sessionRead).not.toHaveBeenCalled();
});

it("returns the settlement failure before starting checkout details", async () => {
  const sessionRead = mockCheckoutRows({ id: "session" });
  reads.settlements.mockResolvedValueOnce({ ok: false });
  expect(await resolveQuickCheckoutContext(args)).toMatchObject({ ok: false, settlement: null, retryable: true });
  expect(reads.quote).not.toHaveBeenCalled();
  expect(reads.tax).not.toHaveBeenCalled();
  expect(sessionRead).not.toHaveBeenCalled();
});

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const RESOLVER = read("lib/billing/quick-checkout.ts");
const ACTION = read("app/(app)/quick-checkout-actions.ts");
const MODAL = read("components/quick-checkout-modal.tsx");
const BUTTON = read("components/checkout-button.tsx");
const CAL = read("app/(app)/calendar/[id]/page.tsx");
it.each([true, false])("keeps settlement closed only when the chart lookup fails (failed: %s)", async failed => {
  const appt = { id: "appointment", client_id: "client", status: "completed" };
  vi.mocked(createClient).mockResolvedValue({
    from() {
      const query = {
        select: () => query, eq: () => query, is: () => query, neq: () => query, order: () => query,
        maybeSingle: async () => ({ data: appt }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: failed ? null : [], error: failed ? { code: "timeout" } : null }),
      };
      return query;
    },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
  const ctx = await resolveQuickCheckoutContext({ studioId: "studio", appointmentId: "appointment", studioTimezone: "America/Toronto", viewerIsOwner: true });
  expect(ctx.ok).toBe(false);
  if (failed) {
    expect(ctx).toMatchObject({ retryable: true, settlement: null });
  } else {
    expect(ctx).toMatchObject({ clientId: "client", settlement: { appointmentId: "appointment", canRecord: true, quotedAmountCents: 9000 } });
  }
});
it("a charted visit's settlement carries the studio currency, so Checkout names it", async () => {
  const rows: Record<string, unknown> = { appointments: { id: "appointment", client_id: "client", status: "completed" }, sessions: { id: "session" } };
  vi.mocked(createClient).mockResolvedValue({
    from(table: string) {
      const query = {
        select: () => query, eq: () => query, is: () => query, neq: () => query, order: () => query,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: [rows[table]], error: null }),
      };
      return query;
    },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
  const ctx = await resolveQuickCheckoutContext({ studioId: "studio", appointmentId: "appointment", studioTimezone: "America/Toronto", viewerIsOwner: true });
  expect(ctx).toMatchObject({ ok: true, sessionId: "session", settlement: { appointmentId: "appointment", currency: "cad" } });
});
describe("resolver reuses the existing eligibility + amount path (no duplicated payment logic)", () => {
  it("delegates to getSessionPaymentEligibility + the SHARED authoritative loader", () => {
    expect(RESOLVER).toMatch(/getSessionPaymentEligibility\(\{/);
    expect(RESOLVER).toMatch(/getAuthoritativeSessionPaymentAmount\(/);
    expect(RESOLVER).not.toMatch(/resolveSessionPaymentDefault/);
    expect(RESOLVER).not.toMatch(/resolveAuthoritativeSessionPaymentAmount\(/);
  });
  it("is session-scoped: requires a session for the appointment, else returns an ineligible reason", () => {
    expect(RESOLVER).toMatch(/visitPaymentChart\(supabase, args\)/);
    expect(RESOLVER).toMatch(/No treatment session for this appointment yet/);
  });
  it("reads the appointment studio-scoped (no client-supplied studio/amount/status trusted)", () => {
    expect(RESOLVER).toMatch(/\.eq\("studio_id", args\.studioId\)/);
    expect(RESOLVER).toMatch(/\.eq\("id", args\.appointmentId\)/);
    expect(RESOLVER).toMatch(/Appointment not found in this studio/);
  });
  it("never charges, writes, or mutates — read-only resolution", () => {
    expect(RESOLVER).not.toMatch(/\.insert\(|\.update\(|\.delete\(|\.upsert\(/);
    expect(RESOLVER).not.toMatch(/@stripe\/|paymentIntents\.|charges\.|refunds\./);
  });
});
describe("action derives auth server-side (no client trust)", () => {
  it("resolves practitioner + studio from getCurrentPractitionerWithStudio", () => {
    expect(ACTION).toMatch(/getCurrentPractitionerWithStudio\(\)/);
    expect(ACTION).toMatch(/studioId: studio\.id/);
    expect(ACTION).toMatch(/isOwner: practitioner\.role === "owner"/);
  });
  it("passes only the appointment id from the client; studio is server-derived", () => {
    expect(ACTION).toMatch(/appointmentId: typeof appointmentId === "string"/);
    expect(ACTION).not.toMatch(/studioId:\s*appointmentId/);
    expect(ACTION).toMatch(/studioId: studio\.id/);
  });
});
describe("modal reuses the existing card + actions (single hardened payment path)", () => {
  it("does NOT reimplement any Stripe / charge / refund logic", () => {
    expect(MODAL).not.toMatch(/@stripe\/|paymentIntents\.|charges\.|refunds\.|amount_cents/);
  });
  it("is charting-independent: closes to finish charting later, never finalizes", () => {
    expect(MODAL).toMatch(/finish charting later/);
    expect(MODAL).not.toMatch(/finaliz|record_status|markAppointmentComplete|session_block/i);
  });
  it("shows the ineligible reason + a link into the existing charting workflow", () => {
    expect(MODAL).toMatch(/quick-checkout-ineligible/);
    expect(MODAL).toMatch(/\/clients\/\$\{ctx\.clientId\}/);
  });
});
describe("entry point is completed-appointment only", () => {
  it("the button renders only for completed appointments", () => {
    expect(BUTTON).toMatch(/if \(status !== "completed"\) return null/);
    expect(BUTTON).toMatch(/data-testid="checkout-button"/);
    for (const variant of ["primary", "compact"] as const) {
      const html = renderToStaticMarkup(createElement(CheckoutButton, { appointmentId: "a", status: "completed", variant }));
      expect(html).toMatch(/<button[^>]*data-testid="checkout-button"[^>]*class="[^"]*min-h-\[44px\]/);
    }
    expect(renderToStaticMarkup(createElement(CheckoutButton, { appointmentId: "a", status: "confirmed" }))).toBe("");
  });
  it("there is a single checkout flow (calendar reuses the shared component)", () => {
    expect(CAL).not.toMatch(/prepareSessionPaymentChargeAction|executeSessionPaymentChargeAction/);
  });
});
