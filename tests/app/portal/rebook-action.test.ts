const cardGate = vi.hoisted(() => ({ mode: null as "test" | null, verify: vi.fn() }));
vi.mock("@/lib/booking/verify-saved-card", () => ({ verifySavedBookingCard: cardGate.verify }));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_FALLBACK, LEAKY_CALL_SITE, PRACTITIONER_EMAIL, expectNoPractitionerEmail, renderClientConfirmation } from "../../lib/email/practitioner-name-leak-helpers";
import { NEW_CLIENT_WAITLIST_SLUGS_ENV } from "@/lib/booking/new-client-waitlist";
import { APPOINTMENT_SMS_CONSENT_VERSION, APPOINTMENT_SMS_CONSENT_VERSION_FIELD, appointmentSmsConsentText, smsConsentShown } from "@/lib/sms/appointment-sms-copy";
import { SMS_CONSENT_PURPOSES } from "@/lib/sms/consent-ledger";
import { addDays, todayInTz } from "@/lib/booking/tz";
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
const OTHER_LOCAL_SERVICE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const PRACTITIONER_ID = "88888888-8888-4888-8888-888888888888";
const APPOINTMENT_ID = "99999999-9999-4999-8999-999999999999";
const HOLD_ID = "12121212-1212-4121-8121-121212121212";
const SLUG = "waitlisted-studio";
const FREE_CONSULT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAID_CONSULT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NAMED_FREE_CONSULT_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
// Constraint: noon UTC ten days out, so START - 2h and START + 1h stay on START's day (the studio is UTC) whatever the clock.
const TODAY = new Date();
const START = new Date(Date.UTC(TODAY.getUTCFullYear(), TODAY.getUTCMonth(), TODAY.getUTCDate() + 10, 12));
const START_ISO = START.toISOString();
type Session = { id: string; studioId: string; clientId: string; expiresAt: string };
type Read = { table: string; filters: Record<string, unknown> };
type Rpc = { fn: string; args: Record<string, unknown> };
const reads: Read[] = [];
const rpcs: Rpc[] = [];
const emails: Array<{ kind: string; to: string }> = [];
const practitionerRow: { display_name: string | null; email: string } = { display_name: "Chloe", email: "chloe@studio.test" };
const confirmationPayloads: Array<{ practitionerDisplayName: string | null; intakeUrl?: string | null }> = [];
let intakesIssued = 0;
const notifications: Array<{ clientId: string; appointmentId: string }> = [];
const slotCalls: Array<{ dateStr: string; durationMinutes: number }> = [];
const smsCalls: Array<{
  appointmentId: string;
  phone: string | null;
  consentAt: string | null;
  optedOutAt: string | null;
}> = [];
const throwIn = new Set<string>();
const revalidated: string[] = [];
const postResponse: Array<() => void | Promise<void>> = [];
let scannedDates: string[] = [];
const rangeCalls: Array<{ dates: string[]; durationMinutes: number; capacity?: boolean; anyAvailableServiceId?: string | null }> = [];
const fallbackIntake = {
  row: { id: "intake-1", url: "https://intake.example.test/intake/t" } as { id: string; url: string } | null,
  ensures: [] as Array<Record<string, unknown>>,
  emailed: [] as string[],
  smsResult: undefined as unknown,
};
const scenario = {
  session: {
    id: "session-1",
    studioId: SESSION_STUDIO,
    clientId: SESSION_CLIENT,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  } as Session | null,
  clientArchived: false,
  firstVisit: false,
  pricingRows: [] as { studio_id: string; client_id: string; service_name: string; effective_from: string }[],
  pricingReadError: null as { code: string } | null,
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
  policyFlags: {} as Record<string, boolean | string>,
  admissionMode: null as string | null,
  admissionSetAt: null as string | null,
  admissionReadError: null as { code: string } | null,
  visits: [] as Array<{ id: string; status: string; starts_at: string; duration_minutes?: number }>,
  capability: null as { studioId: string; clientId: string; holdId: string } | null,
  holdServiceId: null as string | null,
  stepsComplete: false,
  historyReadError: null as { code: string } | null,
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
  holdPractitioner: PRACTITIONER_ID as string | null,
};
const SERVICE_ROWS = [
  {
    id: SERVICE_ID,
    studio_id: SESSION_STUDIO,
    name: "Follow-up treatment",
    price_cents: 12_500,
    modality: "electrolysis",
    default_duration_minutes: 45,
    active: true,
  },
  {
    id: INACTIVE_SERVICE,
    studio_id: SESSION_STUDIO,
    name: "Retired treatment",
    price_cents: 98_765,
    modality: "electrolysis",
    default_duration_minutes: 45,
    active: false,
  },
  {
    id: FREE_CONSULT_ID,
    studio_id: SESSION_STUDIO,
    name: "Consultation",
    modality: "consultation",
    price_cents: 0,
    default_duration_minutes: 30,
    active: true,
  },
  {
    id: PAID_CONSULT_ID,
    studio_id: SESSION_STUDIO,
    name: "Consultation",
    modality: "consultation",
    price_cents: 5_000,
    default_duration_minutes: 30,
    active: true,
  },
  {
    id: NAMED_FREE_CONSULT_ID,
    studio_id: SESSION_STUDIO,
    name: "NEW CLIENT Consultation",
    modality: null,
    price_cents: 0,
    default_duration_minutes: 30,
    active: true,
  },
  {
    id: OTHER_LOCAL_SERVICE,
    studio_id: SESSION_STUDIO,
    name: "Another bookable service",
    modality: "electrolysis",
    default_duration_minutes: 45,
    price_cents: 1_234_567,
    active: true,
  },
  {
    id: OTHER_STUDIO_SERVICE,
    studio_id: OTHER_STUDIO,
    name: "Another studio's service",
    price_cents: 76_543,
    modality: "electrolysis",
    default_duration_minutes: 45,
    active: true,
  },
];
function resolveRow(table: string, f: Record<string, unknown>, columns = "") {
  if (table === "clients") {
    if (scenario.clientReadError) return { data: null, error: scenario.clientReadError };
    if (f.id !== SESSION_CLIENT || f.studio_id !== SESSION_STUDIO) {
      return { data: null, error: null };
    }
    return {
      data: {
        id: SESSION_CLIENT,
        name: "Returning Client",
        email: scenario.clientEmail,
        phone: scenario.clientPhone,
        sms_consent_at: scenario.smsConsentAt,
        sms_opted_out_at: scenario.smsOptedOutAt,
        awaiting_first_booking: scenario.firstVisit,
        archived_at: scenario.clientArchived ? new Date().toISOString() : null,
      },
      error: null,
    };
  }
  if (table === "studios") {
    if (scenario.studioReadError) return { data: null, error: scenario.studioReadError };
    if (scenario.admissionReadError && columns.includes("new_client_admission_mode")) {
      return { data: null, error: scenario.admissionReadError };
    }
    if (scenario.studioMissing || f.id !== SESSION_STUDIO) {
      return { data: null, error: null };
    }
    return {
      data: {
        id: SESSION_STUDIO,
        booking_all_card_mode: cardGate.mode,
        slug: SLUG,
        name: "Maple Studio",
        owner_email: "owner@studio.test",
        timezone: scenario.timezone,
        default_appointment_duration_minutes: 45,
        buffer_minutes: 0,
        public_booking_horizon_months: scenario.horizonMonths,
        send_confirmation_emails: scenario.sendConfirmationEmails,
        ...scenario.policyFlags,
        new_client_admission_mode: scenario.admissionMode,
        new_client_admission_mode_set_at: scenario.admissionSetAt,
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
    return { data: f.id === undefined ? rows : rows[0] ?? null, error: null };
  }
  if (table === "client_pricing") {
    if (scenario.pricingReadError) return { data: null, error: scenario.pricingReadError };
    const rows = scenario.pricingRows.filter((r) =>
      (f.studio_id === undefined || r.studio_id === f.studio_id) &&
      (f.client_id === undefined || r.client_id === f.client_id) &&
      (f["effective_from <="] === undefined || r.effective_from <= String(f["effective_from <="])),
    );
    return { data: rows, error: null };
  }
  if (table === "public_booking_holds") {
    if (f.id !== HOLD_ID || f.studio_id !== SESSION_STUDIO || f.client_id !== SESSION_CLIENT) {
      return { data: [], error: null };
    }
    return {
      data: {
        id: HOLD_ID, studio_id: SESSION_STUDIO, client_id: SESSION_CLIENT,
        service_id: scenario.holdServiceId ?? SERVICE_ID, practitioner_id: scenario.holdPractitioner,
        starts_at: START_ISO, ends_at: new Date(START.getTime() + 45 * 60_000).toISOString(),
        expires_at: new Date(Date.now() + 20 * 60_000).toISOString(),
      },
      error: null,
    };
  }
  if (table === "client_intake_forms" && f.studio_id === SESSION_STUDIO && f.client_id === SESSION_CLIENT) {
    return { data: { responses: {} }, error: null };
  }
  if (table === "appointments") {
    if (scenario.historyReadError) return { data: null, error: scenario.historyReadError };
    const rows = scenario.visits.filter(
      (v) =>
        f.studio_id === SESSION_STUDIO &&
        f.client_id === SESSION_CLIENT &&
        f.status !== undefined &&
        v.status === f.status,
    );
    return { data: rows, error: null };
  }
  if (table === "sessions") {
    return { data: [], error: null };
  }
  if (table === "studio_availability_default") {
    if (scenario.availabilityReadError) {
      return { data: null, error: scenario.availabilityReadError };
    }
    if (f.studio_id !== SESSION_STUDIO || f.practitioner_id !== null) {
      return { data: [], error: null };
    }
    return {
      data: Array.from({ length: scenario.openWeeklyDays }, () => ({
        is_open: true,
        open_time: "09:00",
        close_time: "17:00",
      })),
      error: null,
    };
  }
  if (table === "practitioners") {
    if (f.role === "owner" && f.active === true && f.studio_id === SESSION_STUDIO) {
      return { data: [{ id: "owner-1", display_name: "Synthetic owner", email: "owner@example.test" }], error: null };
    }
    if (f.id !== PRACTITIONER_ID || f.studio_id !== SESSION_STUDIO) {
      return { data: null, error: null };
    }
    return {
      data: {
        id: PRACTITIONER_ID,
        display_name: practitionerRow.display_name,
        email: practitionerRow.email,
      },
      error: null,
    };
  }
  return { data: null, error: null };
}
function makeChain(table: string) {
  const filters: Record<string, unknown> = {};
  const chain: Record<string, unknown> = {};
  const self = () => chain as never;
  let columns = "";
  Object.assign(chain, {
    select: (value: string) => {
      columns = value;
      return chain;
    },
    order: self,
    limit: self,
    range: self,
    is: (col: string, val: unknown) => {
      filters[col] = val;
      return chain;
    },
    in: (col: string, vals: unknown[]) => {
      filters[`${col} in`] = vals;
      return chain;
    },
    gt: self,
    gte: (col: string, val: unknown) => {
      filters[`${col} >=`] = val;
      return chain;
    },
    lte: (col: string, val: unknown) => {
      filters[`${col} <=`] = val;
      return chain;
    },
    lt: (col: string, val: unknown) => {
      filters[`${col} <`] = val;
      return chain;
    },
    neq: (col: string, val: unknown) => {
      filters[`${col} !=`] = val;
      return chain;
    },
    eq: (col: string, val: unknown) => {
      filters[col] = val;
      return chain;
    },
    maybeSingle: async () => {
      reads.push({ table, filters: { ...filters } });
      return resolveRow(table, filters, columns);
    },
    single: async () => {
      reads.push({ table, filters: { ...filters } });
      return resolveRow(table, filters);
    },
    insert: () => {
      throw new Error(`unexpected direct insert into ${table}`);
    },
    update: self,
    then: (resolve: (v: unknown) => unknown) => {
      reads.push({ table, filters: { ...filters } });
      const r = resolveRow(table, filters) as { data: unknown; error: unknown };
      return Promise.resolve({
        data: Array.isArray(r.data) ? r.data : r.data ? [r.data] : [],
        error: r.error,
      }).then(resolve);
    },
  });
  return chain;
}
const admin = {
  from: (table: string) => makeChain(table),
  rpc: async (fn: string, args: Record<string, unknown>) => {
    rpcs.push({ fn, args });
    if (fn !== "create_public_appointment" && fn !== "confirm_public_booking_hold_with_policy") return { data: null, error: null };
    if (scenario.commandError) return { data: null, error: scenario.commandError };
    const created = scenario.commandResult === "created";
    return {
      data: [
        {
          result: scenario.commandResult,
          appointment_id:
            created && !scenario.suppressAppointmentId ? APPOINTMENT_ID : null,
          starts_at: START_ISO,
          ends_at: new Date(START.getTime() + 45 * 60_000).toISOString(),
          duration_minutes: 45,
          practitioner_id: PRACTITIONER_ID,
          created_at: new Date().toISOString(),
          first_visit_sms_consent_at: created && args.p_first_visit_sms_phone ? new Date().toISOString() : null,
        },
      ],
      error: null,
    };
  },
};
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/booking/required-steps", async (orig) => {
  const real = await orig<typeof import("@/lib/booking/required-steps")>();
  return {
    ...real,
    loadPendingBookingSteps: (studioId: string, clientId: string) =>
      scenario.stepsComplete
        ? Promise.resolve({ ok: true as const, steps: { complete: true, intake: false, consents: [], card: false } as never })
        : real.loadPendingBookingSteps(studioId, clientId),
  };
});
vi.mock("@/lib/booking/first-visit-capability", () => ({ getFirstVisitCapability: async () => scenario.capability }));
const smsConsentLedger = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/booking/first-booking-sms", () => ({ firstBookingSmsFingerprint: async () => "synthetic-sms-fingerprint" }));
vi.mock("@/lib/sms/consent-ledger-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/consent-ledger-store")>()),
  recordSmsConsent: async (_admin: unknown, input: Record<string, unknown>) => {
    smsConsentLedger.calls.push(input);
    return { ok: true, rows: 1 };
  },
}));
vi.mock("@/lib/portal/session", () => ({
  getCurrentPortalSession: async () => scenario.session,
  requirePortalSessionForAction: async (expired: string) => {
    const s = await (async () => scenario.session)();
    return s
      ? { ok: true as const, session: s }
      : { ok: false as const, code: "session_expired" as const, error: expired };
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1", "user-agent": "Synthetic/1.0" }),
}));
vi.mock("next/server", () => ({
  after: (task: () => void | Promise<void>) => { postResponse.push(task); },
}));
vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => {
    revalidated.push(path);
    if (throwIn.has("revalidate")) throw new TypeError("outside request scope");
  },
}));
vi.mock("@/lib/app-origin", () => ({
  getRequiredAppOrigin: () => "https://studio.example.test",
}));
vi.mock("@/lib/booking/slots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/booking/slots")>();
  return {
    ...actual,
    getAvailableSlots: async (
      _admin: unknown,
      _studio: unknown,
      dateStr: string,
      durationMinutes: number,
    ) => {
      slotCalls.push({ dateStr, durationMinutes });
      if (scenario.dayReadError !== null) throw scenario.dayReadError;
      if (scenario.generatedSlots) return scenario.generatedSlots;
      return scenario.slotOffered
        ? [
            {
              start: START_ISO,
              end: new Date(START.getTime() + 45 * 60_000).toISOString(),
              startLabel: "10:00 AM",
            },
          ]
        : [];
    },
  };
});
vi.mock("@/lib/booking/public-slot-range", async (importOriginal) => {
  const { filterFutureSlots } = await import("@/lib/booking/slots");
  const actual = await importOriginal<typeof import("@/lib/booking/public-slot-range")>();
  return {
    anyAvailableUnionServiceId: actual.anyAvailableUnionServiceId,
    loadPublicSlotsByDate: async (
      _admin: unknown,
      ctx: { serviceDurationMinutes: number; practitionerCapacityEnabled?: boolean; anyAvailableServiceId?: string | null },
      dates: readonly string[],
    ) => {
      scannedDates = [...dates];
      rangeCalls.push({
        dates: [...dates],
        durationMinutes: ctx.serviceDurationMinutes,
        capacity: ctx.practitionerCapacityEnabled,
        anyAvailableServiceId: ctx.anyAvailableServiceId,
      });
      if (scenario.rangeReadFails) {
        return { ok: false, error: "Availability could not be read." };
      }
      const raw = scenario.generatedSlots
        ? scenario.generatedSlots
        : scenario.slotOffered
          ? [
              {
                start: START_ISO,
                end: new Date(START.getTime() + 45 * 60_000).toISOString(),
                startLabel: "10:00 AM",
              },
            ]
          : [];
      const byDate = dates
        .map((d) => ({ date: d, slots: filterFutureSlots(raw) }))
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
    smsCalls.push({
      appointmentId: p.appointmentId,
      phone: p.client.phone,
      consentAt: p.client.sms_consent_at,
      optedOutAt: p.client.sms_opted_out_at,
    });
    return fallbackIntake.smsResult ?? { ok: true };
  },
}));
vi.mock("@/lib/intake/queries", () => ({
  ensureIntakeForClient: async (p: Record<string, unknown>) => {
    if (throwIn.has("intake")) throw new TypeError("intake blew up");
    intakesIssued += 1;
    fallbackIntake.ensures.push(p);
    return { id: "intake-1", url: "https://studio.example.test/intake/abc" };
  },
  stampIntakeLinkEmailed: async (_admin: unknown, intakeId: string) => {
    fallbackIntake.emailed.push(intakeId);
  },
}));
vi.mock("@/lib/treatment-time/queries", () => ({
  buildTreatmentTimeLine: () => null,
  getTreatmentTimeContextForEmail: async () => ({ sessionCount: 0, totalMinutes: 0 }),
}));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: async (p: { clientEmail: string; practitionerDisplayName: string | null; intakeUrl: string | null }) => {
    if (throwIn.has("confirmation_email")) throw new TypeError("sender blew up");
    confirmationPayloads.push({ practitionerDisplayName: p.practitionerDisplayName, intakeUrl: p.intakeUrl });
    emails.push({ kind: "client_confirmation", to: p.clientEmail });
    return scenario.confirmationEmailOk
      ? { ok: true }
      : { ok: false, error: "provider refused", retryable: true };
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
  holdPortalSlotAction,
  loadPortalRebookSlotsAction,
  loadPortalRebookNextAvailableAction,
  loadPortalVisitWeekAction,
} = await import("@/app/portal/rebook-actions");
const { portalPageOwner } = await import("@/lib/portal/page-owner");
const ownerOf = (clientId: string) => portalPageOwner({ studioId: SESSION_STUDIO, clientId });
function form(over: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set("page_owner", ownerOf(SESSION_CLIENT));
  fd.set("serviceId", SERVICE_ID);
  fd.set("startsAt", START_ISO);
  for (const [k, v] of Object.entries(over)) {
    if (v === "") fd.delete(k);
    else fd.set(k, v);
  }
  return fd;
}
const commits = () => rpcs.filter((r) => r.fn === "create_public_appointment");
beforeEach(() => {
  cardGate.mode = null;
  cardGate.verify.mockReset();
  reads.length = 0;
  confirmationPayloads.length = 0;
  intakesIssued = 0;
  practitionerRow.display_name = "Chloe";
  practitionerRow.email = "chloe@studio.test";
  rpcs.length = 0;
  emails.length = 0;
  notifications.length = 0;
  slotCalls.length = 0;
  rangeCalls.length = 0;
  scannedDates = [];
  smsCalls.length = 0;
  fallbackIntake.ensures.length = 0;
  fallbackIntake.emailed.length = 0;
  fallbackIntake.smsResult = undefined;
  revalidated.length = 0;
  postResponse.length = 0;
  throwIn.clear();
  delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
  Object.assign(scenario, {
    session: {
      id: "session-1",
      studioId: SESSION_STUDIO,
      clientId: SESSION_CLIENT,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    },
    clientArchived: false,
    firstVisit: false,
    pricingRows: [],
    pricingReadError: null,
    timezone: "UTC",
    horizonMonths: 3,
    clientEmail: "returning@example.test",
    clientPhone: "+15550100",
    smsConsentAt: null,
    smsOptedOutAt: null,
    generatedSlots: null,
    clientReadError: null,
    studioReadError: null,
    studioMissing: false,
    sendConfirmationEmails: true,
    policyFlags: {},
    admissionMode: null,
    admissionSetAt: null,
    admissionReadError: null,
    visits: [],
    capability: null,
    holdServiceId: null,
    stepsComplete: false,
    historyReadError: null,
    notifyPractitioner: true,
    serviceReadError: null,
    rangeReadFails: false,
    dayReadError: null,
    openWeeklyDays: 3,
    availabilityReadError: null,
    slotOffered: true,
    commandResult: "created",
    commandError: null,
    suppressAppointmentId: false,
    confirmationEmailOk: true,
  });
});
describe("A. an authenticated portal client can book a new appointment", () => {
  it("commits through the canonical command and acknowledges truthfully", async () => {
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.appointmentId).toBe(APPOINTMENT_ID);
    expect(out.serviceName).toBe("Follow-up treatment");
    expect(out.startsAt).toBe(START_ISO);
    expect(out.manageUrl).toContain("https://studio.example.test/manage/");
    expect(commits()).toHaveLength(1);
  });
  it("uses create_public_appointment and NO other appointment writer", async () => {
    await bookAnotherAppointmentAction(form());
    expect(rpcs.map((r) => r.fn)).toEqual(["create_public_appointment"]);
  });
});
describe("B. the appointment belongs to the EXACT session client", () => {
  it("binds p_client_id and p_studio_id from the session", async () => {
    await bookAnotherAppointmentAction(form());
    expect(commits()[0].args.p_client_id).toBe(SESSION_CLIENT);
    expect(commits()[0].args.p_studio_id).toBe(SESSION_STUDIO);
  });
  it("follows the session when the session names a different client", async () => {
    const otherClient = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    scenario.session = {
      id: "session-2",
      studioId: SESSION_STUDIO,
      clientId: otherClient,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(false);
    const clientRead = reads.find((r) => r.table === "clients");
    expect(clientRead?.filters.id).toBe(otherClient);
    expect(commits()).toHaveLength(0);
  });
  it("scopes the client lookup by the session studio AND the session client", async () => {
    await bookAnotherAppointmentAction(form());
    const clientRead = reads.find((r) => r.table === "clients");
    expect(clientRead?.filters).toMatchObject({
      id: SESSION_CLIENT,
      studio_id: SESSION_STUDIO,
    });
  });
  it("notifies the practitioner about the SESSION's client", async () => {
    await bookAnotherAppointmentAction(form());
    expect(notifications).toEqual([
      { clientId: SESSION_CLIENT, appointmentId: APPOINTMENT_ID },
    ]);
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
  it("ignores ALL of them at once", async () => {
    const out = await bookAnotherAppointmentAction(form(FORGERIES));
    expect(out.ok).toBe(true);
    expect(commits()[0].args.p_client_id).toBe(SESSION_CLIENT);
    expect(commits()[0].args.p_studio_id).toBe(SESSION_STUDIO);
    for (const r of reads) {
      expect(Object.values(r.filters)).not.toContain(FORGED_CLIENT);
      expect(Object.values(r.filters)).not.toContain(OTHER_STUDIO);
      expect(Object.values(r.filters)).not.toContain("someone.else@example.test");
    }
  });
});
describe("C2. a page left open for another client", () => {
  it.each([["another client", ownerOf(FORGED_CLIENT)], ["nobody known", ""]])("books nothing for the new sign-in when the page belongs to %s", async (_label, page_owner) => {
    const out = await bookAnotherAppointmentAction(form({ page_owner }));
    expect(out).toMatchObject({ ok: false, error: expect.stringMatching(/reload/i) });
    expect(rpcs).toEqual([]);
  });
  it.each([["another client", ownerOf(FORGED_CLIENT)], ["nobody known", ""]])("reserves no time for the new sign-in when the page belongs to %s", async (_label, page_owner) => {
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    const out = await holdPortalSlotAction(form({ page_owner }));
    expect(out).toMatchObject({ ok: false, error: expect.stringMatching(/reload/i) });
    expect(rpcs).toEqual([]);
  });
  it("still reserves a time for the client whose page it is", async () => {
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    await holdPortalSlotAction(form());
    expect(rpcs.map((r) => [r.fn, r.args.p_client_id])).toEqual([["create_public_booking_hold", SESSION_CLIENT]]);
  });
});
describe("D. a portal client of studio A cannot book studio B", () => {
  it("refuses a service that belongs to another studio", async () => {
    const out = await bookAnotherAppointmentAction(
      form({ serviceId: OTHER_STUDIO_SERVICE }),
    );
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("service_unavailable");
    expect(out.error).toBe(PORTAL_REBOOK_SERVICE_UNAVAILABLE);
    expect(commits()).toHaveLength(0);
  });
  it("asks the services table for the SESSION's studio, never the submitted one", async () => {
    await bookAnotherAppointmentAction(
      form({ serviceId: OTHER_STUDIO_SERVICE, studio_id: OTHER_STUDIO }),
    );
    const serviceRead = reads.find((r) => r.table === "services");
    expect(serviceRead?.filters.studio_id).toBe(SESSION_STUDIO);
    expect(serviceRead?.filters.active).toBe(true);
  });
  it("the slot loader is scoped to the session studio too", async () => {
    const out = await loadPortalRebookSlotsAction({
      serviceId: OTHER_STUDIO_SERVICE,
      date: START_ISO.slice(0, 10),
    });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("service_unavailable");
  });
});
describe("E. a logged-out visitor cannot use the portal booking action", () => {
  it("refuses with session_expired and reads NOTHING", async () => {
    scenario.session = null;
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("session_expired");
    expect(out.error).toBe(PORTAL_REBOOK_SESSION_EXPIRED);
    expect(reads).toHaveLength(0);
    expect(rpcs).toHaveLength(0);
  });
  it("refuses the slot loader too", async () => {
    scenario.session = null;
    const out = await loadPortalRebookSlotsAction({
      serviceId: SERVICE_ID,
      date: START_ISO.slice(0, 10),
    });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("session_expired");
    expect(reads).toHaveLength(0);
  });
  it("a forged identity does NOT rescue a missing session", async () => {
    scenario.session = null;
    const out = await bookAnotherAppointmentAction(
      form({ client_id: SESSION_CLIENT, studio_id: SESSION_STUDIO }),
    );
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("session_expired");
    expect(rpcs).toHaveLength(0);
  });
});
describe("F. an archived client cannot book", () => {
  it("refuses, commits nothing, and does not say WHY", async () => {
    scenario.clientArchived = true;
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("unavailable");
    expect(out.error).toBe(PORTAL_REBOOK_GENERIC_REFUSAL);
    expect(out.error).not.toMatch(/archiv/i);
    expect(commits()).toHaveLength(0);
  });
  it("an unreadable studio row is refused, not treated as a missing studio", async () => {
    scenario.studioReadError = { code: "57014" };
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("unavailable");
    expect(commits()).toHaveLength(0);
  });
});
describe("G. an inactive service is refused", () => {
  it("refuses before any command is issued", async () => {
    const out = await bookAnotherAppointmentAction(form({ serviceId: INACTIVE_SERVICE }));
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("service_unavailable");
    expect(commits()).toHaveLength(0);
  });
});
describe("H. a stale or taken slot is refused", () => {
  it("refuses a start the public grid does not offer, before the command", async () => {
    scenario.slotOffered = false;
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("slot_taken");
    expect(out.error).toBe(PORTAL_REBOOK_SLOT_TAKEN);
    expect(commits()).toHaveLength(0);
  });
  it("refuses a start in the past", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-20T12:00:00.000Z"));
    try {
      const past = new Date(Date.now() - 60_000).toISOString();
      const out = await bookAnotherAppointmentAction(form({ startsAt: past }));
      expect(out.ok).toBe(false);
      if (out.ok) throw new Error("unreachable");
      expect(out.code).toBe("slot_taken");
      expect(commits()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("refuses a date beyond the studio's booking horizon", async () => {
    const farOut = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000).toISOString();
    const out = await bookAnotherAppointmentAction(form({ startsAt: farOut }));
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("outside_window");
    expect(commits()).toHaveLength(0);
  });
});
describe("I. the command's availability refusals reach the client as 'pick another time'", () => {
  it("a held Any available time that nobody can take any more asks the client to pick another", async () => {
    scenario.policyFlags = { booking_steps_v6_enabled: true, public_practitioner_choice_enabled: true };
    scenario.commandResult = "no_practitioner_available";
    expect(await bookAnotherAppointmentAction(form({ holdId: HOLD_ID }))).toMatchObject({ ok: false, code: "slot_taken" });
  });
  it("never echoes a tenancy or eligibility code to the client", async () => {
    for (const code of [
      "invalid_client",
      "studio_not_found",
      "not_eligible",
      "public_booking_unavailable",
      "invalid_practitioner",
    ]) {
      scenario.commandResult = code;
      const out = await bookAnotherAppointmentAction(form());
      expect(out.ok).toBe(false);
      if (out.ok) throw new Error("unreachable");
      expect(out.code).toBe("unavailable");
      expect(out.error).not.toContain(code);
    }
  });
  it("a `created` with no appointment id is a refusal, never a success", async () => {
    scenario.suppressAppointmentId = true;
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("unavailable");
  });
});
describe("K. a WAIT-enabled studio still lets an authenticated returning client rebook", () => {
  it("books normally with the studio named in the waitlist env", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok, "a returning client is not re-admitted, so WAIT cannot refuse them").toBe(true);
    expect(commits()).toHaveLength(1);
  });
});
describe("EMERG-01: a waitlisted studio's free consultation is not self-bookable from the portal", () => {
  it("refuses to book the free consultation, before any appointment command", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("service_unavailable");
    expect(commits(), "no appointment command for a waitlist-only consultation").toHaveLength(0);
  });
  it("refuses the name-only free consultation the same way", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const out = await bookAnotherAppointmentAction(form({ serviceId: NAMED_FREE_CONSULT_ID }));
    expect(out.ok).toBe(false);
    expect(commits()).toHaveLength(0);
  });
  it("offers no times and no next-available day for it", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const slots = await loadPortalRebookSlotsAction({
      serviceId: FREE_CONSULT_ID,
      date: START_ISO.slice(0, 10),
    });
    expect(slots.ok).toBe(false);
    if (slots.ok) throw new Error("unreachable");
    expect(slots.code).toBe("service_unavailable");
    const next = await loadPortalRebookNextAvailableAction({
      serviceId: FREE_CONSULT_ID,
      fromDate: START_ISO.slice(0, 10),
    });
    expect(next.ok).toBe(false);
    if (next.ok) throw new Error("unreachable");
    expect(next.code).toBe("service_unavailable");
  });
  it("leaves it off the portal menu", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const { getPortalBookableServices } = await import("@/lib/portal/queries");
    const ids = ((await getPortalBookableServices(SESSION_STUDIO, SESSION_CLIENT)) ?? []).map((s) => s.id);
    expect(ids).not.toContain(FREE_CONSULT_ID);
    expect(ids).not.toContain(NAMED_FREE_CONSULT_ID);
    expect(ids).toEqual(expect.arrayContaining([SERVICE_ID, PAID_CONSULT_ID]));
  });
  it("CONTROL: an ordinary treatment still books at the same studio", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(true);
    expect(commits()).toHaveLength(1);
  });
  it("CONTROL: a PAID consultation still books (the rule is free consultations only)", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const out = await bookAnotherAppointmentAction(form({ serviceId: PAID_CONSULT_ID }));
    expect(out.ok).toBe(true);
    expect(commits()).toHaveLength(1);
  });
  const STAMPED = "2026-01-01T00:00:00Z";
  it("stored CLOSED, slug NOT on the env list: the free consultation is refused", async () => {
    scenario.admissionMode = "closed";
    scenario.admissionSetAt = STAMPED;
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("service_unavailable");
    expect(commits()).toHaveLength(0);
    const { getPortalBookableServices } = await import("@/lib/portal/queries");
    const ids = ((await getPortalBookableServices(SESSION_STUDIO, SESSION_CLIENT)) ?? []).map((s) => s.id);
    expect(ids).not.toContain(FREE_CONSULT_ID);
    expect(ids).not.toContain(NAMED_FREE_CONSULT_ID);
  });
  it("stored WAITLIST, slug NOT on the env list: the free consultation is refused", async () => {
    scenario.admissionMode = "waitlist";
    scenario.admissionSetAt = STAMPED;
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(false);
    expect(commits()).toHaveLength(0);
  });
  it("CONTROL: stored OPEN, slug NOT on the env list: the free consultation still books", async () => {
    scenario.admissionMode = "open";
    scenario.admissionSetAt = STAMPED;
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(true);
    expect(commits()).toHaveLength(1);
  });
  it("stored OPEN but the slug IS on the env list: still refused (either authority suffices)", async () => {
    scenario.admissionMode = "open";
    scenario.admissionSetAt = STAMPED;
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(false);
    expect(commits()).toHaveLength(0);
  });
  it("CONTROL: a treatment and a paid consultation still book at a CLOSED studio", async () => {
    scenario.admissionMode = "closed";
    scenario.admissionSetAt = STAMPED;
    expect((await bookAnotherAppointmentAction(form())).ok).toBe(true);
    expect((await bookAnotherAppointmentAction(form({ serviceId: PAID_CONSULT_ID }))).ok).toBe(true);
    expect(commits()).toHaveLength(2);
  });
  it("an unreadable admission mode is 'unavailable', never a menu", async () => {
    scenario.admissionReadError = { code: "57014" };
    const { getPortalBookableServices } = await import("@/lib/portal/queries");
    expect(await getPortalBookableServices(SESSION_STUDIO, SESSION_CLIENT)).toBeNull();
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(false);
    expect(commits()).toHaveLength(0);
  });
  it("an unreadable studio row is 'unavailable', never a menu", async () => {
    scenario.studioReadError = { code: "57014" };
    const { getPortalBookableServices } = await import("@/lib/portal/queries");
    expect(await getPortalBookableServices(SESSION_STUDIO, SESSION_CLIENT)).toBeNull();
  });
  it("an ESTABLISHED client (a past completed visit) keeps the free consultation", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    scenario.visits = [{ id: "visit-1", status: "completed", starts_at: "2026-06-01T15:00:00Z" }];
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(true);
    expect(commits()).toHaveLength(1);
  });
  it("only cancelled / no-show visits do not establish the client", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    scenario.visits = [
      { id: "v1", status: "cancelled", starts_at: "2026-06-01T15:00:00Z" },
      { id: "v2", status: "no_show", starts_at: "2026-06-02T15:00:00Z" },
    ];
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(false);
    expect(commits()).toHaveLength(0);
  });
  it("a past CONFIRMED visit never marked complete does not establish the client", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    scenario.visits = [{ id: "v1", status: "confirmed", starts_at: "2026-06-01T15:00:00Z" }];
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(false);
    expect(commits()).toHaveLength(0);
  });
  it("an unreadable history is 'unavailable', never a menu", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    scenario.historyReadError = { code: "57014" };
    const { getPortalBookableServices } = await import("@/lib/portal/queries");
    expect(await getPortalBookableServices(SESSION_STUDIO, SESSION_CLIENT)).toBeNull();
    expect(commits()).toHaveLength(0);
  });
  it("CONTROL: the free consultation still books at a studio that is not waitlisted", async () => {
    const out = await bookAnotherAppointmentAction(form({ serviceId: FREE_CONSULT_ID }));
    expect(out.ok).toBe(true);
    expect(commits()).toHaveLength(1);
    const { getPortalBookableServices } = await import("@/lib/portal/queries");
    const ids = ((await getPortalBookableServices(SESSION_STUDIO, SESSION_CLIENT)) ?? []).map((s) => s.id);
    expect(ids).toContain(FREE_CONSULT_ID);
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
          const out = await bookAnotherAppointmentAction(form());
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
describe("booking confirmation route revalidation", () => {
  const paths = ["/portal", "/calendar", "/calendar/upcoming"];

  it("returns a held booking and its management link before revalidating the now-consumed finish page", async () => {
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    const out = await bookAnotherAppointmentAction(form({ holdId: HOLD_ID, notes: "Synthetic proof" }));
    expect(out).toMatchObject({ ok: true, appointmentId: APPOINTMENT_ID, manageUrl: expect.stringMatching(/\/manage\//), refreshPage: false });
    expect(rpcs.filter((rpc) => rpc.fn === "confirm_public_booking_hold_with_policy")).toEqual([expect.objectContaining({
      args: expect.objectContaining({ p_hold_id: HOLD_ID, p_client_id: SESSION_CLIENT, p_notes: "Synthetic proof", p_policy_hash: null }),
    })]);
    expect(revalidated).toEqual([]);
    expect(postResponse).toHaveLength(1);
    await postResponse[0]();
    expect(revalidated).toEqual(paths);
  });

  it.each([
    ["nothing switched on", {}, null, false],
    ["Any available with choice on", { public_practitioner_choice_enabled: true }, null, true],
    ["Any available with individual hours on", { practitioner_hours_enabled: true }, null, true],
    ["a practitioner the client chose", { public_practitioner_choice_enabled: true }, PRACTITIONER_ID, false],
    ["Any available in capacity mode", { practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true }, null, false],
  ])("%s: the owner is emailed only about visits Hone assigned", async (_name, flags, chosen, ownerToo) => {
    scenario.policyFlags = { booking_steps_v6_enabled: true, ...flags };
    scenario.holdPractitioner = chosen;
    try {
      const fd = form();
      fd.set("holdId", HOLD_ID);
      expect((await bookAnotherAppointmentAction(fd)).ok).toBe(true);
      const notified = emails.filter((e) => e.kind === "practitioner_notification").map((e) => e.to);
      expect(notified).toEqual([practitionerRow.email, ...(ownerToo ? ["owner@example.test"] : [])]);
    } finally {
      scenario.holdPractitioner = PRACTITIONER_ID;
    }
  });
  it("does not revalidate failed held bookings, and a legacy booking revalidates after the response and asks the page to refresh", async () => {
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    scenario.commandResult = "time_unavailable";
    expect(await bookAnotherAppointmentAction(form({ holdId: HOLD_ID }))).toMatchObject({ ok: false, code: "slot_taken" });
    expect(revalidated).toEqual([]);
    expect(postResponse).toHaveLength(0);

    scenario.policyFlags = {};
    scenario.commandResult = "created";
    expect(await bookAnotherAppointmentAction(form())).toMatchObject({ ok: true, refreshPage: true });
    expect(revalidated).toEqual([]);
    expect(postResponse).toHaveLength(1);
    await postResponse[0]();
    expect(revalidated).toEqual(paths);
  });
});

describe("booking policy acceptance is sent with the held booking", () => {
  const POLICY_HASH = "a".repeat(64);
  const confirmArgs = () => rpcs.filter((rpc) => rpc.fn === "confirm_public_booking_hold_with_policy").map((rpc) => rpc.args);

  it("sends the shown policy hash, the typed name and hashed device details only when the client accepted", async () => {
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    const out = await bookAnotherAppointmentAction(form({
      holdId: HOLD_ID, policy_accepted: "true", policy_hash: POLICY_HASH, signature_name: "  Synthetic Signer ",
    }));
    expect(out).toMatchObject({ ok: true });
    const [args] = confirmArgs();
    expect(args).toMatchObject({ p_policy_hash: POLICY_HASH, p_typed_name: "Synthetic Signer" });
    expect(args?.p_ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(args?.p_user_agent_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(args)).not.toContain("203.0.113.7");
  });

  it.each([
    ["no tick", { policy_hash: POLICY_HASH }],
    ["a tick without a hash", { policy_accepted: "true" }],
    ["a malformed hash", { policy_accepted: "true", policy_hash: "not-a-hash" }],
  ])("sends no acceptance for %s", async (_label, fields) => {
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    await bookAnotherAppointmentAction(form({ holdId: HOLD_ID, signature_name: "Synthetic Signer", ...fields }));
    expect(confirmArgs()).toEqual([expect.objectContaining({
      p_policy_hash: null, p_typed_name: null, p_ip_hash: null, p_user_agent_hash: null,
    })]);
  });

  it("asks the client to reload when the studio changed its policy", async () => {
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    scenario.commandResult = "policy_changed";
    expect(await bookAnotherAppointmentAction(form({ holdId: HOLD_ID, policy_accepted: "true", policy_hash: POLICY_HASH })))
      .toMatchObject({ ok: false, code: "policy_changed", error: expect.stringMatching(/updated its booking policy/) });
    expect(postResponse).toHaveLength(0);
  });
});

describe("a committed booking survives every downstream failure", () => {
  it("reports `disabled` when the studio switched confirmations off", async () => {
    scenario.sendConfirmationEmails = false;
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok && out.confirmationEmailStatus).toBe("disabled");
    expect(emails.filter((e) => e.kind === "client_confirmation")).toHaveLength(0);
  });
  it("emails the address ON FILE, never one that was typed", async () => {
    await bookAnotherAppointmentAction(form({ email: "attacker@example.test" }));
    expect(emails.map((e) => e.to)).not.toContain("attacker@example.test");
    expect(emails).toContainEqual({
      kind: "client_confirmation",
      to: "returning@example.test",
    });
  });
  it("honours the practitioner notification toggle", async () => {
    scenario.notifyPractitioner = false;
    await bookAnotherAppointmentAction(form());
    expect(emails.filter((e) => e.kind === "practitioner_notification")).toHaveLength(0);
  });
  it("notifies the AUTHORITATIVE assigned practitioner when the toggle is on", async () => {
    await bookAnotherAppointmentAction(form());
    expect(emails).toContainEqual({
      kind: "practitioner_notification",
      to: "chloe@studio.test",
    });
  });
});
describe("the command never receives a parameter it must not receive", () => {
  it("sends exactly the seven server-prepared arguments", async () => {
    await bookAnotherAppointmentAction(form({ notes: "hello" }));
    expect(Object.keys(commits()[0].args).sort()).toEqual([
      "p_cancellation_token_hash",
      "p_client_id",
      "p_notes",
      "p_referral_source",
      "p_service_id",
      "p_starts_at",
      "p_studio_id",
    ]);
  });
  it("persists only the HASH of the management token", async () => {
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    const hash = commits()[0].args.p_cancellation_token_hash as string;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const raw = out.manageUrl.split("/manage/")[1];
    expect(raw.length).toBeGreaterThan(0);
    expect(hash).not.toContain(raw);
  });
  it("sends a millisecond-precise start, which the command requires", async () => {
    await bookAnotherAppointmentAction(form());
    const sent = commits()[0].args.p_starts_at as string;
    expect(new Date(sent).toISOString()).toBe(sent);
    expect(sent).toBe(START_ISO);
  });
});
describe("P2-1. only slots the public contract would accept are offered", () => {
  const today = () => todayInTz(scenario.timezone);
  function pastAndFuture() {
    const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
    past.setUTCSeconds(0, 0);
    const soon = new Date(Date.now() + 3 * 60 * 60 * 1000);
    soon.setUTCSeconds(0, 0);
    return {
      past: past.toISOString(),
      soon: soon.toISOString(),
      slots: [
        { start: past.toISOString(), end: past.toISOString(), startLabel: "past" },
        { start: soon.toISOString(), end: soon.toISOString(), startLabel: "soon" },
      ],
    };
  }
  it("never offers a start that has already elapsed today", async () => {
    const { past, slots } = pastAndFuture();
    scenario.generatedSlots = slots;
    const out = await loadPortalRebookSlotsAction({
      serviceId: SERVICE_ID,
      date: today(),
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.slots.map((s) => s.start)).not.toContain(past);
  });
  it("DOES offer a still-future start on the same day", async () => {
    const { soon, slots } = pastAndFuture();
    scenario.generatedSlots = slots;
    const out = await loadPortalRebookSlotsAction({
      serviceId: SERVICE_ID,
      date: today(),
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.slots.map((s) => s.start)).toContain(soon);
    expect(out.slots).toHaveLength(1);
  });
  it("refuses a date BEYOND the horizon, before generating anything", async () => {
    const out = await loadPortalRebookSlotsAction({
      serviceId: SERVICE_ID,
      date: addDays(today(), 200),
    });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("outside_window");
    expect(rangeCalls, "no generation may happen for an out-of-window date").toHaveLength(0);
  });
  it("re-checks against the STUDIO-LOCAL date, exactly as public booking does", async () => {
    scenario.timezone = "America/Toronto";
    const utcDay = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const lateEvening = `${utcDay}T02:30:00.000Z`;
    scenario.generatedSlots = [
      { start: lateEvening, end: lateEvening, startLabel: "10:30 PM" },
    ];
    await bookAnotherAppointmentAction(form({ startsAt: lateEvening }));
    expect(slotCalls).toHaveLength(1);
    expect(slotCalls[0].dateStr).toBe(addDays(utcDay, -1));
    expect(slotCalls[0].dateStr, "the UTC date is the wrong day here").not.toBe(utcDay);
  });
  it("asks the generator for the SERVICE's duration, from the shared read", async () => {
    await bookAnotherAppointmentAction(form());
    expect(slotCalls[0].durationMinutes).toBe(45);
  });
});
describe("N0. a date/timezone formatting failure while the notification text is made", () => {
  it("the committed rebook survives and only the notification is lost", async () => {
    throwIn.add("format");
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(true);
    expect(rpcs.length).toBeGreaterThan(0);
    expect(notifications).toHaveLength(0);
  });
});
describe("N. a successful booking runs the normal booking side effects", () => {
  it("confirms to the client, notifies the practitioner, and revalidates", async () => {
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(true);
    expect(emails).toContainEqual({
      kind: "client_confirmation",
      to: "returning@example.test",
    });
    expect(emails).toContainEqual({
      kind: "practitioner_notification",
      to: "chloe@studio.test",
    });
    expect(notifications).toHaveLength(1);
    expect(out).toMatchObject({ ok: true, refreshPage: true });
    expect(revalidated).toEqual([]);
    expect(postResponse).toHaveLength(1);
    await postResponse[0]();
    expect(revalidated).toContain("/portal");
    expect(revalidated).toContain("/calendar");
    expect(revalidated).toContain("/calendar/upcoming");
  });
  it("runs the EXISTING booking SMS path, with the stored consent state", async () => {
    scenario.smsConsentAt = "2026-01-01T00:00:00.000Z";
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(true);
    expect(smsCalls).toHaveLength(1);
    expect(smsCalls[0]).toMatchObject({
      appointmentId: APPOINTMENT_ID,
      phone: "+15550100",
      consentAt: "2026-01-01T00:00:00.000Z",
      optedOutAt: null,
    });
  });
  it("passes an OPTED-OUT client through untouched — the sender owns the gate", async () => {
    scenario.smsOptedOutAt = "2026-02-01T00:00:00.000Z";
    await bookAnotherAppointmentAction(form());
    expect(smsCalls[0].optedOutAt).toBe("2026-02-01T00:00:00.000Z");
    const writes = reads.filter((r) => r.table === "clients");
    expect(writes.every((r) => r.filters.id === SESSION_CLIENT)).toBe(true);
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
  for (const effect of EFFECTS) {
    it(`survives a throw from ${effect}`, async () => {
      throwIn.add(effect);
      const out = await bookAnotherAppointmentAction(form());
      if (effect === "revalidate") await postResponse[0]();
      expect(out.ok, `${effect} must not turn a committed booking into a failure`).toBe(
        true,
      );
      if (!out.ok) throw new Error("unreachable");
      expect(out.appointmentId).toBe(APPOINTMENT_ID);
      expect(out.manageUrl).toContain("/manage/");
    });
  }
});
describe("the bounded next-available scan reaches the end of the horizon", () => {
  it("scans today THROUGH the last bookable day at the widest horizon", async () => {
    scenario.horizonMonths = 12;
    const today = todayInTz(scenario.timezone);
    const out = await loadPortalRebookNextAvailableAction({
      serviceId: SERVICE_ID,
      fromDate: today,
    });
    expect(out.ok).toBe(true);
    expect(scannedDates[0]).toBe(today);
    expect(scannedDates[scannedDates.length - 1]).toBe(addDays(today, 372));
    expect(scannedDates).toHaveLength(373);
  });
  it("clamps a past fromDate up to today rather than scanning backwards", async () => {
    const today = todayInTz(scenario.timezone);
    await loadPortalRebookNextAvailableAction({
      serviceId: SERVICE_ID,
      fromDate: addDays(today, -30),
    });
    expect(scannedDates[0]).toBe(today);
  });
});
describe("studio-managed appointments close portal booking", () => {
  it("refuses the booking before the command is reached", async () => {
    scenario.policyFlags = { studio_managed_appointments: true };
    const out = await bookAnotherAppointmentAction(form());
    expect(out).toMatchObject({ ok: false, code: "portal_disabled" });
    expect(commits()).toHaveLength(0);
  });
  it("refuses slot discovery for the same studio", async () => {
    scenario.policyFlags = { studio_managed_appointments: true };
    const out = await loadPortalRebookSlotsAction({ serviceId: SERVICE_ID, date: todayInTz(scenario.timezone) });
    expect(out).toMatchObject({ ok: false, code: "portal_disabled" });
    expect(rangeCalls).toHaveLength(0);
  });
});
describe("portal slots at a capacity studio come from eligible practitioners", () => {
  it("asks the shared loader for the Any available union where the hold confirms it", async () => {
    scenario.policyFlags = { practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true, booking_steps_v6_enabled: true };
    const out = await loadPortalRebookSlotsAction({ serviceId: SERVICE_ID, date: todayInTz(scenario.timezone) });
    expect(out.ok).toBe(true);
    expect(rangeCalls.at(-1)).toMatchObject({ capacity: true, anyAvailableServiceId: SERVICE_ID });
    await loadPortalRebookNextAvailableAction({ serviceId: SERVICE_ID, fromDate: todayInTz(scenario.timezone) });
    expect(rangeCalls.at(-1)).toMatchObject({ capacity: true, anyAvailableServiceId: SERVICE_ID });
  });
  it("keeps studio-wide slots while capacity booking is off, because the hold then validates studio-wide", async () => {
    scenario.policyFlags = { practitioner_capacity_enabled: true, booking_steps_v6_enabled: true };
    await loadPortalRebookSlotsAction({ serviceId: SERVICE_ID, date: todayInTz(scenario.timezone) });
    expect(rangeCalls.at(-1)?.anyAvailableServiceId).toBeNull();
  });
  it("keeps studio-wide slots for the legacy flow, whose confirmation rechecks studio-wide", async () => {
    scenario.policyFlags = { practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true };
    const out = await loadPortalRebookSlotsAction({ serviceId: SERVICE_ID, date: todayInTz(scenario.timezone) });
    expect(out.ok).toBe(true);
    expect(rangeCalls.at(-1)?.anyAvailableServiceId).toBeNull();
    await loadPortalRebookNextAvailableAction({ serviceId: SERVICE_ID, fromDate: todayInTz(scenario.timezone) });
    expect(rangeCalls.at(-1)?.anyAvailableServiceId).toBeNull();
  });
  it("keeps studio-wide hours when capacity is off", async () => {
    await loadPortalRebookSlotsAction({ serviceId: SERVICE_ID, date: todayInTz(scenario.timezone) });
    expect(rangeCalls.at(-1)?.capacity).toBe(false);
  });
});
describe("the public-readiness gate applies to every portal action", () => {
  it("refuses slot discovery when the studio has no open weekly day", async () => {
    scenario.openWeeklyDays = 0;
    const out = await loadPortalRebookSlotsAction({
      serviceId: SERVICE_ID,
      date: todayInTz(scenario.timezone),
    });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("studio_unavailable");
    expect(rangeCalls, "nothing may be generated for an unready studio").toHaveLength(0);
  });
  it("refuses next-available for the same studio", async () => {
    scenario.openWeeklyDays = 0;
    const out = await loadPortalRebookNextAvailableAction({
      serviceId: SERVICE_ID,
      fromDate: todayInTz(scenario.timezone),
    });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("studio_unavailable");
    expect(scannedDates).toHaveLength(0);
  });
  it("refuses the booking itself, before the command is reached", async () => {
    scenario.openWeeklyDays = 0;
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.code).toBe("studio_unavailable");
    expect(commits()).toHaveLength(0);
  });
  it("asks for the STRICTER studio-wide weekly form the command enforces", async () => {
    await bookAnotherAppointmentAction(form());
    const read = reads.find((r) => r.table === "studio_availability_default");
    expect(read?.filters).toMatchObject({
      studio_id: SESSION_STUDIO,
      practitioner_id: null,
      is_open: true,
    });
  });
});
describe("9844333201179 advisory read failures defer only to the locked command", () => {
  it.each(["blockouts", "reservations", "window", "day:42501"])("a classified %s read failure still permits the command to accept", async (stage) => {
    scenario.dayReadError = new Error(`availability_read_failed:${stage}`);
    const out = await bookAnotherAppointmentAction(form({ clientId: FORGED_CLIENT, studioId: OTHER_STUDIO }));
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
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.code).toBe(code);
    expect(commits()).toHaveLength(1);
    expect(emails).toHaveLength(0); expect(smsCalls).toHaveLength(0); expect(notifications).toHaveLength(0);
  });
  it.each(["23514", "42501"])("does not bypass locked command financial/permission error %s after an advisory read failure", async (code) => {
    scenario.dayReadError = new Error("availability_read_failed:window");
    scenario.commandError = { code };
    const out = await bookAnotherAppointmentAction(form());
    expect(out).toMatchObject({ ok: false, code: "unavailable", error: PORTAL_REBOOK_GENERIC_REFUSAL });
    expect(commits()).toHaveLength(1);
    expect(emails).toHaveLength(0); expect(smsCalls).toHaveLength(0);
  });
  it.each([new Error("unexpected programming failure"), "availability_read_failed:reservations"])("never treats unrelated/non-Error throws as advisory availability evidence", async (failure) => {
    scenario.dayReadError = failure;
    await expect(bookAnotherAppointmentAction(form())).rejects.toBe(failure);
    expect(commits()).toHaveLength(0); expect(emails).toHaveLength(0); expect(smsCalls).toHaveLength(0);
  });
  it("discovery read failures remain unavailable, never an empty/free offer or command attempt", async () => {
    scenario.dayReadError = new Error("availability_read_failed:blockouts");
    scenario.rangeReadFails = true;
    const date = addDays(todayInTz(scenario.timezone), 1);
    const day = await loadPortalRebookSlotsAction({ serviceId: SERVICE_ID, date });
    const next = await loadPortalRebookNextAvailableAction({ serviceId: SERVICE_ID, fromDate: date });
    expect(day).toMatchObject({ ok: false, code: "unavailable" });
    expect(next).toMatchObject({ ok: false, code: "unavailable" });
    expect("slots" in day).toBe(false); expect("date" in next).toBe(false);
    expect(slotCalls).toHaveLength(0); expect(commits()).toHaveLength(0);
  });
});
describe("HON-48 portal rebook: the client confirmation never names the practitioner by email", () => {
  it.each(LEAKY_CALL_SITE)("display name %s", async (_label, displayName) => {
    practitionerRow.display_name = displayName;
    practitionerRow.email = PRACTITIONER_EMAIL;
    const r = await bookAnotherAppointmentAction(form());
    expect(r.ok).toBe(true);
    expect(confirmationPayloads).toHaveLength(1);
    expect(confirmationPayloads[0].practitionerDisplayName).toBe(CLIENT_FALLBACK);
    expectNoPractitionerEmail(renderClientConfirmation(confirmationPayloads[0].practitionerDisplayName));
  });
});


describe("Portal V6 visit pricing", () => {
  beforeEach(() => {
    scenario.policyFlags = { booking_steps_v6_enabled: true };
  });

  const week = (serviceId = SERVICE_ID) =>
    loadPortalVisitWeekAction({ serviceId, weekStart: todayInTz(scenario.timezone) });
  const customPrice = (overrides = {}) => ({
    studio_id: SESSION_STUDIO,
    client_id: SESSION_CLIENT,
    service_name: " Follow-up TREATMENT ",
    effective_from: todayInTz(scenario.timezone),
    ...overrides,
  });

  it("returns only the selected bookable service price next to the amount due today", async () => {
    const result = await week();
    expect(result).toMatchObject({ ok: true, dueLine: "$125 before tax · $0 due today" });
    expect(JSON.stringify(result)).not.toMatch(/1234567|12345\.67/);
    expect(await week(OTHER_LOCAL_SERVICE)).toMatchObject({ ok: true, dueLine: "$12345.67 before tax · $0 due today" });
  });

  it.each([OTHER_STUDIO_SERVICE, INACTIVE_SERVICE])("refuses an unavailable service %s", async (serviceId) => {
    expect(await week(serviceId)).toMatchObject({ ok: false, code: "service_unavailable" });
  });

  it("keeps pricing behind the V6 booking flag and the portal session", async () => {
    scenario.policyFlags = {};
    expect(await week()).toMatchObject({ ok: false, code: "unavailable" });
    scenario.session = null;
    expect(await week()).toMatchObject({ ok: false, code: "session_expired" });
  });

  it("keeps first-visit pricing restricted to consultation services", async () => {
    scenario.firstVisit = true;
    expect(await week()).toMatchObject({ ok: false, code: "service_unavailable" });
    expect(await week(PAID_CONSULT_ID)).toMatchObject({ ok: true, dueLine: "$50 before tax · $0 due today" });
  });

  it("shows only the due-today amount for a currently active custom price", async () => {
    scenario.pricingRows = [customPrice()];
    expect(await week()).toMatchObject({ ok: true, dueLine: "$0 due today" });
  });

  it("retains the selected service price when price rules concern another service, studio, client or date", async () => {
    scenario.pricingRows = [
      customPrice({ service_name: "Unrelated treatment" }),
      customPrice({ studio_id: OTHER_STUDIO }),
      customPrice({ client_id: FORGED_CLIENT }),
      customPrice({ effective_from: addDays(todayInTz(scenario.timezone), 1) }),
    ];
    expect(await week()).toMatchObject({ ok: true, dueLine: "$125 before tax · $0 due today" });
  });

  it("keeps time selection available and suppresses the list price when custom pricing cannot be checked", async () => {
    scenario.pricingReadError = { code: "XX000" };
    expect(await week()).toMatchObject({ ok: true, dueLine: "$0 due today" });
  });
});
describe("HON-142: a studio that does not ask for the intake online", () => {
  it("issues no intake and sends no intake link in the confirmation", async () => {
    scenario.policyFlags = { booking_intake_policy: "not_requested" };
    const out = await bookAnotherAppointmentAction(form());
    expect(out.ok).toBe(true);
    expect(intakesIssued).toBe(0);
    expect(confirmationPayloads.map((p) => p.intakeUrl)).toEqual([null]);
  });
  it("control: after booking still issues the intake link", async () => {
    scenario.policyFlags = { booking_intake_policy: "after_booking" };
    await bookAnotherAppointmentAction(form());
    expect(intakesIssued).toBe(1);
    expect(confirmationPayloads.map((p) => p.intakeUrl)).toEqual(["https://studio.example.test/intake/abc"]);
  });
});

describe("HON-301: a second same-day appointment warns before booking", () => {
  const SAME_DAY_EARLIER = new Date(START.getTime() - 2 * 3_600_000).toISOString();
  const OTHER_DAY = new Date(START.getTime() + 26 * 3_600_000).toISOString();
  const existing = (id: string, startsAt: string, status = "confirmed") => ({ id, status, starts_at: startsAt, duration_minutes: 60 });
  const holdCommits = () => rpcs.filter((r) => r.fn === "confirm_public_booking_hold" || r.fn === "confirm_public_booking_hold_with_policy");

  it("portal booking: returns the warning with both times and durations and does not book", async () => {
    scenario.visits = [existing("e1111111-1111-4111-8111-111111111111", SAME_DAY_EARLIER)];
    const out = await bookAnotherAppointmentAction(form());
    expect(out).toMatchObject({ ok: false, code: "same_day" });
    if (out.ok || out.code !== "same_day") throw new Error("unreachable");
    expect(out.sameDay.proposed).toEqual({ startsAt: START_ISO, durationMinutes: 45 });
    expect(out.sameDay.existing).toEqual([{ startsAt: SAME_DAY_EARLIER, durationMinutes: 60 }]);
    expect(commits()).toHaveLength(0);
  });

  it("Keep both books with the acknowledgement the warning issued", async () => {
    scenario.visits = [existing("e1111111-1111-4111-8111-111111111111", SAME_DAY_EARLIER)];
    const warned = await bookAnotherAppointmentAction(form());
    if (warned.ok || warned.code !== "same_day") throw new Error("expected a warning");
    const out = await bookAnotherAppointmentAction(form({ same_day_ack: warned.sameDay.ack }));
    expect(out).toMatchObject({ ok: true, appointmentId: APPOINTMENT_ID });
    expect(commits()).toHaveLength(1);
  });

  it("a same-day appointment booked concurrently after Keep both warns again instead of booking", async () => {
    scenario.visits = [existing("e1111111-1111-4111-8111-111111111111", SAME_DAY_EARLIER)];
    const warned = await bookAnotherAppointmentAction(form());
    if (warned.ok || warned.code !== "same_day") throw new Error("expected a warning");
    scenario.visits.push(existing("e2222222-2222-4222-8222-222222222222", new Date(START.getTime() + 3_600_000).toISOString()));
    const out = await bookAnotherAppointmentAction(form({ same_day_ack: warned.sameDay.ack }));
    expect(out).toMatchObject({ ok: false, code: "same_day" });
    if (out.ok || out.code !== "same_day") throw new Error("unreachable");
    expect(out.sameDay.existing).toHaveLength(2);
    expect(commits()).toHaveLength(0);
  });

  it("cancelled appointments and other days never warn", async () => {
    scenario.visits = [existing("e1111111-1111-4111-8111-111111111111", SAME_DAY_EARLIER, "cancelled"), existing("e3333333-3333-4333-8333-333333333333", OTHER_DAY)];
    expect(await bookAnotherAppointmentAction(form())).toMatchObject({ ok: true });
  });

  it("held V6 booking: warns before confirming the hold, and Keep both confirms it", async () => {
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    scenario.visits = [existing("e1111111-1111-4111-8111-111111111111", SAME_DAY_EARLIER)];
    const warned = await bookAnotherAppointmentAction(form({ holdId: HOLD_ID }));
    if (warned.ok || warned.code !== "same_day") throw new Error("expected a warning");
    expect(holdCommits()).toHaveLength(0);
    expect(await bookAnotherAppointmentAction(form({ holdId: HOLD_ID, same_day_ack: warned.sameDay.ack }))).toMatchObject({ ok: true });
    expect(holdCommits()).toHaveLength(1);
  });

  it("the slot check still runs first: a taken slot is refused as before, without a warning", async () => {
    scenario.visits = [existing("e1111111-1111-4111-8111-111111111111", SAME_DAY_EARLIER)];
    scenario.slotOffered = false;
    expect(await bookAnotherAppointmentAction(form())).toMatchObject({ ok: false, code: "slot_taken" });
  });

  it("a first-visit booking capability gets no check at all: no read of appointments, no warning", async () => {
    scenario.session = null;
    scenario.firstVisit = true;
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    scenario.capability = { studioId: SESSION_STUDIO, clientId: SESSION_CLIENT, holdId: HOLD_ID };
    scenario.holdServiceId = FREE_CONSULT_ID;
    scenario.stepsComplete = true;
    scenario.visits = [existing("e1111111-1111-4111-8111-111111111111", SAME_DAY_EARLIER)];
    const out = await bookAnotherAppointmentAction(form({ holdId: HOLD_ID }));
    expect(out).toMatchObject({ ok: true, appointmentId: APPOINTMENT_ID });
    expect(reads.some((r) => r.table === "appointments" && r.filters["starts_at >="] !== undefined)).toBe(false);
  });

  it("reads only the signed-in client's appointments in the signed-in studio", async () => {
    scenario.visits = [existing("e1111111-1111-4111-8111-111111111111", SAME_DAY_EARLIER)];
    await bookAnotherAppointmentAction(form({ clientId: FORGED_CLIENT, studioId: OTHER_STUDIO }));
    const read = reads.find((r) => r.table === "appointments" && r.filters["starts_at >="] !== undefined);
    expect(read?.filters).toMatchObject({ studio_id: SESSION_STUDIO, client_id: SESSION_CLIENT, status: "confirmed" });
  });
});

describe("V6 verifyFirst: text consent ticked after email verification is recorded with its wording version", () => {
  const firstVisitHold = () => {
    scenario.session = null;
    scenario.firstVisit = true;
    scenario.policyFlags = { booking_steps_v6_enabled: true };
    scenario.capability = { studioId: SESSION_STUDIO, clientId: SESSION_CLIENT, holdId: HOLD_ID };
    scenario.holdServiceId = FREE_CONSULT_ID;
    scenario.stepsComplete = true;
    scenario.clientPhone = "+16045550199";
    smsConsentLedger.calls.length = 0;
  };

  it("the stamp and the consent ledger row both happen, the row naming the current wording version and the agreed number", async () => {
    firstVisitHold();
    const out = await bookAnotherAppointmentAction(form({
      holdId: HOLD_ID,
      sms_phone_fingerprint: "synthetic-sms-fingerprint",
      [APPOINTMENT_SMS_CONSENT_VERSION_FIELD]: smsConsentShown(appointmentSmsConsentText("Maple Studio")),
    }));
    expect(out).toMatchObject({ ok: true, appointmentId: APPOINTMENT_ID });
    expect(rpcs.filter((r) => r.fn === "confirm_public_booking_hold_with_policy").map((r) => r.args.p_first_visit_sms_phone)).toEqual(["+16045550199"]);
    for (const run of postResponse.splice(0)) await run();
    expect(smsConsentLedger.calls).toEqual([
      expect.objectContaining({
        studioId: SESSION_STUDIO,
        clientId: SESSION_CLIENT,
        agreedPhone: "+16045550199",
        purposes: SMS_CONSENT_PURPOSES,
        wordingVersion: APPOINTMENT_SMS_CONSENT_VERSION,
        source: "public_booking",
      }),
    ]);
  });

  it("a ticked box sent with another wording version stamps nothing and records nothing", async () => {
    firstVisitHold();
    await bookAnotherAppointmentAction(form({
      holdId: HOLD_ID,
      sms_phone_fingerprint: "synthetic-sms-fingerprint",
      [APPOINTMENT_SMS_CONSENT_VERSION_FIELD]: "appointment_sms_consent_v0",
    }));
    for (const run of postResponse.splice(0)) await run();
    expect(rpcs.filter((r) => r.fn === "confirm_public_booking_hold_with_policy").map((r) => r.args.p_first_visit_sms_phone ?? null)).toEqual([null]);
    expect(smsConsentLedger.calls).toEqual([]);
  });

  it("control: an unticked box stamps nothing and records nothing", async () => {
    firstVisitHold();
    await bookAnotherAppointmentAction(form({ holdId: HOLD_ID }));
    for (const run of postResponse.splice(0)) await run();
    expect(rpcs.filter((r) => r.fn === "confirm_public_booking_hold_with_policy").map((r) => r.args.p_first_visit_sms_phone ?? null)).toEqual([null]);
    expect(smsConsentLedger.calls).toEqual([]);
  });
});

describe("confirmation fallback mode keeps intake email metadata truthful (portal rebook)", () => {
  const FALLBACK = { send_confirmation_sms: true, confirmation_email_fallback: true };

  it("a confirmation that went by text does not mark the intake link emailed", async () => {
    scenario.policyFlags = FALLBACK;
    expect((await bookAnotherAppointmentAction(form())).ok).toBe(true);
    expect(confirmationPayloads).toHaveLength(0);
    expect(fallbackIntake.ensures).toEqual([expect.objectContaining({ emailed: false })]);
    expect(fallbackIntake.emailed).toEqual([]);
  });

  it("a confirmation that fell back to email marks the link emailed once the email went", async () => {
    scenario.policyFlags = FALLBACK;
    fallbackIntake.smsResult = { ok: false, skipped: true, reason: "client_no_consent" };
    expect((await bookAnotherAppointmentAction(form())).ok).toBe(true);
    expect(confirmationPayloads).toHaveLength(1);
    expect(fallbackIntake.ensures).toEqual([expect.objectContaining({ emailed: false })]);
    expect(fallbackIntake.emailed).toEqual(["intake-1"]);
  });

  it("control: outside fallback mode the link is issued as emailed, as today", async () => {
    await bookAnotherAppointmentAction(form());
    expect(fallbackIntake.ensures[0]?.emailed).not.toBe(false);
    expect(fallbackIntake.emailed).toEqual([]);
  });
});

describe("returning booking after card enrollment", () => {
  it.each([SERVICE_ID, FREE_CONSULT_ID])("requires a verified saved card even for a free service (%s)", async serviceId => {
    cardGate.mode = "test";
    cardGate.verify.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const request = () => bookAnotherAppointmentAction(form({ serviceId, studioId: OTHER_STUDIO, clientId: FORGED_CLIENT }));
    expect(await request()).toMatchObject({ ok: false, code: "steps_pending" });
    expect(rpcs).toHaveLength(0);
    expect(emails).toHaveLength(0);
    expect(notifications).toHaveLength(0);
    expect(smsCalls).toHaveLength(0);
    expect(await request()).toMatchObject({ ok: true });
    expect(cardGate.verify.mock.calls).toEqual(Array(2).fill([SESSION_STUDIO, SESSION_CLIENT, "test"]));
    expect(commits()).toHaveLength(1);
  });
});
