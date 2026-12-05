import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { NEW_CLIENT_WAITLIST_SLUGS_ENV } from "@/lib/booking/new-client-waitlist";

// Reproductions for the two reviewed findings, written BEFORE the repair.
//   P2-A  a non-array weekday representation is coerced to "every day"
//   P3-A  a refused consume leaves a newly-created client row behind

const STUDIO_ID = "22222222-2222-4222-8222-222222222222";
const SERVICE_ID = "55555555-5555-4555-8555-555555555555";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const APPT_ID = "66666666-6666-4666-8666-666666666666";
const SLUG = "waitlisted-studio";
const TOKEN = "a".repeat(64);
const CAP = "b".repeat(64);
const EMAIL = "chloe@example.test";
const HASH = createHash("sha256").update(EMAIL, "utf8").digest("hex");
const START = new Date("2026-10-07T14:00:00.000Z"); // a WEDNESDAY in Toronto
const START_ISO = START.toISOString();
// Every instant this suite books is ABSOLUTE, and the action refuses a start at
// or before the WALL CLOCK (its public past-time guard, which runs after the
// invitation is authorised). Left unpinned, the fixture expired as the calendar
// caught up with it: from 2026-10-05T14:00Z the two P3-D acceptance controls
// failed on every branch, and four of the five P3-D refusal cases went on
// passing with the element check deleted, because the guard refused them
// instead. `now` is a fixture fact here, before every instant below.
const FROZEN_NOW = new Date("2026-10-01T12:00:00.000Z");

const rpcCalls: string[] = [];
const rpcArgs: Array<{ fn: string; args: Record<string, unknown> }> = [];
const clientWrites: Array<{ table: string; op: string }> = [];
const scenario = { weekdays: null as unknown, redeemResult: "redeemed" as string };

function makeChain(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain as never;
  let inserted = false;
  const result = () => {
    if (table === "services") return { count: 3, data: [], error: null };
    if (table === "studio_availability_default") {
      return { data: [{ is_open: true, open_time: "09:00", close_time: "17:00" },
                       { is_open: true, open_time: "09:00", close_time: "17:00" }], error: null };
    }
    return { data: null, error: null, count: 0 };
  };
  Object.assign(chain, {
    select: self, eq: self, is: self, not: self, in: self, order: self, limit: self,
    insert: () => { clientWrites.push({ table, op: "insert" }); if (table === "clients") inserted = true; return chain; },
    update: () => { clientWrites.push({ table, op: "update" }); return chain; },
    delete: () => { clientWrites.push({ table, op: "delete" }); return chain; },
    upsert: () => { clientWrites.push({ table, op: "upsert" }); return chain; },
    maybeSingle: async () =>
      table === "services"
        ? { data: { id: SERVICE_ID, studio_id: STUDIO_ID, name: "Consultation",
                    modality: "consultation", default_duration_minutes: 45, active: true }, error: null }
        // The studio EXISTS, as it does in production. A missing row is now
        // UNKNOWN admission and refuses every new-client mutation, which is
        // correct and is not what this suite is about: its subject is the
        // invitation weekday authority. `set_at` is stamped so the mode is a
        // persisted OPEN and no env list can perturb it.
        : table === "studios"
          ? { data: { new_client_admission_mode: "open",
                      new_client_admission_mode_set_at: "2026-09-30T12:00:00.000Z" },
              error: null }
          : { data: null, error: null },
    single: async () =>
      table === "clients" && inserted
        ? { data: { id: CLIENT_ID, name: "Chloe", email: EMAIL, phone: null,
                    sms_consent_at: null, sms_opted_out_at: null }, error: null }
        : { data: null, error: null },
    then: (r: (v: unknown) => unknown) => Promise.resolve(result()).then(r),
  });
  return chain;
}

