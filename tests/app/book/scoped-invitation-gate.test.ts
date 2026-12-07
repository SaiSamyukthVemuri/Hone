import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { NEW_CLIENT_WAITLIST_SLUGS_ENV } from "@/lib/booking/new-client-waitlist";
const STUDIO_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_STUDIO_ID = "99999999-9999-4999-8999-999999999999";
const SERVICE_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_SERVICE_ID = "77777777-7777-4777-8777-777777777777";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const APPT_ID = "66666666-6666-4666-8666-666666666666";
const SLUG = "waitlisted-studio";
const TOKEN = "a".repeat(64);
const CAP = "b".repeat(64);
const INVITED_EMAIL = "chloe@example.test";
const INVITED_HASH = createHash("sha256").update(INVITED_EMAIL, "utf8").digest("hex");
const START = new Date("2026-10-07T14:00:00.000Z");
const FROZEN_NOW = new Date("2026-10-01T12:00:00.000Z");
const START_ISO = START.toISOString();
const rpcCalls: string[] = [];
const dbWrites: Array<{ table: string; op: string }> = [];
const scenario = {
  serviceModality: "consultation" as string | null,
  serviceName: "Consultation",
  serviceActive: true,
  resolveResult: "live" as string,
  studioIdOnInvitation: STUDIO_ID,
  scopeServiceId: SERVICE_ID,
  scopeStart: "2026-10-01",
  scopeEnd: "2026-10-31",
  scopeWeekdays: null as number[] | null,
  redeemResult: "redeemed" as string,
  bookingResult: "created" as string,
  bookingError: null as { message: string } | null,
  suppressAppointmentId: false,
};
function makeChain(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain as never;
  let insertedClient = false;
  const result = () => {
    if (table === "services") return { count: 3, data: [], error: null };
    if (table === "studio_availability_default") {
      return {
        data: [
          { is_open: true, open_time: "09:00", close_time: "17:00" },
          { is_open: true, open_time: "09:00", close_time: "17:00" },
        ],
        error: null,
      };
    }
    return { data: null, error: null, count: 0 };
  };
  Object.assign(chain, {
    select: self, eq: self, is: self, not: self, in: self, order: self, limit: self,
    insert: () => { dbWrites.push({ table, op: "insert" }); if (table === "clients") insertedClient = true; return chain; },
    update: () => { dbWrites.push({ table, op: "update" }); return chain; },
    delete: () => { dbWrites.push({ table, op: "delete" }); return chain; },
    upsert: () => { dbWrites.push({ table, op: "upsert" }); return chain; },
    maybeSingle: async () => {
      if (table === "services") {
        if (!scenario.serviceActive) return { data: null, error: null };
        return {
          data: {
            id: SERVICE_ID, studio_id: STUDIO_ID, name: scenario.serviceName,
            modality: scenario.serviceModality, default_duration_minutes: 45,
            active: true,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    single: async () =>
      table === "clients" && insertedClient
        ? {
            data: {
              id: CLIENT_ID, name: "Chloe", email: INVITED_EMAIL,
              phone: null, sms_consent_at: null, sms_opted_out_at: null,
            },
            error: null,
          }
        : { data: null, error: null },
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
  });
  return chain;
}
const admin = {
  from: (table: string) => makeChain(table),
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    rpcCalls.push(fn);
    if (fn === "resolve_new_client_waitlist_invitation") {
      return {
        data: [
          {
            result: scenario.resolveResult,
            invitation_id: "inv-1",
            studio_id: scenario.studioIdOnInvitation,
            entry_id: "entry-1",
            scope_service_id: scenario.scopeServiceId,
            scope_start_date: scenario.scopeStart,
            scope_end_date: scenario.scopeEnd,
            scope_allowed_weekdays: scenario.scopeWeekdays,
            expires_at: "2026-10-31T12:00:00Z",
            recipient_contact_hash: INVITED_HASH,
          },
        ],
        error: null,
      };
    }
    if (fn === "redeem_new_client_waitlist_invitation_verified") {
      return {
        data: [{ result: scenario.redeemResult, studio_id: STUDIO_ID, entry_id: "entry-1" }],
        error: null,
      };
    }
    if (
      fn === "create_public_appointment" ||
      (fn === "create_public_appointment_for_new_client" && args.p_entry_id == null)
    ) {
      if (scenario.bookingError) return { data: null, error: scenario.bookingError };
      return {
        data: [
          {
            result: scenario.bookingResult,
            client_id: (args.p_client_id as string | null) ?? CLIENT_ID,
            appointment_id:
              scenario.bookingResult === "created" && !scenario.suppressAppointmentId
                ? APPT_ID
                : null,
            created_at: new Date().toISOString(),
          },
        ],
        error: null,
      };
    }
    if (fn === "create_public_appointment_for_new_client" && args.p_entry_id != null) {
      if (scenario.bookingError) return { data: null, error: scenario.bookingError };
      const created = scenario.bookingResult === "created";
      return {
        data: [
          {
            result: created ? "created_and_converted" : `appointment:${scenario.bookingResult}`,
            client_id: (args.p_client_id as string | null) ?? CLIENT_ID,
            appointment_id: created && !scenario.suppressAppointmentId ? APPT_ID : null,
            created_at: new Date().toISOString(),
          },
        ],
        error: null,
      };
    }
    return { data: null, error: null };
  },
};
vi.mock("@/lib/booking/new-client-admission", async (orig) => {
  const actual =
    await orig<typeof import("@/lib/booking/new-client-admission")>();
  return {
    ...actual,
    getNewClientAdmissionMode: vi.fn(
      async (studio: { slug: string | null }) =>
        actual.resolveAdmission({
          storedMode: null,
          storedSetAt: null,
          readFailed: false,
          studioSlug: studio.slug,
        }),
    ),
  };
});
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicBooking: async () => ({ allowed: true }),
  limitPublicSlots: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://studio.example.test" }));
vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async () => ({
    id: STUDIO_ID, slug: SLUG, name: "Waitlisted Studio",
    owner_email: "owner@studio.test", timezone: "America/Toronto",
    default_appointment_duration_minutes: 45, buffer_minutes: 0,
    public_booking_horizon_months: 6, send_confirmation_emails: false,
    show_treatment_time_to_clients: false, notify_practitioner_on_new_booking: false,
  }),
}));
vi.mock("@/lib/booking/slots", () => ({
  getAvailableSlots: async () => (globalThis as { __noSlots?: boolean }).__noSlots ? [] : [
    { start: START_ISO, end: new Date(START.getTime() + 45 * 60_000).toISOString() },
  ],
  filterFutureSlots: (s: unknown[]) => s,
}));
vi.mock("@/lib/booking/readiness", () => ({
  isPubliclyBookable: () => true,
  UNAVAILABLE_PUBLIC_BOOKING_MESSAGE: "unavailable",
}));
vi.mock("@/lib/booking/horizon", () => ({
  isWithinPublicBookingHorizon: () => true,
  horizonRangeInStudioTz: () => ({ min: "2020-01-01", max: "2030-01-01" }),
  maxPublicBookingHorizonDays: () => 400,
}));
vi.mock("@/lib/intake/queries", () => ({
  ensureIntakeForClient: async () => ({ id: "intake-1", url: "https://studio.example.test/intake/abc" }),
}));
vi.mock("@/lib/treatment-time/queries", () => ({
  buildTreatmentTimeLine: () => null,
  getTreatmentTimeContextForEmail: async () => ({ sessionCount: 0, totalMinutes: 0 }),
}));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: async () => ({ ok: true }),
  sendBookingNotificationToPractitioner: async () => ({ ok: true }),
  recordEmailAttempt: async () => {},
  logEmailFailure: () => {},
}));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: async () => ({ ok: false, skipped: true }),
}));
vi.mock("@/lib/conversion/dispatch", () => ({ dispatchBookingConversion: async () => {} }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => {} }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: () => {},
}));
const { publicBookAppointmentAction } = await import("@/app/book/[slug]/actions");
function form(over: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set("slug", SLUG);
  fd.set("service_id", SERVICE_ID);
  fd.set("starts_at", START_ISO);
  fd.set("name", "Chloe");
  fd.set("email", INVITED_EMAIL);
  fd.set("phone", "+15550111");
  fd.set("client_type", "new");
  for (const [k, v] of Object.entries(over)) {
    if (v === "") fd.delete(k);
    else fd.set(k, v);
  }
  return fd;
}
const redeemed = () => rpcCalls.includes("redeem_new_client_waitlist_invitation_verified");
const APPOINTMENT_COMMANDS = [
  "create_public_appointment",
  "create_public_appointment_for_new_client",
];
const bookIndex = () => rpcCalls.findIndex((c) => APPOINTMENT_COMMANDS.includes(c));
const booked = () => bookIndex() > -1;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FROZEN_NOW);
  process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
  rpcCalls.length = 0;
  dbWrites.length = 0;
  Object.assign(scenario, {
    serviceModality: "consultation",
    serviceName: "Consultation",
    serviceActive: true,
    resolveResult: "live",
    studioIdOnInvitation: STUDIO_ID,
    scopeServiceId: SERVICE_ID,
    scopeStart: "2026-10-01",
    scopeEnd: "2026-10-31",
    scopeWeekdays: null,
    redeemResult: "redeemed",
    bookingResult: "created",
    bookingError: null,
    suppressAppointmentId: false,
  });
});
afterEach(() => {
  vi.useRealTimers();
});
describe("scoped invitation — bearer possession is not authorisation", () => {
  it("refuses a token with NO capability, and consumes nothing", async () => {
    const out = await publicBookAppointmentAction(form({ invitation_token: TOKEN }));
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("invitation_refused");
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
  });
  it("refuses a capability with no token", async () => {
    const out = await publicBookAppointmentAction(form({ invitation_capability: CAP }));
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("new_client_waitlist");
    expect(redeemed()).toBe(false);
  });
  it("still refuses a new client presenting nothing (existing behaviour intact)", async () => {
    const out = await publicBookAppointmentAction(form());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("new_client_waitlist");
    expect(rpcCalls).toEqual([]);
  });
});
describe("scoped invitation — bindings refuse BEFORE anything is consumed", () => {
  it("refuses an invitation issued by another studio", async () => {
    scenario.studioIdOnInvitation = OTHER_STUDIO_ID;
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(false);
    expect(redeemed()).toBe(false);
  });
  it("refuses a substituted email — a typed address is not identity", async () => {
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP, email: "someone.else@example.test" }),
    );
    expect(out.ok).toBe(false);
    expect(redeemed()).toBe(false);
  });
  it("refuses a service the offer does not cover", async () => {
    scenario.scopeServiceId = OTHER_SERVICE_ID;
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(false);
    expect(redeemed()).toBe(false);
  });
  it.each(["already_redeemed", "declined", "released", "expired", "invalid_token"])(
    "refuses a %s invitation",
    async (code) => {
      scenario.resolveResult = code;
      const out = await publicBookAppointmentAction(
        form({ invitation_token: TOKEN, invitation_capability: CAP }),
      );
      expect(out.ok).toBe(false);
      expect(redeemed()).toBe(false);
    },
  );
  it("gives every refusal the SAME message, so probing reveals nothing", async () => {
    const messages = new Set<string>();
    const cases: Array<() => void> = [
      () => { scenario.studioIdOnInvitation = OTHER_STUDIO_ID; },
      () => { scenario.scopeServiceId = OTHER_SERVICE_ID; },
      () => { scenario.scopeWeekdays = [1]; },
      () => { scenario.resolveResult = "expired"; },
    ];
    for (const mutate of cases) {
      Object.assign(scenario, {
        resolveResult: "live", studioIdOnInvitation: STUDIO_ID,
        scopeServiceId: SERVICE_ID, scopeWeekdays: null,
      });
      mutate();
      const out = await publicBookAppointmentAction(
        form({ invitation_token: TOKEN, invitation_capability: CAP }),
      );
      if (out.ok) throw new Error("expected refusal");
      messages.add(out.error);
    }
    expect(messages.size).toBe(1);
  });
});
describe("scoped invitation — the authorised path", () => {
  it("admits an in-scope invited recipient past the new-client gate", async () => {
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(true);
    expect(redeemed()).toBe(true);
    expect(booked()).toBe(true);
  });
  it("consumes the invitation BEFORE the appointment command", async () => {
    await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    const redeemAt = rpcCalls.indexOf("redeem_new_client_waitlist_invitation_verified");
    const bookAt = bookIndex();
    expect(redeemAt).toBeGreaterThanOrEqual(0);
    expect(bookAt).toBeGreaterThanOrEqual(0);
    expect(redeemAt).toBeLessThan(bookAt);
  });
  it.each(["proof_required", "proof_expired", "proof_invalid", "not_live"])(
    "creates NO appointment when the locked redeem answers %s",
    async (code) => {
      scenario.redeemResult = code;
      const out = await publicBookAppointmentAction(
        form({ invitation_token: TOKEN, invitation_capability: CAP }),
      );
      expect(out.ok).toBe(false);
      if (out.ok) throw new Error("unreachable");
      expect(out.code).toBe("invitation_refused");
      expect(booked()).toBe(false);
    },
  );
  it("creates no appointment when the redeem answers with an unknown code", async () => {
    scenario.redeemResult = "surprise";
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(false);
    expect(booked()).toBe(false);
  });
});
describe("P2-B — the flag controls admission, never an issued invitation", () => {
  const flagOff = () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "some-other-studio";
  };
  it("PROOF 2 — flag OFF + valid in-scope invitation: still authorised, still consumed", async () => {
    flagOff();
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(true);
    expect(rpcCalls).toContain("resolve_new_client_waitlist_invitation");
    expect(redeemed()).toBe(true);
    expect(booked()).toBe(true);
  });
  it("PROOF 2 — consumed EXACTLY ONCE, and before the appointment", async () => {
    flagOff();
    await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    const redeems = rpcCalls.filter(
      (c) => c === "redeem_new_client_waitlist_invitation_verified",
    );
    expect(redeems).toHaveLength(1);
    expect(rpcCalls.indexOf("redeem_new_client_waitlist_invitation_verified")).toBeLessThan(
      bookIndex(),
    );
  });
  it("PROOF 2 — the RECIPIENT is still checked with the flag off", async () => {
    flagOff();
    const out = await publicBookAppointmentAction(
      form({
        invitation_token: TOKEN,
        invitation_capability: CAP,
        email: "someone.else@example.test",
      }),
    );
    expect(out.ok).toBe(false);
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
  });
  it("PROOF 3 — flag OFF + OUT-OF-SCOPE slot: refused, no appointment", async () => {
    flagOff();
    scenario.scopeWeekdays = [1];
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("invitation_refused");
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
    expect(dbWrites).toEqual([]);
  });
  it("PROOF 5 — flag OFF + NO credentials: ordinary public booking, unchanged", async () => {
    flagOff();
    const out = await publicBookAppointmentAction(form());
    expect(out.ok).toBe(true);
    expect(booked()).toBe(true);
    expect(rpcCalls).not.toContain("resolve_new_client_waitlist_invitation");
    expect(redeemed()).toBe(false);
  });
  it("PROOF 7 — a BEARER token alone still cannot book with the flag off", async () => {
    flagOff();
    const out = await publicBookAppointmentAction(form({ invitation_token: TOKEN }));
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("invitation_refused");
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
  });
  it("PROOF 7 — a lone capability does not buy the ordinary path with the flag off", async () => {
    flagOff();
    const out = await publicBookAppointmentAction(form({ invitation_capability: CAP }));
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("invitation_refused");
    expect(booked()).toBe(false);
  });
});
describe("scoped invitation — the gate is not weakened for anyone else", () => {
  it("leaves an EXISTING client's booking untouched with the flag on", async () => {
    const out = await publicBookAppointmentAction(form({ client_type: "existing" }));
    expect(rpcCalls).not.toContain("resolve_new_client_waitlist_invitation");
    expect(redeemed()).toBe(false);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).not.toBe("new_client_waitlist");
  });
});
describe("P2-1 — the invitation is spent and the booking did not commit", () => {
  const RETRYABLE = /choose another time|no longer available/i;
  it.each([
    "time_unavailable",
    "outside_availability",
    "studio_closed",
    "invalid_time",
    "not_a_public_slot",
    "outside_horizon",
    "public_booking_unavailable",
  ])("reports a consumed invitation, not a retryable slot, when booking answers %s", async (code) => {
    scenario.bookingResult = code;
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(redeemed()).toBe(true);
    expect(out.code).toBe("invitation_consumed");
    expect(out.error).not.toMatch(RETRYABLE);
    expect(out.code).not.toBe("slot_taken");
  });
  it("a TRANSPORT failure is INDETERMINATE, not spent-with-no-booking", async () => {
    scenario.bookingError = { message: "connection reset" };
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(redeemed()).toBe(true);
    expect(out.code).toBe("invitation_booking_indeterminate");
    expect(out.code).not.toBe("invitation_consumed");
    expect(out.error).not.toMatch(RETRYABLE);
  });
  it("records the consumed invitation id, and never the token or capability", async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
      logged.push(String(a[0]));
    });
    scenario.bookingResult = "time_unavailable";
    await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    spy.mockRestore();
    const line = logged.find((l) => l.includes("waitlist_invitation_consumed_without_booking"));
    expect(line, "the consumed-without-booking event must be recorded").toBeTruthy();
    const event = JSON.parse(line as string);
    expect(event.invitationId).toBe("inv-1");
    expect(event.code).toBe("time_unavailable");
    expect(line).not.toContain(TOKEN);
    expect(line).not.toContain(CAP);
  });
  it("HON-7 R1a: a LOST RACE (the time is no longer free at the pre-command re-check) is coded slot_taken and spends nothing", async () => {
    (globalThis as { __noSlots?: boolean }).__noSlots = true;
    try {
      const out = await publicBookAppointmentAction(
        form({ invitation_token: TOKEN, invitation_capability: CAP }),
      );
      expect(out.ok).toBe(false);
      if (out.ok) throw new Error("unreachable");
      expect(out.code).toBe("slot_taken");
      expect(out.error).toMatch(RETRYABLE);
      expect(redeemed()).toBe(false);
      expect(booked()).toBe(false);
    } finally {
      delete (globalThis as { __noSlots?: boolean }).__noSlots;
    }
  });
  it("leaves the ordinary non-invitation booking path untouched", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "some-other-studio";
    scenario.bookingResult = "time_unavailable";
    const out = await publicBookAppointmentAction(form());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("slot_taken");
    expect(out.error).toMatch(RETRYABLE);
  });
});
describe("P3-A — an internally inconsistent booking command still fails closed", () => {
  it("reports the consumed invitation when created carries no appointment id", async () => {
    scenario.suppressAppointmentId = true;
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(redeemed()).toBe(true);
    expect(out.code).toBe("invitation_consumed");
    expect(out.error).not.toMatch(/choose another time|no longer available/i);
  });
  it("still records the consumed-without-booking event in that case", async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
      logged.push(String(a[0]));
    });
    scenario.suppressAppointmentId = true;
    await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    spy.mockRestore();
    const line = logged.find((l) => l.includes("waitlist_invitation_consumed_without_booking"));
    expect(line, "the event must fire for created-without-id too").toBeTruthy();
    expect(JSON.parse(line as string).invitationId).toBe("inv-1");
  });
});
describe("P2-A — an authorised invitation buys no service exemption", () => {
  it("refuses a NON-CONSULTATION service even with a fully valid invitation", async () => {
    scenario.serviceModality = "laser";
    scenario.serviceName = "Laser — full leg";
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.error).toMatch(/must book a consultation/i);
    expect(booked()).toBe(false);
  });
  it("does NOT consume the invitation on that refusal", async () => {
    scenario.serviceModality = "laser";
    await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(redeemed()).toBe(false);
    expect(dbWrites).toEqual([]);
  });
  it("refuses a DEACTIVATED service, and consumes nothing", async () => {
    scenario.serviceActive = false;
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP }),
    );
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.error).toMatch(/no longer available/i);
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
  });
});
