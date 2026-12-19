import { beforeEach, describe, expect, it, vi } from "vitest";
import { utcInstantFromLocal } from "@/lib/booking/tz";

const TZ = "America/Vancouver";
const DAY = "2099-05-04";
const NEXT_DAY = "2099-05-05";
const at = (day: string, hhmm: string) => utcInstantFromLocal(day, hhmm, TZ).toISOString();
const STUDIO = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const OTHER_CLIENT = "77777777-7777-4777-8777-777777777777";
const ORIGINAL_ID = "11111111-1111-4111-8111-111111111111";

const s = vi.hoisted(() => ({
  session: null as null | { kind: string; session?: { studioId: string; clientId: string } },
  rows: [] as Array<Record<string, unknown>>,
  rangeReads: [] as Array<Record<string, unknown>>,
  rpc: vi.fn(),
}));

const ORIGINAL = {
  id: ORIGINAL_ID,
  studio_id: STUDIO,
  client_id: CLIENT,
  practitioner_id: null,
  status: "confirmed",
  starts_at: at(DAY, "09:00"),
  duration_minutes: 45,
  service: { modality: "electrolysis", name: "Synthetic service", price_cents: 1000 },
  studio: { id: STUDIO, slug: "synthetic-studio" },
};

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const filters: Record<string, unknown> = { table };
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (k: string, v: unknown) => { filters[k] = v; return q; },
        is: () => q,
        gte: (k: string, v: unknown) => { filters[`${k} >=`] = v; return q; },
        lt: () => q,
        order: () => q,
        limit: async () => {
          s.rangeReads.push(filters);
          return { data: s.rows, error: null };
        },
        maybeSingle: async () => {
          if (table === "appointments") return { data: filters.cancellation_token_hash ? { id: ORIGINAL_ID } : ORIGINAL, error: null };
          if (table === "studios") return { data: { id: STUDIO, name: "Synthetic Studio", timezone: TZ }, error: null };
          if (table === "clients") return { data: { name: "Synthetic Client", email: "client@example.test", phone: null }, error: null };
          return { data: null, error: null };
        },
      };
      return q;
    },
    rpc: s.rpc,
  }),
}));
vi.mock("@/lib/portal/session", () => ({
  getCurrentPortalSessionState: async () => s.session ?? { kind: "none" },
}));
vi.mock("@/lib/booking/client-self-service-policy-store", () => ({
  loadClientSelfServicePolicy: async () => ({ ok: true, studioName: "Synthetic Studio", policy: { portal: true, cancellation: true, reschedule: true } }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: async () => ({ allowed: true }), RATE_LIMIT_MESSAGE: "rate limited" }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://synthetic.example.test" }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotification: vi.fn() }));
vi.mock("@/lib/intake/queries", () => ({ ensureIntakeForClient: async () => null }));
vi.mock("@/lib/treatment-time/queries", () => ({ buildTreatmentTimeLine: () => null, getTreatmentTimeContextForEmail: async () => null }));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: async () => ({ ok: true }),
  recordEmailAttempt: async () => {},
  logEmailFailure: () => {},
}));
vi.mock("@/lib/sms/send-appointment", () => ({ sendBookingConfirmationSmsToClient: async () => {} }));

const { rescheduleAppointmentViaTokenAction } = await import("@/app/reschedule/[token]/actions");