const admin = {
  from: (t: string) => makeChain(t),
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    rpcCalls.push(fn);
    rpcArgs.push({ fn, args });
    if (fn === "resolve_new_client_waitlist_invitation") {
      return { data: [{ result: "live", invitation_id: "inv-1", studio_id: STUDIO_ID,
        entry_id: "entry-1", scope_service_id: SERVICE_ID, scope_start_date: "2026-10-01",
        scope_end_date: "2026-10-31", scope_allowed_weekdays: scenario.weekdays,
        expires_at: "2026-10-31T12:00:00Z", recipient_contact_hash: HASH }], error: null };
    }
    if (fn === "redeem_new_client_waitlist_invitation_verified") {
      return { data: [{ result: scenario.redeemResult, studio_id: STUDIO_ID, entry_id: "entry-1" }], error: null };
    }
    // NEW-client bookings now reach ONE composed command, which owns admission
    // + client creation + the appointment as a single commit and tells the
    // ordinary path from the invited one by the SERVER-DERIVED entry id.
    // `create_public_appointment` stays for EXISTING clients, unchanged.
    if (
      fn === "create_public_appointment" ||
      (fn === "create_public_appointment_for_new_client" && args.p_entry_id == null)
    ) {
      return { data: [{ result: "created",
            client_id: (args.p_client_id as string | null) ?? CLIENT_ID, appointment_id: APPT_ID, created_at: new Date().toISOString() }], error: null };
    }
    // WAIT-03. An INVITATION booking commits through 0195, which answers with
    // its own success word. Nothing else about these journeys changed.
    if (fn === "create_public_appointment_for_new_client" && args.p_entry_id != null) {
      return { data: [{ result: "created_and_converted",
            client_id: (args.p_client_id as string | null) ?? CLIENT_ID, appointment_id: APPT_ID, created_at: new Date().toISOString() }], error: null };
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
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicBooking: async () => ({ allowed: true }),
  limitPublicSlots: async () => ({ allowed: true }), RATE_LIMIT_MESSAGE: "rate limited" }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://studio.example.test" }));
vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async () => ({ id: STUDIO_ID, slug: SLUG, name: "S", owner_email: "o@s.test",
    timezone: "America/Toronto", default_appointment_duration_minutes: 45, buffer_minutes: 0,
    public_booking_horizon_months: 6, send_confirmation_emails: false,
    show_treatment_time_to_clients: false, notify_practitioner_on_new_booking: false }) }));
// Offer every instant these tests book, so a refusal can only come from the
// weekday/scope authority under test and never from slot availability.
const OFFERED = [
  "2026-10-04T14:00:00.000Z", // Sunday   (Toronto)
  "2026-10-05T14:00:00.000Z", // Monday
  "2026-10-07T14:00:00.000Z", // Wednesday
];
vi.mock("@/lib/booking/slots", () => ({
  getAvailableSlots: async () =>
    OFFERED.map((iso) => ({
      start: iso,
      end: new Date(new Date(iso).getTime() + 45 * 60_000).toISOString(),
    })),
  filterFutureSlots: (s: unknown[]) => s }));
vi.mock("@/lib/booking/readiness", () => ({ isPubliclyBookable: () => true, UNAVAILABLE_PUBLIC_BOOKING_MESSAGE: "u" }));
vi.mock("@/lib/booking/horizon", () => ({ isWithinPublicBookingHorizon: () => true,
  horizonRangeInStudioTz: () => ({ min: "2020-01-01", max: "2030-01-01" }), maxPublicBookingHorizonDays: () => 400 }));
vi.mock("@/lib/intake/queries", () => ({ ensureIntakeForClient: async () => ({ id: "i", url: "https://x/i" }) }));
vi.mock("@/lib/treatment-time/queries", () => ({ buildTreatmentTimeLine: () => null,
  getTreatmentTimeContextForEmail: async () => ({ sessionCount: 0, totalMinutes: 0 }) }));
vi.mock("@/lib/email/send-appointment", () => ({ sendBookingConfirmationToClient: async () => ({ ok: true }),
  sendBookingNotificationToPractitioner: async () => ({ ok: true }), recordEmailAttempt: async () => {}, logEmailFailure: () => {} }));
vi.mock("@/lib/sms/send-appointment", () => ({ sendBookingConfirmationSmsToClient: async () => ({ ok: false, skipped: true }) }));
vi.mock("@/lib/conversion/dispatch", () => ({ dispatchBookingConversion: async () => {} }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => {} }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotification: () => {} }));

const { publicBookAppointmentAction } = await import("@/app/book/[slug]/actions");

