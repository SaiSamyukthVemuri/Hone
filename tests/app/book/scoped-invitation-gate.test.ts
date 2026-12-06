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
const BASE_SCENARIO = {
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
const scenario = { ...BASE_SCENARIO };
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
    if (fn === "create_public_appointment" || fn === "create_public_appointment_for_new_client") {
      if (scenario.bookingError) return { data: null, error: scenario.bookingError };
      const converting = fn === "create_public_appointment_for_new_client" && args.p_entry_id != null;
      const created = scenario.bookingResult === "created";
      return {
        data: [
          {
            result: !converting
              ? scenario.bookingResult
              : created ? "created_and_converted" : `appointment:${scenario.bookingResult}`,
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
  Object.assign(scenario, BASE_SCENARIO);
});
afterEach(() => {
  vi.useRealTimers();
});
const REDEEM = "redeem_new_client_waitlist_invitation_verified";
const RESOLVE = "resolve_new_client_waitlist_invitation";
const RETRYABLE = /choose another time|no longer available/i;
const invited = (over: Record<string, string> = {}) =>
  publicBookAppointmentAction(form({ invitation_token: TOKEN, invitation_capability: CAP, ...over }));
const flagOff = () => {
  process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = "some-other-studio";
};
async function refusal(pending: ReturnType<typeof publicBookAppointmentAction>) {
  const out = await pending;
  if (out.ok) throw new Error("expected refusal");
  return out;
}
async function consumedEvent(run: () => Promise<unknown>) {
  const logged: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
    logged.push(String(a[0]));
  });
  await run();
  spy.mockRestore();
  const line = logged.find((l) => l.includes("waitlist_invitation_consumed_without_booking"));
  expect(line, "the consumed-without-booking event must be recorded").toBeTruthy();
  return line as string;
}
const BINDING_REFUSALS: Array<[string, () => void, Record<string, string>?]> = [
  ["an invitation issued by another studio", () => { scenario.studioIdOnInvitation = OTHER_STUDIO_ID; }],
  ["a substituted email — a typed address is not identity", () => {}, { email: "someone.else@example.test" }],
  ["a service the offer does not cover", () => { scenario.scopeServiceId = OTHER_SERVICE_ID; }],
  ["a date outside the offered window", () => Object.assign(scenario, { scopeStart: "2026-11-01", scopeEnd: "2026-11-30" })],
  ["a weekday outside the offer", () => { scenario.scopeWeekdays = [1]; }],
  ...["already_redeemed", "declined", "released", "expired", "invalid_token"].map(
    (code): [string, () => void] => [`a ${code} invitation`, () => { scenario.resolveResult = code; }],
  ),
];
describe.each([
  ["flag ON", () => {}],
  ["flag OFF", flagOff],
])("scoped invitation, waitlist %s — the flag controls admission, never an issued invitation", (_flag, setFlag) => {
  beforeEach(() => setFlag());
  it("refuses a token with NO capability, and consumes nothing", async () => {
    const out = await refusal(publicBookAppointmentAction(form({ invitation_token: TOKEN })));
    expect(out.code).toBe("invitation_refused");
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
  });
  it.each(BINDING_REFUSALS)("refuses %s BEFORE anything is consumed", async (_l, mutate, over) => {
    mutate();
    expect((await refusal(invited(over))).code).toBe("invitation_refused");
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
    expect(dbWrites).toEqual([]);
  });
  it.each(["proof_required", "proof_expired", "proof_invalid", "not_live"])(
    "creates NO appointment when the locked redeem answers %s",
    async (code) => {
      scenario.redeemResult = code;
      expect((await refusal(invited())).code).toBe("invitation_refused");
      expect(booked()).toBe(false);
    },
  );
  it("admits an in-scope invited recipient: resolved, then consumed EXACTLY ONCE, then booked", async () => {
    const out = await invited();
    expect(out.ok).toBe(true);
    expect(rpcCalls.filter((c) => c === REDEEM)).toHaveLength(1);
    expect(rpcCalls.indexOf(RESOLVE)).toBeGreaterThanOrEqual(0);
    expect(rpcCalls.indexOf(RESOLVE)).toBeLessThan(rpcCalls.indexOf(REDEEM));
    expect(rpcCalls.indexOf(REDEEM)).toBeLessThan(bookIndex());
  });
  it("refuses a NON-CONSULTATION service even with a fully valid invitation, consuming nothing", async () => {
    scenario.serviceModality = "laser";
    scenario.serviceName = "Laser — full leg";
    const out = await refusal(invited());
    expect(out.error).toMatch(/must book a consultation/i);
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
    expect(dbWrites).toEqual([]);
  });
});
describe("scoped invitation — refusals, and the gate for callers without an invitation", () => {
  it("creates no appointment when the redeem answers with an unknown code", async () => {
    scenario.redeemResult = "surprise";
    expect((await invited()).ok).toBe(false);
    expect(booked()).toBe(false);
  });
  it("gives every refusal the SAME message, so probing reveals nothing", async () => {
    const messages = new Set<string>();
    for (const [, mutate] of BINDING_REFUSALS.filter(([, , over]) => !over)) {
      Object.assign(scenario, BASE_SCENARIO);
      mutate();
      messages.add((await refusal(invited())).error);
    }
    expect(messages.size).toBe(1);
  });
  it.each([
    ["ON", () => {}, "new_client_waitlist"],
    ["OFF", flagOff, "invitation_refused"],
  ])("a lone capability with the flag %s does not buy the ordinary path", async (_l, setFlag, code) => {
    setFlag();
    expect((await refusal(publicBookAppointmentAction(form({ invitation_capability: CAP })))).code).toBe(code);
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
  });
  it("flag ON + NO credentials: the admission gate is unchanged", async () => {
    expect((await refusal(publicBookAppointmentAction(form()))).code).toBe("new_client_waitlist");
    expect(rpcCalls).toEqual([]);
  });
  it("flag OFF + NO credentials: ordinary public booking, unchanged", async () => {
    flagOff();
    const out = await publicBookAppointmentAction(form());
    expect(out.ok).toBe(true);
    expect(booked()).toBe(true);
    expect(rpcCalls).not.toContain(RESOLVE);
    expect(redeemed()).toBe(false);
  });
  it("never claims the studio is closed to new clients when it is not", async () => {
    flagOff();
    for (const fd of [
      form({ invitation_token: TOKEN }),
      form({ invitation_capability: CAP }),
      form({ invitation_token: TOKEN, invitation_capability: CAP, email: "x@y.test" }),
    ]) {
      expect((await refusal(publicBookAppointmentAction(fd))).code).not.toBe("new_client_waitlist");
    }
  });
  it("leaves an EXISTING client's booking untouched with the flag on", async () => {
    const out = await refusal(publicBookAppointmentAction(form({ client_type: "existing" })));
    expect(rpcCalls).not.toContain(RESOLVE);
    expect(redeemed()).toBe(false);
    expect(out.code).not.toBe("new_client_waitlist");
  });
});
describe("P2-1 — the invitation is spent and the booking did not commit", () => {
  it.each([
    ...[
      "time_unavailable",
      "outside_availability",
      "studio_closed",
      "invalid_time",
      "not_a_public_slot",
      "outside_horizon",
      "public_booking_unavailable",
    ].map((code): [string, Partial<typeof scenario>] => [`booking answers ${code}`, { bookingResult: code }]),
    ["created carries no appointment id", { suppressAppointmentId: true }],
  ])("reports a consumed invitation, not a retryable slot, when %s", async (_l, over) => {
    Object.assign(scenario, over);
    const out = await refusal(invited());
    expect(redeemed()).toBe(true);
    expect(out.code).toBe("invitation_consumed");
    expect(out.error).not.toMatch(RETRYABLE);
  });
  it("a TRANSPORT failure is INDETERMINATE, not spent-with-no-booking", async () => {
    scenario.bookingError = { message: "connection reset" };
    const out = await refusal(invited());
    expect(redeemed()).toBe(true);
    expect(out.code).toBe("invitation_booking_indeterminate");
    expect(out.error).not.toMatch(RETRYABLE);
  });
  it("records the consumed invitation id, and never the token or capability", async () => {
    scenario.bookingResult = "time_unavailable";
    const line = await consumedEvent(() => invited());
    expect(JSON.parse(line)).toMatchObject({ invitationId: "inv-1", code: "time_unavailable" });
    expect(line).not.toContain(TOKEN);
    expect(line).not.toContain(CAP);
  });
  it("still records the consumed-without-booking event when created carries no id", async () => {
    scenario.suppressAppointmentId = true;
    expect(JSON.parse(await consumedEvent(() => invited())).invitationId).toBe("inv-1");
  });
  it("HON-7 R1a: a LOST RACE (the time is no longer free at the pre-command re-check) is coded slot_taken and spends nothing", async () => {
    (globalThis as { __noSlots?: boolean }).__noSlots = true;
    try {
      const out = await refusal(invited());
      expect(out.code).toBe("slot_taken");
      expect(out.error).toMatch(RETRYABLE);
      expect(redeemed()).toBe(false);
      expect(booked()).toBe(false);
    } finally {
      delete (globalThis as { __noSlots?: boolean }).__noSlots;
    }
  });
  it("leaves the ordinary non-invitation booking path untouched", async () => {
    flagOff();
    scenario.bookingResult = "time_unavailable";
    const out = await refusal(publicBookAppointmentAction(form()));
    expect(out.code).toBe("slot_taken");
    expect(out.error).toMatch(RETRYABLE);
  });
});
describe("P2-A — the documented recovery path is the one that exists", () => {
  it("never claims a consumed invitation can be reissued, and names the real recovery path", async () => {
    const { readFileSync } = await import("node:fs");
    for (const path of ["app/book/[slug]/actions.ts", "lib/booking/waitlist-invitation.ts"]) {
      const src = readFileSync(path, "utf8");
      expect(src, `${path} must not claim reissue`).not.toMatch(/which an operator can reissue/i);
      expect(src, `${path} must not claim reissue`).not.toMatch(/find and reissue the offer/i);
    }
    const src = readFileSync("app/book/[slug]/actions.ts", "utf8");
    expect(src).toMatch(/already_redeemed/);
    expect(src).toMatch(/operator surface/i);
  });
});
describe("P2-A — an authorised invitation buys no service exemption", () => {
  it("refuses a DEACTIVATED service, and consumes nothing", async () => {
    scenario.serviceActive = false;
    const out = await refusal(invited());
    expect(out.error).toMatch(/no longer available/i);
    expect(redeemed()).toBe(false);
    expect(booked()).toBe(false);
  });
  it("POSITIVE CONTROL — an unset modality named like a consultation books", async () => {
    scenario.serviceModality = null;
    scenario.serviceName = "New Client Consultation";
    expect((await invited()).ok).toBe(true);
    expect(booked()).toBe(true);
  });
});
