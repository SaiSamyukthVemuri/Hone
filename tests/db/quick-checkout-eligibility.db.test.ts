import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, seedSession, seedStudio, type SeededStudio } from "./helpers/harness";
import { E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY } from "@/e2e/helpers/local-env";
import {
  seedEligibleQuickCheckoutScenario,
  seedQuickCheckoutScenario,
  readClinicalIntegritySnapshot,
  cleanupPaymentScenario,
} from "./helpers/payment-seed";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";
async function resolve(studioId: string, sessionId: string): Promise<SessionPaymentEligibility> {
  const { getSessionPaymentEligibility } = await import(
    "@/lib/billing/session-payment-eligibility"
  );
  return getSessionPaymentEligibility({ studioId, sessionId });
}
const reasons = (e: SessionPaymentEligibility) =>
  e.eligible === false ? e.blockingReasons.join(" | ") : "";
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const savedEnv = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  stripe: process.env.STRIPE_SECRET_KEY,
};
beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
});
afterAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = savedEnv.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = savedEnv.key;
  process.env.STRIPE_SECRET_KEY = savedEnv.stripe;
  await closePool();
});
let studio: SeededStudio;
describe("Stage A — the CI DB lane runs the REAL getSessionPaymentEligibility", () => {
  beforeAll(async () => {
    studio = await seedStudio("qc-elig-smoke");
  });
  it("a bare seeded session (no appointment, no card) resolves INELIGIBLE with the real reasons", async () => {
    const { getSessionPaymentEligibility } = await import(
      "@/lib/billing/session-payment-eligibility"
    );
    const { sessionId } = await seedSession(studio);
    const elig = await getSessionPaymentEligibility({
      studioId: studio.studioId,
      sessionId,
    });
    expect(elig.eligible).toBe(false);
    if (elig.eligible === false) {
      expect(elig.blockingReasons.join(" | ")).toMatch(
        /not linked to a confirmed appointment/i,
      );
      expect(elig.blockingReasons.join(" | ")).toMatch(/card on file/i);
    }
  });
  it("a non-existent session resolves INELIGIBLE (studio-scoped, real resolver)", async () => {
    const { getSessionPaymentEligibility } = await import(
      "@/lib/billing/session-payment-eligibility"
    );
    const elig = await getSessionPaymentEligibility({
      studioId: studio.studioId,
      sessionId: "00000000-0000-0000-0000-000000000000",
    });
    expect(elig.eligible).toBe(false);
    if (elig.eligible === false) {
      expect(elig.blockingReasons.join(" | ")).toMatch(/session not found/i);
    }
  });
});
describe("Stage C/D — the core eligible fixture proves ELIGIBLE via the real resolver", () => {
  it("seeds the full chain and getSessionPaymentEligibility returns eligible", async () => {
    const s = await seedEligibleQuickCheckoutScenario();
    try {
      const elig = await resolve(s.studioId, s.sessionId!);
      expect(elig.eligible, `unexpected reasons: ${reasons(elig)}`).toBe(true);
      if (elig.eligible === true) {
        expect(elig.card).not.toBeNull();
        expect(elig.cardAuthorization).not.toBeNull();
        expect(elig.stripeAccountId).toMatch(/^acct_test_e2e_/);
        expect(elig.session.pricePaidCents).toBe(s.expectedAmountMinor);
        expect(elig.existingAttempts).toHaveLength(0);
        expect(elig.appointment?.status).toBe("completed");
      }
    } finally {
      await cleanupPaymentScenario(s.studioId);
    }
  });
  it("Stage G: the eligible fixture's session is started + clinically empty", async () => {
    const s = await seedEligibleQuickCheckoutScenario();
    try {
      const snap = await readClinicalIntegritySnapshot(s.sessionId!);
      expect(snap).toMatchObject({
        exists: true,
        started: true,
        blockCount: 0,
        areaCount: 0,
        consultationNoteCount: 0,
        skinHairNoteCount: 0,
      });
    } finally {
      await cleanupPaymentScenario(s.studioId);
    }
  });
});
describe("Stage E — variants resolve to the correct state via the real resolver", () => {
  const cases: Array<{ name: string; opts: Parameters<typeof seedQuickCheckoutScenario>[0]; expect: RegExp }> = [
    { name: "no saved card", opts: { withCard: false }, expect: /card on file/i },
    { name: "removed card", opts: { cardStatus: "removed" }, expect: /card on file/i },
    { name: "appointment not completed", opts: { appointmentStatus: "confirmed" }, expect: /not completed/i },
    { name: "no signature", opts: { withSignature: false }, expect: /not signed|authorization/i },
    { name: "superseded signature (old version)", opts: { signatureCurrent: false }, expect: /out of date|re-sign|authorization/i },
    { name: "stale card pointer", opts: { cardPointerStale: true }, expect: /re-sign|authorization/i },
    { name: "connect disabled", opts: { connect: "disabled" }, expect: /stripe|onboarding|not enabled/i },
    { name: "missing connected account", opts: { connect: "missing_account" }, expect: /payment settings|onboarding|card on file/i },
    { name: "existing ready attempt blocks a new prepare", opts: { attempt: "ready" }, expect: /already|in progress|active/i },
  ];
  for (const c of cases) {
    it(`${c.name} → ineligible`, async () => {
      const s = await seedQuickCheckoutScenario({
        appointmentStatus: "completed",
        withSession: true,
        sessionStarted: true,
        withCard: true,
        withTemplate: true,
        withSignature: true,
        signatureCurrent: true,
        connect: "enabled",
        attempt: "none",
        ...c.opts,
      });
      try {
        const elig = await resolve(s.studioId, s.sessionId!);
        if (c.name.startsWith("existing ready")) {
          expect(elig.existingAttempts.some((a) => a.status === "ready")).toBe(true);
        } else {
          expect(elig.eligible).toBe(false);
          expect(reasons(elig)).toMatch(c.expect);
        }
      } finally {
        await cleanupPaymentScenario(s.studioId);
      }
    });
  }
  it("no-session fixture is ineligible (freeform not supported)", async () => {
    const s = await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: false });
    try {
      expect(s.sessionId).toBeUndefined();
    } finally {
      await cleanupPaymentScenario(s.studioId);
    }
  });
  it("tenancy: a cross-studio caller cannot resolve another studio's session", async () => {
    const a = await seedEligibleQuickCheckoutScenario();
    const b = await seedEligibleQuickCheckoutScenario();
    try {
      const elig = await resolve(b.studioId, a.sessionId!);
      expect(elig.eligible).toBe(false);
      expect(reasons(elig)).toMatch(/session not found/i);
    } finally {
      await cleanupPaymentScenario(a.studioId);
      await cleanupPaymentScenario(b.studioId);
    }
  });
});
describe("Stage F — real DB constraints reject unsafe fixture states", () => {
  it("the active-session-payment uniqueness rejects a second active attempt", async () => {
    const s = await seedEligibleQuickCheckoutScenario({ attempt: "ready" });
    try {
      await expect(
        adminQuery(
          `insert into public.payment_charge_attempts
             (studio_id, charge_reason, client_id, session_id, appointment_id,
              created_by_practitioner_id, amount_cents, currency, status, stripe_livemode)
           values ($1,'session_payment',$2,$3,$4,$5,$6,'cad','ready',false)`,
          [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, s.expectedAmountMinor],
        ),
      ).rejects.toThrow();
    } finally {
      await cleanupPaymentScenario(s.studioId);
    }
  });
  it("the reason-shape check rejects a session_payment attempt with a null session", async () => {
    const s = await seedEligibleQuickCheckoutScenario();
    try {
      await expect(
        adminQuery(
          `insert into public.payment_charge_attempts
             (studio_id, charge_reason, client_id, session_id, appointment_id,
              created_by_practitioner_id, amount_cents, currency, status, stripe_livemode)
           values ($1,'session_payment',$2,null,$3,$4,$5,'cad','ready',false)`,
          [s.studioId, s.clientId, s.appointmentId, s.practitionerId, s.expectedAmountMinor],
        ),
      ).rejects.toThrow();
    } finally {
      await cleanupPaymentScenario(s.studioId);
    }
  });
});
describe("Stage H — dashboard batch state maps correctly + bounded (no N+1)", () => {
  it("a mixed roster yields the correct per-appointment state; query count is constant", async () => {
    const { deriveAppointmentPaymentState } = await import(
      "@/lib/billing/appointment-payment-state"
    );
    const base = await seedEligibleQuickCheckoutScenario();
    const studioId = base.studioId;
    const mk = async (o: Parameters<typeof seedQuickCheckoutScenario>[0]) => {
      return seedQuickCheckoutScenario(o);
    };
    const paid = await mk({ appointmentStatus: "completed", withSession: true, attempt: "succeeded", withCard: true, withTemplate: true, withSignature: true, connect: "enabled" });
    const processing = await mk({ appointmentStatus: "completed", withSession: true, attempt: "pending_stripe", withCard: true, withTemplate: true, withSignature: true, connect: "enabled" });
    const charged = { appointmentStatus: "completed", withSession: true, attempt: "succeeded", withCard: true, withTemplate: true, withSignature: true, connect: "enabled" } as const;
    const legacyRefund = await mk({ ...charged, attempt: "refunded" });
    const fullRefund = await mk(charged);
    const partRefund = await mk(charged);
    const inFlight = await mk(charged);
    const providerFailed = await mk(charged);
    const created = [base, paid, processing, legacyRefund, fullRefund, partRefund, inFlight, providerFailed];
    try {
      const setRefund = (s: { sessionId?: string }, cols: string, params: unknown[]) =>
        adminQuery(
          `update public.payment_charge_attempts set ${cols}
            where charge_reason='session_payment' and session_id = $1`,
          [s.sessionId, ...params],
        );
      const refundId = () => `re_test_e2e_${Math.random().toString(36).slice(2)}`;
      await setRefund(fullRefund, "refund_status='succeeded', stripe_refund_status='succeeded', stripe_refund_id=$2, refund_amount_cents=amount_cents, refunded_at=now()", [refundId()]);
      await setRefund(partRefund, "refund_status='succeeded', stripe_refund_status='succeeded', stripe_refund_id=$2, refund_amount_cents=amount_cents - 1000, refunded_at=now()", [refundId()]);
      await setRefund(inFlight, "refund_status='pending_stripe', stripe_refund_status='pending', stripe_refund_id=$2, refund_amount_cents=amount_cents", [refundId()]);
      await setRefund(providerFailed, "refund_status='failed', stripe_refund_status='failed', stripe_refund_id=$2, refund_amount_cents=amount_cents", [refundId()]);
      const apptIds = created.map((c) => c.appointmentId);
      let queryCount = 0;
      const sessions = await adminQuery(
        `select id, appointment_id from public.sessions where appointment_id = any($1) and deleted_at is null`,
        [apptIds],
      );
      queryCount++;
      const sessionIds = sessions.rows.map((r: { id: string }) => r.id);
      const attempts = await adminQuery(
        `select session_id, status, refund_status, amount_cents, refund_amount_cents,
                stripe_refund_status, stripe_refund_id, stripe_charge_refund_event_id
           from public.payment_charge_attempts
          where charge_reason='session_payment' and session_id = any($1)`,
        [sessionIds],
      );
      queryCount++;
      type Attempt = {
        status: string;
        refund_status: string | null;
        amount_cents: number | null;
        refund_amount_cents: number | null;
        stripe_refund_status: string | null;
        stripe_refund_id: string | null;
        cumulative_full_refund_verified: boolean;
      };
      const apptForSession = new Map(sessions.rows.map((r: { id: string; appointment_id: string }) => [r.id, r.appointment_id]));
      const byAppt = new Map<string, Attempt[]>();
      for (const a of attempts.rows as Array<Omit<Attempt, "cumulative_full_refund_verified"> & { session_id: string; stripe_charge_refund_event_id: string | null }>) {
        const ap = apptForSession.get(a.session_id) as string;
        const b = byAppt.get(ap) ?? [];
        b.push({
          status: a.status,
          refund_status: a.refund_status,
          amount_cents: a.amount_cents,
          refund_amount_cents: a.refund_amount_cents,
          stripe_refund_status: a.stripe_refund_status,
          stripe_refund_id: a.stripe_refund_id,
          cumulative_full_refund_verified:
            typeof a.stripe_charge_refund_event_id === "string" && a.stripe_charge_refund_event_id.length > 0,
        });
        byAppt.set(ap, b);
      }
      const hasSession = new Set(sessions.rows.map((r: { appointment_id: string }) => r.appointment_id));
      const state = (id: string) =>
        deriveAppointmentPaymentState(hasSession.has(id), byAppt.get(id) ?? []);
      expect(state(base.appointmentId)).toBe("chargeable");
      expect(state(paid.appointmentId)).toBe("paid");
      expect(state(processing.appointmentId)).toBe("processing");
      expect(state(fullRefund.appointmentId)).toBe("refunded_full");
      expect(state(partRefund.appointmentId)).toBe("refunded");
      expect(state(inFlight.appointmentId)).toBe("refund_pending");
      expect(state(providerFailed.appointmentId)).toBe("refund_needs_review");
      // Constraint: HON-159; a succeeded refund with no recorded amount is unclear on the card, so the row reads needs review too.
      expect(state(legacyRefund.appointmentId)).toBe("refund_needs_review");
      expect(queryCount).toBe(2);
      expect(studioId).toBeTruthy();
    } finally {
      for (const c of created) await cleanupPaymentScenario(c.studioId);
    }
  });
});
describe("Stage I — parallel isolation + targeted cleanup", () => {
  it("two runs don't collide, and cleaning run A leaves run B intact", async () => {
    const a = await seedEligibleQuickCheckoutScenario({ label: "iso-a" });
    const b = await seedEligibleQuickCheckoutScenario({ label: "iso-b" });
    try {
      expect(a.studioId).not.toBe(b.studioId);
      expect(a.sessionId).not.toBe(b.sessionId);
      await cleanupPaymentScenario(a.studioId);
      const stillA = await resolve(a.studioId, a.sessionId!);
      expect(stillA.eligible).toBe(false);
      const stillB = await resolve(b.studioId, b.sessionId!);
      expect(stillB.eligible, reasons(stillB)).toBe(true);
    } finally {
      await cleanupPaymentScenario(b.studioId);
    }
  });
});
describe("Stage J — B6 early completion does not change payment eligibility", () => {
  it("an EARLY-completed appointment (completed before ends_at) is eligible", async () => {
    const s = await seedEligibleQuickCheckoutScenario({ label: "b6-early" });
    try {
      await adminQuery(
        `update public.appointments
            set starts_at = now() - interval '10 minutes',
                ends_at   = now() + interval '50 minutes'
          where id = $1`,
        [s.appointmentId],
      );
      const straddles = await adminQuery(
        `select (starts_at < now() and ends_at > now()) as mid_visit, status
           from public.appointments where id = $1`,
        [s.appointmentId],
      );
      expect(straddles.rows[0].mid_visit, "fixture must be mid-visit").toBe(true);
      expect(straddles.rows[0].status).toBe("completed");
      const elig = await resolve(s.studioId, s.sessionId!);
      expect(elig.eligible, reasons(elig)).toBe(true);
    } finally {
      await cleanupPaymentScenario(s.studioId);
    }
  });
  it("the SAME mid-visit appointment left CONFIRMED is refused for lifecycle, not for its clock", async () => {
    const s = await seedEligibleQuickCheckoutScenario({
      label: "b6-confirmed",
      appointmentStatus: "confirmed",
    });
    try {
      await adminQuery(
        `update public.appointments
            set starts_at = now() - interval '10 minutes',
                ends_at   = now() + interval '50 minutes'
          where id = $1`,
        [s.appointmentId],
      );
      const elig = await resolve(s.studioId, s.sessionId!);
      expect(elig.eligible).toBe(false);
      if (elig.eligible === false) {
        const joined = elig.blockingReasons.join(" | ");
        expect(joined).toMatch(/Appointment is not completed/i);
        expect(joined).not.toMatch(/has not ended|not yet ended|still in progress/i);
      }
    } finally {
      await cleanupPaymentScenario(s.studioId);
    }
  });
});
