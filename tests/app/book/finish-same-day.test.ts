import { beforeEach, describe, expect, it, vi } from "vitest";

const START = "2027-02-10T15:00:00.000Z";
const END = "2027-02-10T15:45:00.000Z";
const SAME_DAY = "2027-02-10T19:00:00.000Z";

const state = vi.hoisted(() => ({
  access: { kind: "portal", studioId: "studio-s", clientId: "client-c", holdId: null } as Record<string, unknown>,
  rows: [] as Array<Record<string, unknown>>,
  reads: [] as Array<{ table: string; filters: Record<string, unknown> }>,
  sign: vi.fn(),
  book: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/booking/booking-access", () => ({
  requireBookingAccessForAction: async () => ({ ok: true, session: state.access }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const chain = {
        select: () => chain,
        eq: (k: string, v: unknown) => { filters[k] = v; return chain; },
        gte: (k: string, v: unknown) => { filters[`${k} >=`] = v; return chain; },
        lt: () => chain,
        order: () => chain,
        is: () => chain,
        limit: async () => {
          state.reads.push({ table, filters });
          return { data: table === "appointments" ? state.rows : [], error: null };
        },
        maybeSingle: async () => {
          state.reads.push({ table, filters });
          return { data: table === "studios" ? { timezone: "America/Toronto" } : null, error: null };
        },
      };
      return chain;
    },
  }),
}));
vi.mock("@/lib/booking/holds", () => ({
  loadOpenHold: async () => ({ ok: true, hold: { id: "hold-h", startsAt: START, endsAt: END, serviceId: "svc" } }),
}));
vi.mock("@/lib/booking/required-steps", () => ({
  loadPendingBookingSteps: async () => ({
    ok: true,
    steps: { intake: false, consents: [{ id: "t1", templateHash: "h1", form_type: "consent" }], card: false },
  }),
}));
vi.mock("@/lib/consent/sign-consent-form", () => ({ recordConsentSignature: state.sign }));
vi.mock("@/app/intake/[token]/actions", () => ({ submitBookingIntakeAction: vi.fn() }));
vi.mock("@/app/portal/rebook-actions", () => ({ bookAnotherAppointmentAction: state.book }));

const { finishBookingAction } = await import("@/app/book/[slug]/visit/finish/actions");

function form(extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set("holdId", "hold-h");
  fd.set("signature_name", "Synthetic Client");
  fd.set("policy_accepted", "true");
  fd.set("accuracy_confirmed", "true");
  fd.append("template", "t1:h1");
  fd.set("agree_t1", "true");
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  state.access = { kind: "portal", studioId: "studio-s", clientId: "client-c", holdId: null };
  state.rows = [{ id: "appt-existing", starts_at: SAME_DAY, duration_minutes: 30, status: "confirmed" }];
  state.reads.length = 0;
  state.sign.mockReset().mockResolvedValue({ ok: true });
  state.book.mockReset().mockResolvedValue({ ok: true, appointmentId: "new" });
});

describe("HON-301: public booking after sign-in warns before anything is signed", () => {
  it("returns the warning with both times and durations before signing or booking", async () => {
    const out = await finishBookingAction(form());
    expect(out).toMatchObject({
      ok: false,
      code: "same_day",
      sameDay: {
        localDate: "2027-02-10",
        timezone: "America/Toronto",
        proposed: { startsAt: START, durationMinutes: 45 },
        existing: [{ startsAt: SAME_DAY, durationMinutes: 30 }],
      },
    });
    expect(state.sign).not.toHaveBeenCalled();
    expect(state.book).not.toHaveBeenCalled();
  });

  it("Keep both signs and books, and passes the acknowledgement to the confirm action for its recheck", async () => {
    const warned = await finishBookingAction(form());
    if (warned.ok || !("sameDay" in warned)) throw new Error("expected a warning");
    const out = await finishBookingAction(form({ same_day_ack: warned.sameDay.ack }));
    expect(out).toMatchObject({ ok: true });
    expect(state.sign).toHaveBeenCalledTimes(1);
    const booked = state.book.mock.calls[0][0] as FormData;
    expect(booked.get("same_day_ack")).toBe(warned.sameDay.ack);
  });

  it("reads only the signed-in client's appointments", async () => {
    await finishBookingAction(form());
    const read = state.reads.find((r) => r.table === "appointments");
    expect(read?.filters).toMatchObject({ studio_id: "studio-s", client_id: "client-c", status: "confirmed" });
  });

  it("a first-visit capability gets no check, no appointment read and no warning", async () => {
    state.access = { kind: "first_visit", studioId: "studio-s", clientId: "client-c", holdId: "hold-h" };
    const out = await finishBookingAction(form());
    expect(out).toMatchObject({ ok: true });
    expect(state.reads.some((r) => r.table === "appointments")).toBe(false);
  });

  it("no same-day appointment books without a dialog", async () => {
    state.rows = [];
    expect(await finishBookingAction(form())).toMatchObject({ ok: true });
  });
});
