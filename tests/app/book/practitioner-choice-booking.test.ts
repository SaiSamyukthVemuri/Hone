// ===========================================================================
// HON-48 -- the public "choose a practitioner" step, through the REAL server
// actions against an in-memory admin client (harness shape copied from
// client-self-service-booking.test.ts). Synthetic data only.
//
// No preference keeps today's commands. A named practitioner must be one the
// database's options function offers, commits through the v2 commands, and a
// command refusal of the choice maps to one plain sentence. The slot engine is
// asked about that practitioner (it ignores it while capacity is off).
// ===========================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ===========================================================================
// BOOK-01 Tranche 1 — behavioural proof that a COMMITTED public booking leaves
// the client with a working management path, and that the copy stays truthful.
// ===========================================================================
//
// These are NOT source greps. The real server action runs against an in-memory
// fake, and the assertions are about the value it returns and the payloads it
// hands to every logging / analytics / bookkeeping collaborator.
//
// THE INVARIANT. Before this change the action returned `{ ok: true,
// appointmentId }` while holding a valid `/manage/<token>` URL in memory, and
// the confirmation card told the client their cancel/reschedule links were in
// an email that may never have arrived. The raw token is a one-time in-memory
// secret — only its SHA-256 is persisted — so discarding it discarded the
// client's in-band route to their own appointment.
//
// THE SECRECY WALL. The management URL is bearer authority. It may reach the
// authorised browser that just created the appointment and NOTHING else: not
// the database in plaintext, not a log line, not an analytics event, not an ops
// alert, not an audit row, not an error message. Every collaborator payload is
// captured below and swept for the raw token extracted from the returned URL.
//
// WHAT THIS DOES NOT CLAIM. If the process dies after the COMMIT but before the
// HTTP response reaches the browser, there is no response to carry the link.
// That case is covered by the pre-existing recovery paths (the authenticated
// client portal and the 24h/2h reminder passes, both of which mint a stateless
// HMAC management token from the appointment id), not by this response.

const STUDIO_ID = "22222222-2222-4222-8222-222222222222";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const SERVICE_ID = "55555555-5555-4555-8555-555555555555";
const APPT_ID = "66666666-6666-4666-8666-666666666666";
const ORIGIN = "https://studio.example.test";
const EMAIL = "booker@example.test";

// Far-future start so the past-time guard and the horizon check both pass.
const START = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
const START_ISO = START.toISOString();

// --- captured collaborator traffic ----------------------------------------

const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
const consoleErrors: string[] = [];
const analyticsEvents: unknown[] = [];
const emailAttempts: unknown[] = [];
const emailFailures: unknown[] = [];
const conversions: unknown[] = [];
const practitionerNotifications: unknown[] = [];
const smsCalls: unknown[] = [];
const confirmationEmails: unknown[] = [];
const practitionerEmails: unknown[] = [];
const clientUpdates: unknown[] = [];