function form(over: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set("slug", SLUG); fd.set("service_id", SERVICE_ID); fd.set("starts_at", START_ISO);
  fd.set("name", "Chloe"); fd.set("email", EMAIL); fd.set("phone", "+15550111"); fd.set("client_type", "new");
  for (const [k, v] of Object.entries(over)) fd.set(k, v);
  return fd;
}
const clientRowsCreated = () => clientWrites.filter((w) => w.table === "clients" && w.op === "insert").length;

type BookResult = Awaited<ReturnType<typeof publicBookAppointmentAction>>;
// ACCEPTED means booked through the INVITED commit (0195): the entry id is what
// tells it from the ordinary new-client path.
function expectBookedThroughInvitation(out: BookResult) {
  expect(out.ok).toBe(true);
  expect(
    rpcArgs.some((c) => c.fn === "create_public_appointment_for_new_client" && c.args.p_entry_id != null),
    "the invited path must carry the entry id",
  ).toBe(true);
}
// REFUSED means refused by the INVITATION AUTHORITY, before anything is spent:
// its code, and no redeem or commit. A later refusal fails one or the other -
// the past-time guard answers with no code, and the consume step's refusal
// shares the code but only after the redeem has run.
function expectRefusedByInvitationAuthority(out: BookResult) {
  expect(out).toMatchObject({ ok: false, code: "invitation_refused" });
  expect(rpcCalls).not.toContain("redeem_new_client_waitlist_invitation_verified");
  expect(rpcCalls).not.toContain("create_public_appointment_for_new_client");
}

beforeEach(() => {
  // Only `Date` is faked. The action awaits real promises, and faking timers
  // wholesale would stall them.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FROZEN_NOW);
  process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
  rpcCalls.length = 0; rpcArgs.length = 0; clientWrites.length = 0;
  scenario.weekdays = null; scenario.redeemResult = "redeemed";
});
afterEach(() => {
  vi.useRealTimers();
});

describe("P2-A — the allowed-weekday authority must fail CLOSED", () => {
  it("refuses a Wednesday against a Mondays-only offer (canonical array form)", async () => {
    scenario.weekdays = [1];
    const out = await publicBookAppointmentAction(form({ invitation_token: TOKEN, invitation_capability: CAP }));
    expect(out.ok).toBe(false);
  });

  it("SQL NULL still means every day inside the range", async () => {
    scenario.weekdays = null;
    const out = await publicBookAppointmentAction(form({ invitation_token: TOKEN, invitation_capability: CAP }));
    expect(out.ok).toBe(true);
  });

  // THE DEFECT: any representation the canonical reader cannot establish as
  // permitting this slot must refuse. It must NOT widen to "every day".
  it.each([
    ["a Postgres array literal string", "{1}"],
    ["a bare number", 1],
    ["an object", { 0: 1 }],
    ["a comma string", "1,3"],
  ])("refuses when the weekday authority is unreadable: %s", async (_label, weekdays) => {
    scenario.weekdays = weekdays;
    const out = await publicBookAppointmentAction(form({ invitation_token: TOKEN, invitation_capability: CAP }));
    expect(out.ok, "an unreadable weekday authority must never authorise").toBe(false);
  });
});

