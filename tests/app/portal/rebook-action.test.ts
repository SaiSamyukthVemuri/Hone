import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_FALLBACK, LEAKY_PRACTITIONERS, PRACTITIONER_EMAIL, expectNoPractitionerEmail, renderClientConfirmation } from "../../lib/email/practitioner-name-leak-helpers";
import { NEW_CLIENT_WAITLIST_SLUGS_ENV } from "@/lib/booking/new-client-waitlist";
import { addDays, todayInTz } from "@/lib/booking/tz";
import { UNAVAILABLE_PUBLIC_BOOKING_MESSAGE } from "@/lib/booking/readiness";
import {
  PORTAL_REBOOK_GENERIC_REFUSAL,
  PORTAL_REBOOK_SERVICE_UNAVAILABLE,
  PORTAL_REBOOK_SESSION_EXPIRED,
  PORTAL_REBOOK_SLOT_TAKEN,
} from "@/lib/portal/rebook-copy";
const SESSION_STUDIO = "11111111-1111-4111-8111-111111111111";
const OTHER_STUDIO = "22222222-2222-4222-8222-222222222222";
const SESSION_CLIENT = "33333333-3333-4333-8333-333333333333";
const FORGED_CLIENT = "44444444-4444-4444-8444-444444444444";
const SERVICE_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_STUDIO_SERVICE = "66666666-6666-4666-8666-666666666666";
const INACTIVE_SERVICE = "77777777-7777-4777-8777-777777777777";
const PRACTITIONER_ID = "88888888-8888-4888-8888-888888888888";
const APPOINTMENT_ID = "99999999-9999-4999-8999-999999999999";
const SLUG = "waitlisted-studio";
const START = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
START.setUTCSeconds(0, 0);
const START_ISO = START.toISOString();
const OFFERED = { start: START_ISO, end: new Date(START.getTime() + 45 * 60_000).toISOString(), startLabel: "10:00 AM" };
type Session = { id: string; studioId: string; clientId: string; expiresAt: string };
type Read = { table: string; filters: Record<string, unknown> };
type Rpc = { fn: string; args: Record<string, unknown> };
const reads: Read[] = [];
const rpcs: Rpc[] = [];
const emails: Array<{ kind: string; to: string }> = [];
const practitionerRow: { display_name: string | null; email: string } = { display_name: "Chloe", email: "chloe@studio.test" };
const confirmationPayloads: Array<{ practitionerDisplayName: string | null }> = [];
const notifications: Array<{ clientId: string; appointmentId: string }> = [];
const slotCalls: Array<{ dateStr: string; durationMinutes: number }> = [];
const smsCalls: Array<{ appointmentId: string; phone: string | null; consentAt: string | null; optedOutAt: string | null }> = [];
const throwIn = new Set<string>();
const revalidated: string[] = [];
let scannedDates: string[] = [];
const rangeCalls: Array<{ dates: string[]; durationMinutes: number }> = [];
const sessionFor = (studioId: string, clientId: string, id = "session-1"): Session => ({
  id,
  studioId,
  clientId,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
const DEFAULTS = {
  session: sessionFor(SESSION_STUDIO, SESSION_CLIENT) as Session | null,
  clientArchived: false,
  timezone: "UTC",
  horizonMonths: 3,
  clientEmail: "returning@example.test" as string | null,
  clientPhone: "+15550100" as string | null,
  smsConsentAt: null as string | null,
  smsOptedOutAt: null as string | null,
  generatedSlots: null as Array<{ start: string; end: string; startLabel: string }> | null,
  clientReadError: null as { code: string } | null,
  studioReadError: null as { code: string } | null,
  studioMissing: false,
  sendConfirmationEmails: true,
  policyFlags: {} as Record<string, boolean>,
  notifyPractitioner: true,
  serviceReadError: null as { code: string } | null,
  rangeReadFails: false,
  openWeeklyDays: 3,
  availabilityReadError: null as { code: string } | null,
  dayReadError: null as Error | string | null,
  slotOffered: true,
  commandResult: "created" as string | null,
  commandError: null as { code: string } | null,
  suppressAppointmentId: false,
  confirmationEmailOk: true,
};
const scenario = { ...DEFAULTS };
type Flags = Partial<typeof DEFAULTS>;
const service = (id: string, studio_id: string, name: string, active: boolean) => ({
  id,
  studio_id,
  name,
  modality: "electrolysis",
  default_duration_minutes: 45,
  active,
});
const SERVICE_ROWS = [
  service(SERVICE_ID, SESSION_STUDIO, "Follow-up treatment", true),
  service(INACTIVE_SERVICE, SESSION_STUDIO, "Retired treatment", false),
  service(OTHER_STUDIO_SERVICE, OTHER_STUDIO, "Another studio's service", true),
];
function resolveRow(table: string, f: Record<string, unknown>) {
  if (table === "clients") {
    if (scenario.clientReadError) return { data: null, error: scenario.clientReadError };
    if (f.id !== SESSION_CLIENT || f.studio_id !== SESSION_STUDIO) return { data: null, error: null };
    return {
      data: {
        id: SESSION_CLIENT,
        name: "Returning Client",
        email: scenario.clientEmail,
        phone: scenario.clientPhone,
        sms_consent_at: scenario.smsConsentAt,
        sms_opted_out_at: scenario.smsOptedOutAt,
        archived_at: scenario.clientArchived ? new Date().toISOString() : null,
      },
      error: null,
    };
  }
  if (table === "studios") {
    if (scenario.studioReadError) return { data: null, error: scenario.studioReadError };
    if (scenario.studioMissing || f.id !== SESSION_STUDIO) return { data: null, error: null };
    return {
      data: {
        id: SESSION_STUDIO,
        slug: SLUG,
        name: "Willow Studio",
        owner_email: "owner@studio.test",
        timezone: scenario.timezone,
        default_appointment_duration_minutes: 45,
        buffer_minutes: 0,
        public_booking_horizon_months: scenario.horizonMonths,
        send_confirmation_emails: scenario.sendConfirmationEmails,
        ...scenario.policyFlags,
        show_treatment_time_to_clients: false,
        notify_practitioner_on_new_booking: scenario.notifyPractitioner,
      },
      error: null,
    };
  }
  if (table === "services") {
    if (scenario.serviceReadError) return { data: null, error: scenario.serviceReadError };
    const rows = SERVICE_ROWS.filter(
      (s) =>
        s.studio_id === f.studio_id &&
        (f.active === undefined || s.active === f.active) &&
        (f.id === undefined || s.id === f.id),
    );
    return { data: rows, error: null, rows };
  }
  if (table === "studio_availability_default") {
    if (scenario.availabilityReadError) return { data: null, error: scenario.availabilityReadError };
    if (f.studio_id !== SESSION_STUDIO || f.practitioner_id !== null) return { data: [], error: null };
    const day = { is_open: true, open_time: "09:00", close_time: "17:00" };
    return { data: Array.from({ length: scenario.openWeeklyDays }, () => ({ ...day })), error: null };
  }
  if (table === "practitioners") {
    if (f.id !== PRACTITIONER_ID || f.studio_id !== SESSION_STUDIO) return { data: null, error: null };
    return { data: { id: PRACTITIONER_ID, ...practitionerRow }, error: null };
  }
  return { data: null, error: null };
}
function makeChain(table: string) {
  const filters: Record<string, unknown> = {};
  const chain: Record<string, unknown> = {};
  const self = () => chain as never;
  const filter = (col: string, val: unknown) => {
    filters[col] = val;
    return chain;
  };
  const read = () => {
    reads.push({ table, filters: { ...filters } });
    return resolveRow(table, filters);
  };
  Object.assign(chain, {
    select: self,
    order: self,
    limit: self,
    update: self,
    is: filter,
    eq: filter,
    maybeSingle: async () => read(),
    single: async () => read(),
    insert: () => {
      throw new Error(`unexpected direct insert into ${table}`);
    },
    then: (resolve: (v: unknown) => unknown) => {
      const r = read() as { data: unknown; error: unknown };
      const data = Array.isArray(r.data) ? r.data : r.data ? [r.data] : [];
      return Promise.resolve({ data, error: r.error }).then(resolve);
    },
  });
  return chain;
}
const admin = {
  from: (table: string) => makeChain(table),
  rpc: async (fn: string, args: Record<string, unknown>) => {
    rpcs.push({ fn, args });
    if (fn !== "create_public_appointment") return { data: null, error: null };
    if (scenario.commandError) return { data: null, error: scenario.commandError };
    const created = scenario.commandResult === "created" && !scenario.suppressAppointmentId;
    return {
      data: [
        {
          result: scenario.commandResult,
          appointment_id: created ? APPOINTMENT_ID : null,
          starts_at: START_ISO,
          ends_at: OFFERED.end,
          duration_minutes: 45,
          practitioner_id: PRACTITIONER_ID,
          created_at: new Date().toISOString(),
        },
      ],
      error: null,
    };
  },
};
function offeredSlots() {
  return scenario.generatedSlots ?? (scenario.slotOffered ? [OFFERED] : []);
}
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/portal/session", () => ({
  getCurrentPortalSession: async () => scenario.session,
  requirePortalSessionForAction: async (expired: string) =>
    scenario.session
      ? { ok: true as const, session: scenario.session }
      : { ok: false as const, code: "session_expired" as const, error: expired },
}));
vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => {
    revalidated.push(path);
    if (throwIn.has("revalidate")) throw new TypeError("outside request scope");
  },
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://studio.example.test" }));
vi.mock("@/lib/booking/slots", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/booking/slots")>()),
  getAvailableSlots: async (_admin: unknown, _studio: unknown, dateStr: string, durationMinutes: number) => {
    slotCalls.push({ dateStr, durationMinutes });
    if (scenario.dayReadError !== null) throw scenario.dayReadError;
    return offeredSlots();
  },
}));
vi.mock("@/lib/booking/public-slot-range", async () => {
  const { filterFutureSlots } = await import("@/lib/booking/slots");
  return {
    loadPublicSlotsByDate: async (_admin: unknown, ctx: { serviceDurationMinutes: number }, dates: readonly string[]) => {
      scannedDates = [...dates];
      rangeCalls.push({ dates: [...dates], durationMinutes: ctx.serviceDurationMinutes });
      if (scenario.rangeReadFails) return { ok: false, error: "Availability could not be read." };
      const byDate = dates
        .map((d) => ({ date: d, slots: filterFutureSlots(offeredSlots()) }))
        .filter((g) => g.slots.length > 0);
      return { ok: true, byDate, scanned: [...dates], skippedOutsideHorizon: [] };
    },
  };
});
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: async (p: {
    appointmentId: string;
    client: { phone: string | null; sms_consent_at: string | null; sms_opted_out_at: string | null };
  }) => {
    if (throwIn.has("sms")) throw new TypeError("sms blew up");
    const { phone, sms_consent_at: consentAt, sms_opted_out_at: optedOutAt } = p.client;
    smsCalls.push({ appointmentId: p.appointmentId, phone, consentAt, optedOutAt });
    return { ok: true };
  },
}));
vi.mock("@/lib/intake/queries", () => ({
  ensureIntakeForClient: async () => {
    if (throwIn.has("intake")) throw new TypeError("intake blew up");
    return { id: "intake-1", url: "https://studio.example.test/intake/abc" };
  },
}));
vi.mock("@/lib/treatment-time/queries", () => ({
  buildTreatmentTimeLine: () => null,
  getTreatmentTimeContextForEmail: async () => ({ sessionCount: 0, totalMinutes: 0 }),
}));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: async (p: { clientEmail: string; practitionerDisplayName: string | null }) => {
    if (throwIn.has("confirmation_email")) throw new TypeError("sender blew up");
    confirmationPayloads.push({ practitionerDisplayName: p.practitionerDisplayName });
    emails.push({ kind: "client_confirmation", to: p.clientEmail });
    return scenario.confirmationEmailOk ? { ok: true } : { ok: false, error: "provider refused", retryable: true };
  },
  sendBookingNotificationToPractitioner: async (p: { practitionerEmail: string }) => {
    if (throwIn.has("practitioner_email")) throw new TypeError("sender blew up");
    emails.push({ kind: "practitioner_notification", to: p.practitionerEmail });
    return { ok: true };
  },
  recordEmailAttempt: async () => {
    if (throwIn.has("email_attempt")) throw new TypeError("bookkeeping blew up");
  },
  logEmailFailure: () => {},
}));
vi.mock("@/lib/booking/tz", async (orig) => {
  const actual = await orig<typeof import("@/lib/booking/tz")>();
  return {
    ...actual,
    localTimeString12h: (...args: Parameters<typeof actual.localTimeString12h>) => {
      if (throwIn.has("format")) throw new TypeError("format blew up");
      return actual.localTimeString12h(...args);
    },
  };
});
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: (p: { clientId: string; appointmentId: string }) => {
    if (throwIn.has("practitioner_notification")) throw new TypeError("notify blew up");
    notifications.push({ clientId: p.clientId, appointmentId: p.appointmentId });
  },
}));
const {
  bookAnotherAppointmentAction,
  loadPortalRebookSlotsAction,
  loadPortalRebookNextAvailableAction,
} = await import("@/app/portal/rebook-actions");
function form(over: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set("serviceId", SERVICE_ID);
  fd.set("startsAt", START_ISO);
  for (const [k, v] of Object.entries(over)) {
    if (v === "") fd.delete(k);
    else fd.set(k, v);
  }
  return fd;
}
const book = (over?: Record<string, string>) => bookAnotherAppointmentAction(form(over));
const today = () => todayInTz(scenario.timezone);
const loadSlots = (date = today(), serviceId = SERVICE_ID) => loadPortalRebookSlotsAction({ serviceId, date });
const loadNext = (fromDate = today()) => loadPortalRebookNextAvailableAction({ serviceId: SERVICE_ID, fromDate });
const commits = () => rpcs.filter((r) => r.fn === "create_public_appointment");
beforeEach(() => {
  for (const a of [reads, rpcs, emails, confirmationPayloads, notifications, slotCalls, rangeCalls, smsCalls, revalidated]) a.length = 0;
  Object.assign(practitionerRow, { display_name: "Chloe", email: "chloe@studio.test" });
  scannedDates = [];
  throwIn.clear();
  delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
  Object.assign(scenario, DEFAULTS);
});
describe("A. an authenticated portal client can book a new appointment", () => {
  it("commits through create_public_appointment, NO other writer, and acknowledges truthfully", async () => {
    const out = await book();
    expect(out).toMatchObject({ ok: true, appointmentId: APPOINTMENT_ID, serviceName: "Follow-up treatment", startsAt: START_ISO });
    if (!out.ok) throw new Error("unreachable");
    expect(out.manageUrl).toContain("https://studio.example.test/manage/");
    expect(rpcs.map((r) => r.fn)).toEqual(["create_public_appointment"]);
  });
  it.each([
    ["  Please use the lower room.  ", "Please use the lower room."],
    ["   ", null],
  ])("carries the optional note %j into the existing p_notes contract as %j", async (notes, expected) => {
    await book({ notes });
    expect(commits()[0].args.p_notes).toBe(expected);
  });
});
describe("B. the appointment belongs to the EXACT session client", () => {
  it("binds the command, the client lookup and the practitioner notification to the session", async () => {
    await book();
    expect(commits()[0].args).toMatchObject({ p_client_id: SESSION_CLIENT, p_studio_id: SESSION_STUDIO });
    expect(reads.find((r) => r.table === "clients")?.filters).toMatchObject({ id: SESSION_CLIENT, studio_id: SESSION_STUDIO });
    expect(notifications).toEqual([{ clientId: SESSION_CLIENT, appointmentId: APPOINTMENT_ID }]);
  });
  it("follows the session when the session names a different client", async () => {
    const otherClient = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    scenario.session = sessionFor(SESSION_STUDIO, otherClient, "session-2");
    expect((await book()).ok).toBe(false);
    expect(reads.find((r) => r.table === "clients")?.filters.id).toBe(otherClient);
    expect(commits()).toHaveLength(0);
  });
});
describe("C. a forged browser client identity is ignored", () => {
  const FORGERIES: Record<string, string> = {
    client_id: FORGED_CLIENT,
    clientId: FORGED_CLIENT,
    studio_id: OTHER_STUDIO,
    studioId: OTHER_STUDIO,
    email: "someone.else@example.test",
    name: "Someone Else",
    phone: "+15559999",
    client_type: "existing",
  };
  it("ignores every forged field, in the command and in every read", async () => {
    expect((await book(FORGERIES)).ok).toBe(true);
    expect(commits()[0].args).toMatchObject({ p_client_id: SESSION_CLIENT, p_studio_id: SESSION_STUDIO });
    for (const r of reads) {
      expect(Object.values(r.filters)).not.toContain(FORGED_CLIENT);
      expect(Object.values(r.filters)).not.toContain(OTHER_STUDIO);
      expect(Object.values(r.filters)).not.toContain("someone.else@example.test");
    }
  });
  it("NON-VACUITY: the forged values are values the fake would have honoured", () => {
    expect(resolveRow("clients", { id: FORGED_CLIENT, studio_id: SESSION_STUDIO }).data).toBeNull();
  });
});
describe("D. a portal client of studio A cannot book studio B", () => {
  it.each<Record<string, string>>([
    { serviceId: OTHER_STUDIO_SERVICE, studio_id: OTHER_STUDIO },
    { studio_id: OTHER_STUDIO, studioId: OTHER_STUDIO },
  ])("asks the services table for the SESSION's active services, never the submitted studio (%j)", async (over) => {
    await book(over);
    const serviceReads = reads.filter((r) => r.table === "services");
    expect(serviceReads[0]?.filters).toMatchObject({ studio_id: SESSION_STUDIO, active: true });
    for (const r of serviceReads) expect(r.filters.studio_id).toBe(SESSION_STUDIO);
  });
  it("NON-VACUITY: the same service id IS bookable from its own studio's session", () => {
    expect(resolveRow("services", { id: OTHER_STUDIO_SERVICE, studio_id: OTHER_STUDIO, active: true }).data).toHaveLength(1);
    expect(resolveRow("services", { id: OTHER_STUDIO_SERVICE, studio_id: SESSION_STUDIO, active: true }).data).toHaveLength(0);
  });
  it("the slot loader is scoped to the session studio too", async () => {
    const out = await loadSlots(START_ISO.slice(0, 10), OTHER_STUDIO_SERVICE);
    expect(out).toMatchObject({ ok: false, code: "service_unavailable" });
  });
});
describe("E. a logged-out visitor cannot use the portal booking action", () => {
  it.each<Record<string, string>>([{}, { client_id: SESSION_CLIENT, studio_id: SESSION_STUDIO }])("refuses %j with session_expired and reads NOTHING", async (over) => {
    scenario.session = null;
    expect(await book(over)).toMatchObject({ ok: false, code: "session_expired", error: PORTAL_REBOOK_SESSION_EXPIRED });
    expect(await loadSlots(START_ISO.slice(0, 10))).toMatchObject({ ok: false, code: "session_expired" });
    expect(reads).toHaveLength(0);
    expect(rpcs).toHaveLength(0);
  });
});
describe("F/G/H. a refused booking commits nothing and does not say WHY", () => {
  const farOut = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000).toISOString();
  it.each([
    ["an archived client", { clientArchived: true }, {}, "unavailable", PORTAL_REBOOK_GENERIC_REFUSAL],
    ["a client read failure, never as 'no availability'", { clientReadError: { code: "57014" } }, {}, "unavailable", PORTAL_REBOOK_GENERIC_REFUSAL],
    ["an unreadable studio row, not a missing studio", { studioReadError: { code: "57014" } }, {}, "unavailable", expect.any(String)],
    ["a services read failure, never an empty menu", { serviceReadError: { code: "57014" } }, {}, "unavailable", PORTAL_REBOOK_GENERIC_REFUSAL],
    ["a service that belongs to another studio", {}, { serviceId: OTHER_STUDIO_SERVICE }, "service_unavailable", PORTAL_REBOOK_SERVICE_UNAVAILABLE],
    ["an inactive service", {}, { serviceId: INACTIVE_SERVICE }, "service_unavailable", expect.any(String)],
    ["a start the public grid does not offer", { slotOffered: false }, {}, "slot_taken", PORTAL_REBOOK_SLOT_TAKEN],
    ["a date beyond the studio's booking horizon", {}, { startsAt: farOut }, "outside_window", expect.any(String)],
  ] as Array<[string, Flags, Record<string, string>, string, unknown]>)("refuses %s", async (_label, flags, over, code, error) => {
    Object.assign(scenario, flags);
    const out = await book(over);
    expect(out).toMatchObject({ ok: false, code, error });
    if (out.ok) throw new Error("unreachable");
    expect(out.error).not.toMatch(/archiv|no (times|availability)/i);
    expect(commits()).toHaveLength(0);
  });
  it("NON-VACUITY: the inactive row IS returned when `active` is not required", () => {
    expect(resolveRow("services", { id: INACTIVE_SERVICE, studio_id: SESSION_STUDIO }).data).toHaveLength(1);
    expect(resolveRow("services", { id: INACTIVE_SERVICE, studio_id: SESSION_STUDIO, active: true }).data).toHaveLength(0);
  });
  it("refuses a start in the past", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-20T12:00:00.000Z"));
    try {
      const past = new Date(Date.now() - 60_000).toISOString();
      expect(await book({ startsAt: past })).toMatchObject({ ok: false, code: "slot_taken" });
      expect(commits()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
describe("I. the command's refusals reach the client truthfully", () => {
  it.each([
    ["time_unavailable", null],
    ["outside_availability", null],
    ["studio_closed", null],
    ["not_a_public_slot", null],
    ["invalid_time", null],
    ["created", "23P01"],
    ["created", "HB001"],
  ])("maps result %s / error %s to slot_taken", async (result, error) => {
    scenario.commandResult = result;
    scenario.commandError = error ? { code: error } : null;
    expect(await book()).toMatchObject({ ok: false, code: "slot_taken" });
  });
  it.each(["invalid_client", "studio_not_found", "not_eligible", "public_booking_unavailable", "invalid_practitioner"])("never echoes the tenancy or eligibility code %s", async (code) => {
    scenario.commandResult = code;
    const out = await book();
    expect(out).toMatchObject({ ok: false, code: "unavailable" });
    if (!out.ok) expect(out.error).not.toContain(code);
  });
  it("a `created` with no appointment id is a refusal, never a success", async () => {
    scenario.suppressAppointmentId = true;
    expect(await book()).toMatchObject({ ok: false, code: "unavailable" });
  });
});
describe("J. a second press cannot produce a second appointment", () => {
  it("the re-press is refused once the first booking has taken the slot", async () => {
    expect((await book()).ok).toBe(true);
    scenario.slotOffered = false;
    expect(await book()).toMatchObject({ ok: false, code: "slot_taken" });
    expect(commits(), "exactly one appointment command for two presses").toHaveLength(1);
  });
});
describe("K. a WAIT-enabled studio still lets an authenticated returning client rebook", () => {
  it.each([SLUG, `some-other, ${SLUG} ,yet-another`])("books normally with the waitlist env %j", async (env) => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = env;
    const out = await book();
    expect(out.ok, "a returning client is not re-admitted, so WAIT cannot refuse them").toBe(true);
    expect(commits()).toHaveLength(1);
  });
  it("NON-VACUITY: the env value really is the one the gate reads", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const { isNewClientWaitlistEnabled } = await import("@/lib/booking/new-client-waitlist");
    expect(isNewClientWaitlistEnabled(SLUG)).toBe(true);
  });
});
describe("the portal confirmation follows the studio's cancel/reschedule flags", () => {
  const STATUSES = ["sent", "failed", "disabled"] as const;
  for (const cancellation of [true, false]) {
    for (const reschedule of [true, false]) {
      for (const status of STATUSES) {
        it(`cancel=${cancellation} reschedule=${reschedule} email=${status}: result flags and the copy shown`, async () => {
          scenario.policyFlags = { client_cancellation_enabled: cancellation, client_reschedule_enabled: reschedule };
          if (status === "failed") scenario.confirmationEmailOk = false;
          if (status === "disabled") scenario.sendConfirmationEmails = false;
          const out = await book();
          expect(out.ok).toBe(true);
          if (!out.ok) throw new Error("unreachable");
          expect(out.confirmationEmailStatus).toBe(status);
          expect(out.selfService).toEqual({ cancellation, reschedule });
          const { buildBookingConfirmationCopy } = await import("@/lib/booking/confirmation-presentation");
          const copy = buildBookingConfirmationCopy({
            emailStatus: out.confirmationEmailStatus,
            email: out.confirmationEmail ?? "the address on file",
            selfService: { ...out.selfService, manageLink: true },
          });
          const text = copy.steps.join(" ");
          expect(/cancel/i.test(text), "cancel").toBe(cancellation);
          expect(/reschedule/i.test(text), "reschedule").toBe(reschedule);
        });
      }
    }
  }
});
describe("a committed booking survives every downstream failure", () => {
  it("reports `disabled` and sends no client confirmation when the studio switched confirmations off", async () => {
    scenario.sendConfirmationEmails = false;
    expect(await book()).toMatchObject({ ok: true, confirmationEmailStatus: "disabled" });
    expect(emails.filter((e) => e.kind === "client_confirmation")).toHaveLength(0);
  });
  it("reports `failed`, NOT `disabled`, when confirmations are on and no address is on file", async () => {
    scenario.clientEmail = null;
    const out = await book();
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.confirmationEmailStatus, "a studio that sends confirmations has not switched them off").toBe("failed");
    expect(out.confirmationEmail).toBeNull();
  });
  it("emails, and returns, the address ON FILE, never one that was typed", async () => {
    const out = await book({ email: "attacker@example.test" });
    expect(out.ok && out.confirmationEmail).toBe("returning@example.test");
    expect(emails.map((e) => e.to)).not.toContain("attacker@example.test");
    expect(emails).toContainEqual({ kind: "client_confirmation", to: "returning@example.test" });
  });
  it("honours the practitioner notification toggle", async () => {
    scenario.notifyPractitioner = false;
    await book();
    expect(emails.filter((e) => e.kind === "practitioner_notification")).toHaveLength(0);
  });
});
describe("the command never receives a parameter it must not receive", () => {
  it("sends exactly the seven server-prepared arguments, with the millisecond-precise start the command requires", async () => {
    await book({ notes: "hello" });
    expect(Object.keys(commits()[0].args).sort()).toEqual([
      "p_cancellation_token_hash",
      "p_client_id",
      "p_notes",
      "p_referral_source",
      "p_service_id",
      "p_starts_at",
      "p_studio_id",
    ]);
    const sent = commits()[0].args.p_starts_at as string;
    expect(new Date(sent).toISOString()).toBe(sent);
    expect(sent).toBe(START_ISO);
  });
  it("persists only the HASH of the management token", async () => {
    const out = await book();
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    const hash = commits()[0].args.p_cancellation_token_hash as string;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const raw = out.manageUrl.split("/manage/")[1];
    expect(raw.length).toBeGreaterThan(0);
    expect(hash).not.toContain(raw);
  });
});
describe("P2-1. only slots the public contract would accept are offered", () => {
  it("offers only today's still-future starts, through the FAILURE-AWARE loader", async () => {
    const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
    past.setUTCSeconds(0, 0);
    const soon = new Date(Date.now() + 3 * 60 * 60 * 1000);
    soon.setUTCSeconds(0, 0);
    scenario.generatedSlots = [past, soon].map((d) => ({ start: d.toISOString(), end: d.toISOString(), startLabel: "x" }));
    const out = await loadSlots();
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.slots.map((s) => s.start)).toEqual([soon.toISOString()]);
    expect(slotCalls, "the raw generator must not run for discovery").toHaveLength(0);
  });
  it.each([
    [30, true],
    [200, false],
    [-1, false],
  ])("a date %i days from today is served only inside the public booking horizon", async (offset, inside) => {
    const out = await loadSlots(addDays(today(), offset));
    expect(out).toMatchObject(inside ? { ok: true } : { ok: false, code: "outside_window" });
    expect(rangeCalls, "no generation may happen for an out-of-window date").toHaveLength(inside ? 1 : 0);
  });
  it("re-checks against the STUDIO-LOCAL date, exactly as public booking does", async () => {
    scenario.timezone = "America/Toronto";
    const utcDay = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const lateEvening = `${utcDay}T02:30:00.000Z`;
    scenario.generatedSlots = [{ start: lateEvening, end: lateEvening, startLabel: "10:30 PM" }];
    await book({ startsAt: lateEvening });
    expect(slotCalls).toHaveLength(1);
    expect(slotCalls[0].dateStr).toBe(addDays(utcDay, -1));
    expect(slotCalls[0].dateStr, "the UTC date is the wrong day here").not.toBe(utcDay);
  });
  it("asks the generator for the SERVICE's duration, from the shared read", async () => {
    await book();
    expect(slotCalls[0].durationMinutes).toBe(45);
  });
});
describe("N. a successful booking runs the normal booking side effects", () => {
  it("confirms to the client, notifies the practitioner, and revalidates", async () => {
    expect((await book()).ok).toBe(true);
    expect(emails).toContainEqual({ kind: "client_confirmation", to: "returning@example.test" });
    expect(emails).toContainEqual({ kind: "practitioner_notification", to: "chloe@studio.test" });
    expect(notifications).toHaveLength(1);
    expect(revalidated).toEqual(expect.arrayContaining(["/portal", "/calendar", "/calendar/upcoming"]));
  });
  it.each([
    ["with the stored consent state", { smsConsentAt: "2026-01-01T00:00:00.000Z" }],
    ["for an OPTED-OUT client untouched — the sender owns the gate", { smsOptedOutAt: "2026-02-01T00:00:00.000Z" }],
  ] as Array<[string, Flags]>)("runs the EXISTING booking SMS path %s, never stamping consent", async (_label, flags) => {
    Object.assign(scenario, flags);
    expect((await book()).ok).toBe(true);
    expect(smsCalls).toEqual([
      {
        appointmentId: APPOINTMENT_ID,
        phone: "+15550100",
        consentAt: scenario.smsConsentAt,
        optedOutAt: scenario.smsOptedOutAt,
      },
    ]);
    expect(reads.filter((r) => r.table === "clients").every((r) => r.filters.id === SESSION_CLIENT)).toBe(true);
    expect(rpcs.map((r) => r.fn)).toEqual(["create_public_appointment"]);
  });
});
describe("O. a post-commit failure can never falsify the booking", () => {
  const EFFECTS = [
    "intake",
    "confirmation_email",
    "email_attempt",
    "practitioner_notification",
    "practitioner_email",
    "sms",
    "revalidate",
  ];
  it.each(EFFECTS)("survives a throw from %s, and a thrown confirmation sender is `failed`, never `sent`", async (effect) => {
    throwIn.add(effect);
    const out = await book();
    expect(out.ok, `${effect} must not turn a committed booking into a failure`).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.appointmentId).toBe(APPOINTMENT_ID);
    expect(out.manageUrl).toContain("/manage/");
    expect(out.confirmationEmailStatus).toBe(effect === "confirmation_email" ? "failed" : "sent");
  });
  it("survives ALL of them throwing at once", async () => {
    for (const e of EFFECTS) throwIn.add(e);
    expect(await book()).toMatchObject({ ok: true, appointmentId: APPOINTMENT_ID });
  });
  it("a date/timezone formatting failure loses only the notification, never the committed rebook", async () => {
    throwIn.add("format");
    expect((await book()).ok).toBe(true);
    expect(commits()).toHaveLength(1);
    expect(notifications).toHaveLength(0);
  });
});
describe("the bounded next-available scan reaches the end of the horizon", () => {
  it("scans today THROUGH the last bookable day at the widest horizon, which a 372-date cap would drop", async () => {
    scenario.horizonMonths = 12;
    expect((await loadNext()).ok).toBe(true);
    expect(scannedDates[0]).toBe(today());
    expect(scannedDates[scannedDates.length - 1]).toBe(addDays(today(), 372));
    expect(scannedDates).toHaveLength(373);
    expect(scannedDates.slice(0, 372)).not.toContain(addDays(today(), 372));
  });
  it("clamps a past fromDate up to today rather than scanning backwards", async () => {
    await loadNext(addDays(today(), -30));
    expect(scannedDates[0]).toBe(today());
  });
});
describe("the public-readiness gate applies to every portal action", () => {
  it("refuses discovery, next-available and the booking for a studio with no open weekly day", async () => {
    scenario.openWeeklyDays = 0;
    const refusal = { ok: false, code: "studio_unavailable", error: UNAVAILABLE_PUBLIC_BOOKING_MESSAGE };
    expect(await loadSlots(), "the same sentence the PUBLIC surface says").toMatchObject(refusal);
    expect(await loadNext()).toMatchObject({ ok: false, code: "studio_unavailable" });
    expect(await book()).toMatchObject({ ok: false, code: "studio_unavailable" });
    expect(PORTAL_REBOOK_GENERIC_REFUSAL).not.toBe(UNAVAILABLE_PUBLIC_BOOKING_MESSAGE);
    expect(rangeCalls, "nothing may be generated for an unready studio").toHaveLength(0);
    expect(scannedDates).toHaveLength(0);
    expect(commits()).toHaveLength(0);
  });
  it("NON-VACUITY: one open weekly day is enough, and slots flow again", async () => {
    scenario.openWeeklyDays = 1;
    expect((await loadSlots()).ok).toBe(true);
    expect(rangeCalls).toHaveLength(1);
  });
  it("an availability READ FAILURE is 'unavailable', not 'this studio is closed'", async () => {
    scenario.availabilityReadError = { code: "57014" };
    expect(await loadSlots()).toMatchObject({ ok: false, code: "unavailable", error: PORTAL_REBOOK_GENERIC_REFUSAL });
  });
  it("asks for the STRICTER studio-wide weekly form the command enforces", async () => {
    await book();
    const read = reads.find((r) => r.table === "studio_availability_default");
    expect(read?.filters).toMatchObject({ studio_id: SESSION_STUDIO, practitioner_id: null, is_open: true });
  });
});
describe("9844333201179 advisory read failures defer only to the locked command", () => {
  it.each(["blockouts", "reservations", "window", "day:42501"])("a classified %s read failure still permits the command to accept", async (stage) => {
    scenario.dayReadError = new Error(`availability_read_failed:${stage}`);
    const out = await book({ clientId: FORGED_CLIENT, studioId: OTHER_STUDIO });
    expect(out.ok).toBe(true);
    expect(commits()).toHaveLength(1);
    expect(commits()[0].args).toMatchObject({ p_studio_id: SESSION_STUDIO, p_client_id: SESSION_CLIENT, p_service_id: SERVICE_ID, p_starts_at: START_ISO });
    expect(String(commits()[0].args.p_cancellation_token_hash)).toMatch(/^[a-f0-9]{64}$/);
  });
  it.each([
    ["not_a_public_slot", "slot_taken"],
    ["time_unavailable", "slot_taken"],
    ["invalid_client", "unavailable"],
    ["public_booking_unavailable", "unavailable"],
  ])("a classified read failure never overrides command refusal %s", async (result, code) => {
    scenario.dayReadError = new Error("availability_read_failed:reservations");
    scenario.commandResult = result;
    const out = await book();
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe(code);
    expect(commits()).toHaveLength(1);
    expect(emails).toHaveLength(0); expect(smsCalls).toHaveLength(0); expect(notifications).toHaveLength(0);
  });
  it.each(["23514", "42501"])("does not bypass locked command financial/permission error %s after an advisory read failure", async (code) => {
    scenario.dayReadError = new Error("availability_read_failed:window");
    scenario.commandError = { code };
    const out = await book();
    expect(out).toMatchObject({ ok: false, code: "unavailable", error: PORTAL_REBOOK_GENERIC_REFUSAL });
    expect(commits()).toHaveLength(1);
    expect(emails).toHaveLength(0); expect(smsCalls).toHaveLength(0);
  });
  it.each([new Error("unexpected programming failure"), "availability_read_failed:reservations"])("never treats unrelated/non-Error throws as advisory availability evidence", async (failure) => {
    scenario.dayReadError = failure;
    await expect(book()).rejects.toBe(failure);
    expect(commits()).toHaveLength(0); expect(emails).toHaveLength(0); expect(smsCalls).toHaveLength(0);
  });
  it("discovery read failures remain unavailable, never an empty/free offer or command attempt", async () => {
    scenario.dayReadError = new Error("availability_read_failed:blockouts");
    scenario.rangeReadFails = true;
    const date = addDays(today(), 1);
    const day = await loadSlots(date);
    const next = await loadNext(date);
    expect(day).toMatchObject({ ok: false, code: "unavailable", error: PORTAL_REBOOK_GENERIC_REFUSAL });
    expect(next).toMatchObject({ ok: false, code: "unavailable" });
    expect("slots" in day).toBe(false); expect("date" in next).toBe(false);
    expect(slotCalls).toHaveLength(0); expect(commits()).toHaveLength(0);
  });
});
describe("HON-48 portal rebook: the client confirmation never names the practitioner by email", () => {
  it.each(LEAKY_PRACTITIONERS)("display name %s", async (_label, displayName) => {
    practitionerRow.display_name = displayName;
    practitionerRow.email = PRACTITIONER_EMAIL;
    expect((await book()).ok).toBe(true);
    expect(confirmationPayloads).toHaveLength(1);
    expect(confirmationPayloads[0].practitionerDisplayName).toBe(CLIENT_FALLBACK);
    expectNoPractitionerEmail(renderClientConfirmation(confirmationPayloads[0].practitionerDisplayName));
  });
  it("a set display name is still used", async () => {
    await book();
    expect(confirmationPayloads[0].practitionerDisplayName).toBe("Chloe");
  });
});