const scenario = {
  sendConfirmationEmails: true,
  emailOk: true,
  // BOOK-01 P2-A throw injection. Each flag makes one POST-COMMIT dependency
  // raise an unexpected exception. The thrown message deliberately carries a
  // POISON string so the secrecy assertions can prove `err.message` is never
  // recorded — a real template or provider error can carry the recipient
  // address or a URL embedding the raw token.
  originThrows: false,
  intakeThrows: false,
  treatmentTimeThrows: false,
  emailThrows: false,
  attemptWriteThrows: false,
  practitionerNotificationThrows: false,
  practitionerEmailThrows: false,
  revalidateThrows: false,
  showTreatmentTime: false,
  notifyPractitioner: false,
  commandRefuses: false,
  slotError: null as unknown,
  emptySlots: false,
  commandError: null as null | { code: string },
  // HON-47. The studio's persisted self-service flags; absent = today's row.
  flags: {} as Record<string, boolean>,
  // A "new" booking must name a consultation, so the new-client cases set this.
  serviceModality: "consultation" as string,
  // SEC-004. A public submission never attaches to a client on file, so the
  // default is NO match (a plain new client). The matched cases set this.
  clientOnFile: false,
  // HON-48. What the options function returns, and what the command answers.
  offered: [] as Array<{ practitioner_id: string; public_name: string }>,
  commandResult: "created" as string,
  // HON-146. Who the command assigned (the database decides; 0421).
  assignedPractitionerId: "44444444-4444-4444-8444-444444444444",
  // HON-146. The studio's active owners (ids into PRACTITIONER_ROWS), and a failed owners read.
  owners: [] as string[],
  ownersReadFails: false,
};
// HON-146. The practitioner rows the post-commit lookup can find, by id.
const PRACTITIONER_ROWS: Record<string, { id: string; user_id: string; display_name: string; email: string }> = {
  "44444444-4444-4444-8444-444444444444": { id: "44444444-4444-4444-8444-444444444444", user_id: "u-pract", display_name: "Pract", email: "p@example.test" },
  "77777777-7777-4777-8777-777777777777": { id: "77777777-7777-4777-8777-777777777777", user_id: "u-pat-two", display_name: "Pat Two", email: "p2@example.test" },
  "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1": { id: "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1", user_id: "u-olive", display_name: "Olive Owner", email: "owner@example.test" },
  "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2": { id: "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2", user_id: "u-oscar", display_name: "Oscar Owner", email: "owner2@example.test" },
};
const slotCalls: unknown[][] = [];

/** Any real error message could carry a token or address; none may be logged. */
const POISON = "POISONED-secret-token-A1b2C3d4E5f6G7h8I9j0K1l2/manage/LEAKED";
const boom = (what: string) => new Error(`${what} exploded ${POISON}`);

// --- in-memory admin client ------------------------------------------------
//
// The chain is both thenable (for the count/list reads inside
// loadPublicReadiness) and terminal via maybeSingle()/single().

function makeChain(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain as never;
  const eqs: Record<string, unknown> = {};
  const result = () => {
    if (table === "services") {
      // Two shapes: the count/head probe in loadPublicReadiness, and the
      // single-service select. maybeSingle() below serves the latter.
      return { count: 3, data: [], error: null };
    }
    if (table === "practitioners" && eqs.role === "owner") {
      // HON-146: the active-owners read behind the owner copy of the new-booking email.
      if (scenario.ownersReadFails) return { data: null, error: { code: "42501" } };
      return { data: scenario.owners.map((id) => PRACTITIONER_ROWS[id]), error: null };
    }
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
    select: self,
    eq: (column: string, value: unknown) => {
      eqs[column] = value;
      return chain as never;
    },
    is: self,
    not: self,
    in: self,
    order: self,
    limit: self,
    insert: (payload: unknown) => {
      if (table === "clients") clientUpdates.push({ op: "insert", payload });
      return chain;
    },
    update: (payload: unknown) => {
      if (table === "clients") clientUpdates.push({ op: "update", payload });
      return chain;
    },
    upsert: (payload: unknown) => {
      clientUpdates.push({ op: "upsert", table, payload });
      return chain;
    },
    single: async () => chain.maybeSingle as never,
    maybeSingle: async () => {
      if (table === "services") {
        return {
          data: {
            id: SERVICE_ID,
            studio_id: STUDIO_ID,
            active: true,
            name: "Consultation",
            default_duration_minutes: 45,
            modality: scenario.serviceModality,
            pre_care_instructions: null,
          },
          error: null,
        };
      }
      if (table === "clients") {
        if (!scenario.clientOnFile) return { data: null, error: null };
        return {
          data: {
            id: CLIENT_ID,
            name: "Booker",
            email: EMAIL,
            phone: "+15555550123",
            sms_consent_at: null,
            sms_opted_out_at: null,
          },
          error: null,
        };
      }
      if (table === "practitioners") {
        return { data: PRACTITIONER_ROWS[eqs.id as string] ?? null, error: null };
      }
      return { data: null, error: null };
    },
    // Thenable so `await admin.from(t).select(...).eq(...)` resolves.
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
  });
  return chain;
}