describe("P3-D — an unreadable weekday ELEMENT must not coerce into a real day", () => {
  // The container-shape repair (P2-A) is not enough on its own. `Number()` turns
  // null and "" into 0 (Sunday) and true into 1 (Monday), so a stray element
  // silently mints a weekday nobody offered. Postgres permits NULL elements in a
  // smallint[], and both the 0192 CHECK and the issue command test membership
  // with `<@`, which yields NULL -- not false -- when an element is NULL, so such
  // an array can be stored through the supported path.
  //
  // 2026-10-04 is a Sunday, 2026-10-05 a Monday, in America/Toronto.
  const SUNDAY = "2026-10-04T14:00:00.000Z";
  const MONDAY = "2026-10-05T14:00:00.000Z";

  // ANTI-VACUITY. A refusal is evidence only while the SAME request would
  // otherwise book. So each case first books a LEGITIMATE authority for the same
  // instant -- for the coercing elements, the very day `Number()` would mint --
  // and only then must the malformed one be refused by the invitation authority
  // itself. The Sunday cases had no such twin, so when their instant passed and
  // the clock began refusing them, nothing noticed.
  it.each([
    ["a NULL element", [null], [0], SUNDAY],
    ["an empty-string element", [""], [0], SUNDAY],
    ["a boolean element", [true], [1], MONDAY],
    ["a NULL beside a real day", [1, null], [1, 0], SUNDAY],
    ["an object element", [{}], [0], SUNDAY],
  ])("refuses %s rather than coercing it to a weekday", async (_label, weekdays, legitimate, when) => {
    const book = () =>
      publicBookAppointmentAction(form({ invitation_token: TOKEN, invitation_capability: CAP, starts_at: when }));

    scenario.weekdays = legitimate;
    expectBookedThroughInvitation(await book());

    rpcCalls.length = 0; rpcArgs.length = 0;
    scenario.weekdays = weekdays;
    const out = await book();
    expect(out.ok, "a weekday that only exists via coercion must never authorise").toBe(false);
    expectRefusedByInvitationAuthority(out);
  });

  // Representation is validated here; RANGE stays the scope module's job. These
  // controls stop the repair from becoming "reject anything unfamiliar".
  it("still accepts a numeric-string element, which is a legitimate representation", async () => {
    scenario.weekdays = ["1"];
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP, starts_at: MONDAY }),
    );
    expectBookedThroughInvitation(out);
  });

  it("still accepts a plain numeric element", async () => {
    scenario.weekdays = [1];
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP, starts_at: MONDAY }),
    );
    expectBookedThroughInvitation(out);
  });

  it("still refuses an out-of-range day, which the scope evaluator owns", async () => {
    scenario.weekdays = [9];
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP, starts_at: MONDAY }),
    );
    expectRefusedByInvitationAuthority(out);
  });

  // NEGATIVE CONTROL for the refusal check, and the production failure itself:
  // past its instant, a LEGITIMATE day is authorised and then refused by the
  // clock. That refusal must not pass as the invitation authority's, or a broken
  // element check could hide behind it again.
  it("NEGATIVE CONTROL: a refusal from the clock does not pass as the authority's", async () => {
    vi.setSystemTime(new Date("2026-10-05T16:43:57.000Z")); // the failing production run's clock
    scenario.weekdays = [1];
    const out = await publicBookAppointmentAction(
      form({ invitation_token: TOKEN, invitation_capability: CAP, starts_at: MONDAY }),
    );
    expect(out.ok).toBe(false);
    expect(rpcCalls, "authorised, then stopped before anything was spent").toEqual([
      "resolve_new_client_waitlist_invitation",
    ]);
    expect(() => expectRefusedByInvitationAuthority(out)).toThrow();
  });
});

describe("P3-A — a refused consume must leave no newly-created client row", () => {
  it("POSITIVE CONTROL: an accepted consume still books and creates its client", async () => {
    const out = await publicBookAppointmentAction(form({ invitation_token: TOKEN, invitation_capability: CAP }));
    expect(out.ok).toBe(true);
    // NAMED PRECISELY, because "it booked somehow" would still pass if an
    // invitation were routed down the ordinary path - exactly the
    // booked-but-still-invited state 0195 exists to remove. The composed command
    // is one name for both, so the ENTRY ID is what distinguishes them now.
    const invitedCall = rpcArgs.find(
      (c) => c.fn === "create_public_appointment_for_new_client" && c.args.p_entry_id != null,
    );
    expect(invitedCall, "the invited path must carry the entry id").toBeDefined();
    expect(rpcCalls).not.toContain("create_public_appointment");
  });

  it.each(["proof_expired", "proof_invalid", "proof_required", "not_live"])(
    "creates no appointment and no client row when the consume answers %s",
    async (code) => {
      scenario.redeemResult = code;
      const out = await publicBookAppointmentAction(form({ invitation_token: TOKEN, invitation_capability: CAP }));
      expect(out.ok).toBe(false);
      expect(rpcCalls).not.toContain("create_public_appointment");
      expect(rpcCalls).not.toContain("create_public_appointment_for_new_client");
      expect(clientRowsCreated(), "a refused consume must not leave a client row").toBe(0);
    },
  );
});
