import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CheckoutButton } from "@/components/checkout-button";
import { resolveQuickCheckoutContext } from "@/lib/billing/quick-checkout";
import { createClient } from "@/lib/supabase/server";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/billing/appointment-settlement", () => ({
  getAppointmentSettlements: async () => ({ ok: true, byAppointmentId: new Map() }),
  resolveAppointmentQuotedAmountCents: async () => 9000,
}));
vi.mock("@/lib/billing/tax/sale-tax-rate-server", () => ({ getAppointmentSaleTax: async () => ({ kind: "off" }) }));
vi.mock("@/lib/billing/session-payment-eligibility", () => ({ getSessionPaymentEligibility: async () => ({ eligible: true, existingAttempts: [], card: null, client: null }) }));
vi.mock("@/lib/billing/authoritative-session-payment", () => ({ getAuthoritativeSessionPaymentAmount: async () => ({ ok: false }) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { currency: "cad" } }),
}));
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const RESOLVER = read("lib/billing/quick-checkout.ts");
const ACTION = read("app/(app)/quick-checkout-actions.ts");
const MODAL = read("components/quick-checkout-modal.tsx");
const BUTTON = read("components/checkout-button.tsx");
const CAL = read("app/(app)/calendar/[id]/page.tsx");
it.each([true, false])("keeps settlement closed only when the chart lookup fails (failed: %s)", async failed => {
  const appt = { id: "appointment", client_id: "client", status: "completed" };
  vi.mocked(createClient).mockResolvedValue({
    from(table: string) {
      const query = {
        select: () => query, eq: () => query, is: () => query, order: () => query, limit: () => query,
        maybeSingle: async () => table === "appointments" ? { data: appt } : { data: null, error: failed ? { code: "timeout" } : null },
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
        select: () => query, eq: () => query, is: () => query, order: () => query, limit: () => query,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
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
    expect(RESOLVER).toMatch(/from\("sessions"\)/);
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