const admin = {
  from(table: string) {
    return makeChain(table);
  },
  async rpc(fn: string, args: Record<string, unknown>) {
    rpcCalls.push({ fn, args });
    if (fn === "public_booking_practitioner_options_for_service") {
      return { data: scenario.offered, error: null };
    }
    if (
      fn === "create_public_appointment" ||
      fn === "create_public_appointment_for_new_client" ||
      fn === "create_public_appointment_v2" ||
      fn === "create_public_appointment_for_new_client_v2"
    ) {
      if (scenario.commandError) return { data: null, error: scenario.commandError };
      if (scenario.commandResult !== "created") {
        return { data: [{ result: scenario.commandResult }], error: null };
      }
      if (scenario.commandRefuses) {
        return { data: [{ result: "time_unavailable" }], error: null };
      }
      return {
        data: [
          {
            result: "created",
            client_id: CLIENT_ID,
            appointment_id: APPT_ID,
            created_at: new Date().toISOString(),
            starts_at: START_ISO,
            ends_at: new Date(START.getTime() + 45 * 60_000).toISOString(),
            duration_minutes: 45,
            practitioner_id: scenario.assignedPractitionerId,
          },
        ],
        error: null,
      };
    }
    return { data: null, error: null };
  },
};

// HON-146: No preference's database narrowing (0421) is proved against the
// database in tests/db/no-preference-availability.db.test.ts; here it passes the
// mocked slots through.
vi.mock("@/lib/booking/no-preference-slots", () => ({
  narrowToNoPreference: async (_a: unknown, _s: unknown, _v: unknown, _m: unknown, days: Array<{ slots: unknown[] }>) =>
    days.filter((d) => d.slots.length > 0),
}));

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin }));
vi.mock("next/cache", () => ({
  revalidatePath: () => {
    if (scenario.revalidateThrows) throw boom("revalidatePath");
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicBooking: async () => ({ allowed: true }),
  limitPublicSlots: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));
vi.mock("@/lib/app-origin", () => ({
  getRequiredAppOrigin: () => {
    if (scenario.originThrows) throw boom("app origin");
    return ORIGIN;
  },
}));
vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async () => ({
    id: STUDIO_ID,
    name: "Test Studio",
    timezone: "America/Toronto",
    default_appointment_duration_minutes: 45,
    buffer_minutes: 0,
    public_booking_horizon_months: 6,
    send_confirmation_emails: scenario.sendConfirmationEmails,
    show_treatment_time_to_clients: scenario.showTreatmentTime,
    notify_practitioner_on_new_booking: scenario.notifyPractitioner,
    ...scenario.flags,
  }),
}));
vi.mock("@/lib/booking/slots", () => ({
  getAvailableSlots: async (...args: unknown[]) => {
    slotCalls.push(args);
    if (scenario.slotError !== null) throw scenario.slotError;
    return scenario.emptySlots ? [] : [{ start: START_ISO, end: new Date(START.getTime() + 45 * 60_000).toISOString() }];
  },
  filterFutureSlots: (s: unknown[]) => s,
}));
// HON-48 (Codex P2): next-available searches must carry the chosen practitioner.
const rangeCalls: Array<Record<string, unknown>> = [];
vi.mock("@/lib/booking/public-slot-range", () => ({
  loadPublicSlotsByDate: async (_admin: unknown, ctx: Record<string, unknown>) => {
    rangeCalls.push(ctx);
    return { ok: true, byDate: [{ date: "2029-01-02", slots: [] }] };
  },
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
  ensureIntakeForClient: async () => {
    if (scenario.intakeThrows) throw boom("intake");
    return { id: "intake-1", url: `${ORIGIN}/intake/abc` };
  },
}));
vi.mock("@/lib/treatment-time/queries", () => ({
  buildTreatmentTimeLine: () => "Treatment time so far: 1h.",
  getTreatmentTimeContextForEmail: async () => {
    if (scenario.treatmentTimeThrows) throw boom("treatment time");
    return { sessionCount: 1, totalMinutes: 60 };
  },
}));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: async (payload: unknown) => {
    confirmationEmails.push(payload);
    if (scenario.emailThrows) throw boom("confirmation email");
    return scenario.emailOk
      ? { ok: true }
      : { ok: false, error: "provider refused", retryable: true };
  },
  sendBookingNotificationToPractitioner: async (payload: unknown) => {
    practitionerEmails.push(payload);
    if (scenario.practitionerEmailThrows) throw boom("practitioner email");
    return { ok: true };
  },
  recordEmailAttempt: async (
    _admin: unknown,
    appointmentId: string,
    emailType: string,
    success: boolean,
  ) => {
    emailAttempts.push({ appointmentId, emailType, success });
    if (scenario.attemptWriteThrows) throw boom("attempt write");
  },
  logEmailFailure: (payload: unknown) => {
    emailFailures.push(payload);
  },
}));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: async (payload: unknown) => {
    smsCalls.push(payload);
    return { ok: false, skipped: true };
  },
}));
vi.mock("@/lib/conversion/dispatch", () => ({
  dispatchBookingConversion: async (payload: unknown) => {
    conversions.push(payload);
  },
}));
vi.mock("@/lib/analytics/server", () => ({
  captureServerEvent: (payload: unknown) => {
    analyticsEvents.push(payload);
  },
}));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: (payload: unknown) => {
    practitionerNotifications.push(payload);
    if (scenario.practitionerNotificationThrows) throw boom("notification");
  },
}));