function form(startsAt: string, extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set("token", "synthetic-raw-token");
  fd.set("starts_at", startsAt);
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

const signedIn = (clientId = CLIENT, studioId = STUDIO) => ({ kind: "active", session: { studioId, clientId } });
const rescheduled = () => s.rpc.mock.calls.filter(([fn]) => fn === "reschedule_appointment_v2").length;

beforeEach(() => {
  s.session = null;
  s.rows = [{ id: "88888888-8888-4888-8888-888888888888", starts_at: at(NEXT_DAY, "10:00"), duration_minutes: 30, status: "confirmed" }];
  s.rangeReads.length = 0;
  s.rpc.mockReset().mockResolvedValue({
    data: [{
      result: "success", original_appointment_id: ORIGINAL_ID, new_appointment_id: "99999999-9999-4999-8999-999999999999",
      studio_id: STUDIO, client_id: CLIENT, service_id: "svc", practitioner_id: null, original_starts_at: ORIGINAL.starts_at,
      starts_at: at(NEXT_DAY, "15:00"), ends_at: at(NEXT_DAY, "15:45"), duration_minutes: 45, created_at: new Date().toISOString(),
      policy_acknowledgement_id: null,
    }],
    error: null,
  });
});

describe("HON-301 client portal rescheduling", () => {
  it("a signed-in client moving onto a booked day sees both times and durations, and nothing moves", async () => {
    s.session = signedIn();
    const out = await rescheduleAppointmentViaTokenAction(form(at(NEXT_DAY, "15:00")));
    expect(out).toMatchObject({
      ok: false,
      code: "same_day",
      sameDay: {
        localDate: NEXT_DAY,
        timezone: TZ,
        proposed: { startsAt: at(NEXT_DAY, "15:00"), durationMinutes: 45 },
        existing: [{ startsAt: at(NEXT_DAY, "10:00"), durationMinutes: 30 }],
      },
    });
    expect(rescheduled()).toBe(0);
  });

  it("Keep both reschedules", async () => {
    s.session = signedIn();
    const warned = await rescheduleAppointmentViaTokenAction(form(at(NEXT_DAY, "15:00")));
    if (warned.ok || !("sameDay" in warned) || !warned.sameDay) throw new Error("expected a warning");
    expect(await rescheduleAppointmentViaTokenAction(form(at(NEXT_DAY, "15:00"), { same_day_ack: warned.sameDay.ack }))).toMatchObject({ ok: true });
    expect(rescheduled()).toBe(1);
  });

  it("the appointment being rescheduled never counts", async () => {
    s.session = signedIn();
    s.rows = [{ id: ORIGINAL_ID, starts_at: at(NEXT_DAY, "09:00"), duration_minutes: 45, status: "confirmed" }];
    expect(await rescheduleAppointmentViaTokenAction(form(at(NEXT_DAY, "15:00")))).toMatchObject({ ok: true });
  });

  it("cancelled appointments never count", async () => {
    s.session = signedIn();
    s.rows = [{ id: "88888888-8888-4888-8888-888888888888", starts_at: at(NEXT_DAY, "10:00"), duration_minutes: 30, status: "cancelled" }];
    expect(await rescheduleAppointmentViaTokenAction(form(at(NEXT_DAY, "15:00")))).toMatchObject({ ok: true });
  });

  it("a move within the same day does not re-warn", async () => {
    s.session = signedIn();
    s.rows = [{ id: "88888888-8888-4888-8888-888888888888", starts_at: at(DAY, "16:00"), duration_minutes: 30, status: "confirmed" }];
    expect(await rescheduleAppointmentViaTokenAction(form(at(DAY, "13:00")))).toMatchObject({ ok: true });
  });
});

describe("HON-301 privacy: nothing before identity verification", () => {
  it.each([
    ["no portal session (link only)", () => null],
    ["a session for another client", () => signedIn(OTHER_CLIENT)],
    ["a session for another studio", () => signedIn(CLIENT, "44444444-4444-4444-8444-444444444444")],
    ["a portal session that could not be read", () => ({ kind: "unavailable" })],
  ])("%s: no read, no warning, and the same response as when no appointment exists", async (_label, session) => {
    s.session = session() as typeof s.session;
    const withSameDay = await rescheduleAppointmentViaTokenAction(form(at(NEXT_DAY, "15:00")));
    expect(s.rangeReads).toHaveLength(0);
    s.rows = [];
    const withoutSameDay = await rescheduleAppointmentViaTokenAction(form(at(NEXT_DAY, "15:00")));
    const shape = (r: object) => {
      const out: Record<string, unknown> = { ...r, manageUrl: "fresh token per call" };
      // Kappa compose: #2301 binds the portal link to the same fresh manage token.
      if (typeof out.portalUrl === "string") out.portalUrl = out.portalUrl.replace(/^\/manage\/[^/]+\//, "/manage/<fresh>/");
      return out;
    };
    expect(shape(withSameDay)).toEqual(shape(withoutSameDay));
    expect(withSameDay).toMatchObject({ ok: true });
    expect(JSON.stringify(withSameDay)).not.toContain(at(NEXT_DAY, "10:00"));
  });

  it("a signed-in read is keyed on the appointment's own client and studio", async () => {
    s.session = signedIn();
    await rescheduleAppointmentViaTokenAction(form(at(NEXT_DAY, "15:00")));
    expect(s.rangeReads).toEqual([expect.objectContaining({ table: "appointments", studio_id: STUDIO, client_id: CLIENT, status: "confirmed" })]);
  });
});