function form(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set("slug", "test-studio");
  fd.set("service_id", SERVICE_ID);
  fd.set("starts_at", START_ISO);
  fd.set("name", "Booker");
  fd.set("email", EMAIL);
  // Required for every public submission (actions.ts:433). The existing-client
  // path deliberately never writes it back onto the stored row.
  fd.set("phone", "+15555550123");
  fd.set("client_type", "new");
  fd.set("referral_source", "");
  for (const [k, v] of Object.entries(overrides)) fd.set(k, v);
  return fd;
}

/**
 * Every payload the action handed to a collaborator that PERSISTS, LOGS or
 * EMITS — the surfaces the management URL must never reach.
 *
 * `confirmationEmails` and `smsCalls` are deliberately EXCLUDED: those are the
 * client's own delivery channels and carrying the link is their entire purpose.
 * `practitionerNotifications` IS included — that payload goes to studio staff
 * and to the notifications table, so a management link appearing there would be
 * both a leak and a persistence.
 */
function allEmittedPayloads(): string {
  return JSON.stringify({
    rpcCalls,
    consoleErrors,
    analyticsEvents,
    emailAttempts,
    emailFailures,
    conversions,
    practitionerNotifications,
    clientUpdates,
  });
}

let errSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  rpcCalls.length = 0;
  consoleErrors.length = 0;
  analyticsEvents.length = 0;
  emailAttempts.length = 0;
  emailFailures.length = 0;
  conversions.length = 0;
  practitionerNotifications.length = 0;
  smsCalls.length = 0;
  confirmationEmails.length = 0;
  clientUpdates.length = 0;
  practitionerEmails.length = 0;
  scenario.sendConfirmationEmails = true;
  scenario.emailOk = true;
  scenario.originThrows = false;
  scenario.intakeThrows = false;
  scenario.treatmentTimeThrows = false;
  scenario.emailThrows = false;
  scenario.attemptWriteThrows = false;
  scenario.practitionerNotificationThrows = false;
  scenario.practitionerEmailThrows = false;
  scenario.revalidateThrows = false;
  scenario.showTreatmentTime = false;
  scenario.notifyPractitioner = false;
  scenario.commandRefuses = false;
  scenario.slotError = null; scenario.emptySlots = false; scenario.commandError = null;
  scenario.flags = {};
  scenario.serviceModality = "consultation";
  scenario.clientOnFile = false;
  scenario.offered = [];
  scenario.commandResult = "created";
  scenario.assignedPractitionerId = PRACTITIONER_ID;
  scenario.owners = [];
  scenario.ownersReadFails = false;
  slotCalls.length = 0;
  rangeCalls.length = 0;
  errSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  });
});

afterEach(() => {
  errSpy.mockRestore();
});

async function book(overrides?: Record<string, string>) {
  const { publicBookAppointmentAction } = await import("@/app/book/[slug]/actions");
  return publicBookAppointmentAction(form(overrides));
}

// New-client admission pinned OPEN through the REAL resolver with an initialized
// stored mode, so the "new" case below reaches the existing-client lookup and
// the only rule that can refuse it is HON-47's.
vi.mock("@/lib/booking/new-client-admission", async (orig) => {
  const actual = await orig<typeof import("@/lib/booking/new-client-admission")>();
  return {
    ...actual,
    getNewClientAdmissionMode: async (studio: { slug: string | null }) =>
      actual.resolveAdmission({
        storedMode: "open",
        storedSetAt: "2026-01-01T00:00:00Z",
        readFailed: false,
        studioSlug: studio.slug,
      }),
  };
});


const PRACTITIONER_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_PRACTITIONER_ID = "77777777-7777-4777-8777-777777777777";
const offerBoth = () => {
  scenario.offered = [
    { practitioner_id: PRACTITIONER_ID, public_name: "Pat One" },
    { practitioner_id: OTHER_PRACTITIONER_ID, public_name: "Pat Two" },
  ];
};
const fns = () => rpcCalls.map((c) => c.fn);
const NOT_OFFERED = "That practitioner isn't available for this service. Choose someone else or pick No preference.";

describe("HON-48: No preference commits through the v1 command", () => {
  it("an empty or absent practitioner commits through the v1 command and asks for no list", async () => {
    offerBoth();
    const cases: Record<string, string>[] = [{}, { practitioner_id: "" }];
    for (const overrides of cases) {
      rpcCalls.length = 0;
      const r = await book(overrides);
      expect(r.ok, r.ok ? "" : r.error).toBe(true);
      expect(fns()).toEqual(["create_public_appointment_for_new_client"]);
      expect(rpcCalls[0].args).not.toHaveProperty("p_practitioner_id");
    }
  });
});

describe("HON-146: No preference names the practitioner the command assigned", () => {
  // The database picks who takes a No-preference booking (0421: an eligible
  // practitioner who can take the whole service). Everything after the commit
  // must follow that pick, never "the owner".
  it("the client's confirmation, the staff notification and the practitioner email all follow commandRow.practitioner_id", async () => {
    scenario.assignedPractitionerId = OTHER_PRACTITIONER_ID;
    scenario.notifyPractitioner = true;
    const r = await book();
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(fns()).toEqual(["create_public_appointment_for_new_client"]);
    expect(confirmationEmails).toHaveLength(1);
    expect(confirmationEmails[0]).toMatchObject({ practitionerDisplayName: "Pat Two" });
    expect(practitionerNotifications).toEqual([expect.objectContaining({ practitionerId: OTHER_PRACTITIONER_ID })]);
    expect(practitionerEmails).toEqual([
      expect.objectContaining({ practitionerName: "Pat Two", practitionerEmail: "p2@example.test" }),
    ]);
    expect(JSON.stringify([confirmationEmails, practitionerNotifications, practitionerEmails])).not.toContain("Pract\"");
  });
});

describe("HON-146: the owner copy of a No-preference booking (Sam, 5 Dec)", () => {
  // "keep the owner notification and email without duplicating them when the
  // owner is the assigned practitioner." The in-app notification is ONE row:
  // new_booking rows are studio-wide (scopeNotificationsToViewer), so every owner
  // and the assigned practitioner each see it once. The email goes to the
  // assigned practitioner and to every active owner, one per person.
  const OWNER = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
  const OWNER2 = "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2";
  const sentTo = () =>
    (practitionerEmails as Array<{ practitionerEmail: string; practitionerName: string }>).map((e) => [
      e.practitionerEmail,
      e.practitionerName,
    ]);

  beforeEach(() => {
    scenario.notifyPractitioner = true;
  });

  it("assigned a practitioner: the owner gets 1 email and the practitioner 1; one in-app row", async () => {
    scenario.assignedPractitionerId = OTHER_PRACTITIONER_ID;
    scenario.owners = [OWNER];
    const r = await book();
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(sentTo()).toEqual([
      ["p2@example.test", "Pat Two"],
      ["owner@example.test", "Olive Owner"],
    ]);
    expect(practitionerNotifications).toEqual([expect.objectContaining({ practitionerId: OTHER_PRACTITIONER_ID, eventType: "new_booking" })]);
  });

  it("assigned the owner: 1 email in total, one in-app row", async () => {
    scenario.assignedPractitionerId = OWNER;
    scenario.owners = [OWNER];
    expect((await book()).ok).toBe(true);
    expect(sentTo()).toEqual([["owner@example.test", "Olive Owner"]]);
    expect(practitionerNotifications).toHaveLength(1);
  });

  it("two owners: 1 email each, plus the practitioner", async () => {
    scenario.assignedPractitionerId = OTHER_PRACTITIONER_ID;
    scenario.owners = [OWNER, OWNER2];
    expect((await book()).ok).toBe(true);
    expect(sentTo()).toEqual([
      ["p2@example.test", "Pat Two"],
      ["owner@example.test", "Olive Owner"],
      ["owner2@example.test", "Oscar Owner"],
    ]);
    expect(practitionerNotifications).toHaveLength(1);
  });

  it("two owners, one of them assigned: each owner once", async () => {
    scenario.assignedPractitionerId = OWNER2;
    scenario.owners = [OWNER, OWNER2];
    expect((await book()).ok).toBe(true);
    expect(sentTo()).toEqual([
      ["owner2@example.test", "Oscar Owner"],
      ["owner@example.test", "Olive Owner"],
    ]);
  });

  it("the studio's new-booking toggle off: no staff email at all", async () => {
    scenario.notifyPractitioner = false;
    scenario.assignedPractitionerId = OTHER_PRACTITIONER_ID;
    scenario.owners = [OWNER];
    expect((await book()).ok).toBe(true);
    expect(practitionerEmails).toEqual([]);
  });

  it("a failed owners read still emails the assigned practitioner, and the booking stands", async () => {
    scenario.assignedPractitionerId = OTHER_PRACTITIONER_ID;
    scenario.owners = [OWNER];
    scenario.ownersReadFails = true;
    expect((await book()).ok).toBe(true);
    expect(sentTo()).toEqual([["p2@example.test", "Pat Two"]]);
  });

  it("a NAMED practitioner booking emails only that practitioner, as before", async () => {
    offerBoth();
    scenario.assignedPractitionerId = OTHER_PRACTITIONER_ID;
    scenario.owners = [OWNER];
    const r = await book({ practitioner_id: OTHER_PRACTITIONER_ID });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(sentTo()).toEqual([["p2@example.test", "Pat Two"]]);
  });
});

describe("HON-48: a named practitioner", () => {
  it("one the database offers commits through the v2 new-client command with that id", async () => {
    offerBoth();
    const r = await book({ practitioner_id: PRACTITIONER_ID });
    expect(r.ok, r.ok ? "" : r.error).toBe(true);
    expect(fns()).toEqual([
      "public_booking_practitioner_options_for_service",
      "create_public_appointment_for_new_client_v2",
    ]);
    expect(rpcCalls[1].args.p_practitioner_id).toBe(PRACTITIONER_ID);
    expect(fns()).not.toContain("create_public_appointment_for_new_client");
  });

  it("one the database does not offer is refused before any command or client write", async () => {
    scenario.offered = [{ practitioner_id: OTHER_PRACTITIONER_ID, public_name: "Pat Two" }];
    const r = await book({ practitioner_id: PRACTITIONER_ID });
    expect(r).toEqual({ ok: false, error: NOT_OFFERED });
    expect(fns()).toEqual(["public_booking_practitioner_options_for_service"]);
    expect(clientUpdates).toEqual([]);
  });

  it("nothing is offered while the owner's switch is off, so every named id is refused", async () => {
    scenario.offered = [];
    const r = await book({ practitioner_id: PRACTITIONER_ID });
    expect(r).toEqual({ ok: false, error: NOT_OFFERED });
    expect(fns()).not.toContain("create_public_appointment_for_new_client_v2");
  });

  it("a malformed id is refused without asking the database", async () => {
    const r = await book({ practitioner_id: "not-a-uuid" });
    expect(r).toEqual({ ok: false, error: NOT_OFFERED });
    expect(rpcCalls).toEqual([]);
  });

  it.each(["practitioner_assignment_disabled", "invalid_practitioner", "not_eligible"])(
    "the command refusing with %s tells the visitor to choose again",
    async (code) => {
      offerBoth();
      scenario.commandResult = code;
      const r = await book({ practitioner_id: PRACTITIONER_ID });
      expect(r).toEqual({ ok: false, error: NOT_OFFERED });
      expect(confirmationEmails).toEqual([]);
    },
  );

  it("the time re-check is made for that practitioner", async () => {
    offerBoth();
    await book({ practitioner_id: PRACTITIONER_ID });
    expect(slotCalls).toHaveLength(1);
    expect(slotCalls[0][5]).toBe(PRACTITIONER_ID);
  });
});

describe("HON-48: slot discovery for a named practitioner", () => {
  const slots = async (practitionerId?: string | null) => {
    const { fetchPublicSlotsAction } = await import("@/app/book/[slug]/actions");
    return fetchPublicSlotsAction({
      slug: "test-studio",
      serviceId: SERVICE_ID,
      date: START_ISO.slice(0, 10),
      practitionerId,
    });
  };

  it("No preference asks for studio-wide times and no practitioner list", async () => {
    const r = await slots(null);
    expect(r.ok).toBe(true);
    expect(fns()).not.toContain("public_booking_practitioner_options_for_service");
    expect(slotCalls[0][5]).toBeNull();
  });

  it("an offered practitioner is passed to the slot engine", async () => {
    offerBoth();
    const r = await slots(PRACTITIONER_ID);
    expect(r.ok).toBe(true);
    expect(slotCalls[0][5]).toBe(PRACTITIONER_ID);
  });

  it("a practitioner who is not offered gets no times", async () => {
    const r = await slots(PRACTITIONER_ID);
    expect(r).toEqual({ ok: false, error: NOT_OFFERED });
    expect(slotCalls).toEqual([]);
  });
});

describe("HON-48: next available for a named practitioner (Codex P2)", () => {
  const next = async (practitionerId?: string | null) => {
    const { fetchNextAvailableDateAction } = await import("@/app/book/[slug]/actions");
    return fetchNextAvailableDateAction({
      slug: "test-studio",
      serviceId: SERVICE_ID,
      fromDate: START_ISO.slice(0, 10),
      practitionerId,
    });
  };

  it("No preference searches studio-wide and asks for no practitioner list", async () => {
    expect(await next(null)).toEqual({ ok: true, date: "2029-01-02" });
    expect(fns()).not.toContain("public_booking_practitioner_options_for_service");
    expect(rangeCalls).toHaveLength(1);
    expect(rangeCalls[0].practitionerId ?? null).toBeNull();
  });

  it("an offered practitioner's search is that practitioner's, under the studio's capacity flag", async () => {
    offerBoth();
    scenario.flags = { practitioner_capacity_enabled: true };
    expect(await next(PRACTITIONER_ID)).toEqual({ ok: true, date: "2029-01-02" });
    expect(rangeCalls).toHaveLength(1);
    expect(rangeCalls[0].practitionerId).toBe(PRACTITIONER_ID);
    expect(rangeCalls[0].practitionerCapacityEnabled).toBe(true);
  });

  it("a practitioner who is not offered is refused before any search", async () => {
    expect(await next(PRACTITIONER_ID)).toEqual({ ok: false, error: NOT_OFFERED });
    expect(rangeCalls).toEqual([]);
  });

  it("a malformed id is refused before any search", async () => {
    expect((await next("not-a-uuid")).ok).toBe(false);
    expect(rangeCalls).toEqual([]);
  });
});
