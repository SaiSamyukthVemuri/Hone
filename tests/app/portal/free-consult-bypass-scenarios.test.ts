import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEW_CLIENT_WAITLIST_SLUGS_ENV } from "@/lib/booking/new-client-waitlist";
import { verifyCancellationToken } from "@/lib/booking/tokens";

// ===========================================================================
// FREE-CONSULTATION BYPASS SCENARIOS — the whole story, through the real doors.
// ===========================================================================
//
// One studio, one in-memory database, and the REAL entry points a person can
// use to book: the public /book action (`publicBookAppointmentAction`, with its
// admission gate, its invitation route and its SEC-004 identity gate) and the
// client portal (`bookAnotherAppointmentAction` plus the shared service loader
// `getPortalBookableServices`). The admission authority is the REAL
// `getNewClientAdmissionMode`, reading the stored mode and set_at off the fake
// studios row, so "closed and not on the env list" is the actual resolution,
// not a stub.
//
// What is replaced: the database (an in-memory fake whose booking commands
// create rows, link an invitation and convert an entry the way 0204/0195 do),
// the invitation token check and consume (by a fake that honours issue,
// scope, recipient and single use), and the network edges (email, SMS,
// analytics, intake, rate limits).
//
// The CANCELLATION in scenario 2 is a state change on the fake (the appointment
// becomes cancelled, the entry stays converted, nothing joins a waitlist),
// which is exactly what the public-token cancel does to these rows; the cancel
// action itself is pinned by tests/app/cancel/free-consult-waitlist-only.test.ts.
// The portal reads the client's history only to decide whether the client is
// ESTABLISHED (section E); a cancelled visit never counts, so the cancellation
// cannot change the answers below — which is the point of the scenario.
//
// All data is synthetic.

const STUDIO_ID = "11111111-1111-4111-8111-111111111111";
const SLUG = "scenario-studio";
const FREE_CONSULT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAID_CONSULT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TREATMENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PRACTITIONER_ID = "88888888-8888-4888-8888-888888888888";
const INVITEE_EMAIL = "invitee@example.test";
const REGULAR_EMAIL = "regular@example.test";
const REGULAR_CLIENT = "44444444-4444-4444-8444-444444444444";
const START = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
START.setUTCHours(15, 0, 0, 0);
const START_ISO = START.toISOString();
const STAMPED = "2026-01-01T00:00:00Z";

type Row = Record<string, unknown>;

// --- the in-memory database ------------------------------------------------

const db = {
  studios: [] as Row[],
  services: [] as Row[],
  clients: [] as Row[],
  appointments: [] as Row[],
  entries: [] as Row[],
  invitations: [] as Row[],
  invitationBookings: [] as Row[],
  sessions: [] as Row[],
  sessionBlocks: [] as Row[],
  electrolysisEntries: [] as Row[],
  laserEntries: [] as Row[],
  importedTreatments: [] as Row[],
};
const writes: Array<{ table: string; op: string }> = [];
const rpcs: Array<{ fn: string; args: Row }> = [];
let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

const BOOKING_COMMANDS = new Set([
  "create_public_appointment",
  "create_public_appointment_for_new_client",
  "create_waitlist_public_appointment",
  "redeem_and_book_waitlist_invitation",
]);
const bookingCommands = () => rpcs.filter((r) => BOOKING_COMMANDS.has(r.fn));

function tableRows(table: string): Row[] {
  switch (table) {
    case "studios":
      return db.studios;
    case "services":
      return db.services;
    case "clients":
      return db.clients;
    case "appointments":
      return db.appointments;
    case "sessions":
      return db.sessions;
    case "session_blocks":
      return db.sessionBlocks;
    case "electrolysis_entries":
      return db.electrolysisEntries;
    case "laser_entries":
      return db.laserEntries;
    case "imported_treatment_memories":
      return db.importedTreatments;
    case "studio_availability_default":
      return [1, 2, 3, 4, 5, 6, 0].map((d) => ({
        studio_id: STUDIO_ID,
        practitioner_id: null,
        day_of_week: d,
        is_open: true,
        open_time: "09:00",
        close_time: "17:00",
      }));
    case "practitioners":
      return [{ id: PRACTITIONER_ID, studio_id: STUDIO_ID, display_name: "Synthetic Practitioner", email: "owner@example.test", role: "owner", active: true }];
    default:
      return [];
  }
}

function makeChain(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let columns = "";
  const chain: Row = {};
  const self = () => chain as never;
  // ORDER and RANGE are honoured, so a paginated read sees exactly the pages
  // the real query would return (the eligibility read pages through sessions).
  const sorts: Array<{ col: string; ascending: boolean }> = [];
  let window: [number, number] | null = null;
  const matches = () => {
    const rows = tableRows(table).filter((r) => filters.every((f) => f(r)));
    const cmp = (a: unknown, b: unknown) => (a === b ? 0 : a == null ? 1 : b == null ? -1 : String(a) < String(b) ? -1 : 1);
    rows.sort((a, b) => {
      for (const { col, ascending } of sorts) {
        const c = cmp(a[col], b[col]);
        if (c !== 0) return ascending ? c : -c;
      }
      return 0;
    });
    return window ? rows.slice(window[0], window[1] + 1) : rows;
  };
  const failAdmission = () =>
    table === "studios" && scenario.admissionReadFails && columns.includes("new_client_admission_mode");
  const failHistory = () => scenario.failTables.has(table);
  Object.assign(chain, {
    select: (c?: string) => {
      columns = c ?? "";
      return chain;
    },
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return chain;
    },
    is: (col: string, val: unknown) => {
      filters.push((r) => (val === null ? r[col] == null : r[col] === val));
      return chain;
    },
    // Filters the history read relies on are HONOURED, so a row the real
    // query would exclude is genuinely absent here.
    in: (col: string, vals: unknown[]) => {
      filters.push((r) => vals.includes(r[col]));
      return chain;
    },
    lt: (col: string, val: string) => {
      filters.push((r) => typeof r[col] === "string" && (r[col] as string) < val);
      return chain;
    },
    neq: (col: string, val: unknown) => {
      filters.push((r) => r[col] !== val);
      return chain;
    },
    order: (col: string, o?: { ascending?: boolean }) => {
      sorts.push({ col, ascending: o?.ascending ?? true });
      return chain;
    },
    range: (from: number, to: number) => {
      window = [from, to];
      return chain;
    },
    gt: (col: string, val: string) => {
      filters.push((r) => typeof r[col] === "string" && (r[col] as string) > val);
      return chain;
    },
    limit: (n: number) => {
      window = [0, n - 1];
      return chain;
    },
    not: self, gte: self, lte: self, or: self, returns: self,
    insert: () => {
      writes.push({ table, op: "insert" });
      return chain;
    },
    update: () => {
      writes.push({ table, op: "update" });
      return chain;
    },
    upsert: () => {
      writes.push({ table, op: "upsert" });
      return chain;
    },
    delete: () => {
      writes.push({ table, op: "delete" });
      return chain;
    },
    maybeSingle: async () => {
      if (failHistory()) return { data: null, error: { code: "57014" } };
      if (table === "studios" && scenario.studioReadFails) return { data: null, error: { code: "57014" } };
      if (failAdmission()) return { data: null, error: { code: "57014" } };
      return { data: matches()[0] ?? null, error: null };
    },
    single: async () => ({ data: matches()[0] ?? null, error: null }),
    then: (resolve: (v: unknown) => unknown) => {
      if (failHistory()) return Promise.resolve({ data: null, error: { code: "57014" } }).then(resolve);
      const data = matches();
      return Promise.resolve({ data, error: null, count: data.length }).then(resolve);
    },
  });
  return chain;
}

function createdRow(appointmentId: string, clientId: string, result = "created") {
  return [
    {
      result,
      client_id: clientId,
      appointment_id: appointmentId,
      starts_at: START_ISO,
      ends_at: new Date(START.getTime() + 45 * 60_000).toISOString(),
      duration_minutes: 45,
      practitioner_id: PRACTITIONER_ID,
      created_at: new Date().toISOString(),
    },
  ];
}

function book(clientId: string, serviceId: string, source: string) {
  const id = uuid();
  db.appointments.push({ id, studio_id: STUDIO_ID, client_id: clientId, service_id: serviceId, status: "confirmed", starts_at: START_ISO, source });
  return id;
}

function convertEntry(entryId: string, clientId: string, appointmentId: string) {
  const entry = db.entries.find((e) => e.id === entryId);
  if (!entry) throw new Error("fake: unknown entry");
  entry.status = "converted";
  entry.converted_client_id = clientId;
  const inv = db.invitations.find((i) => i.entry_id === entryId && i.redeemed_at != null && !db.invitationBookings.some((b) => b.invitation_id === i.id));
  if (inv) db.invitationBookings.push({ invitation_id: inv.id, appointment_id: appointmentId });
}

const admin = {
  from: (table: string) => makeChain(table),
  rpc: async (fn: string, args: Row = {}) => {
    rpcs.push({ fn, args });
    if (fn === "waitlist_closed_invited_booking_enabled") return { data: true, error: null };
    if (fn === "create_public_appointment") {
      const appointmentId = book(args.p_client_id as string, args.p_service_id as string, "public_booking");
      return { data: createdRow(appointmentId, args.p_client_id as string), error: null };
    }
    if (fn === "create_public_appointment_for_new_client" || fn === "create_waitlist_public_appointment") {
      const email = String(args.p_client_email ?? "").toLowerCase();
      let clientId = (args.p_client_id as string | null) ?? null;
      if (!clientId) {
        const existing = db.clients.find((c) => c.normalized_email === email && c.archived_at == null);
        if (existing) clientId = existing.id as string;
        else {
          clientId = uuid();
          db.clients.push({ id: clientId, studio_id: STUDIO_ID, name: args.p_client_name, email, normalized_email: email, phone: args.p_client_phone, archived_at: null, sms_consent_at: null, sms_opted_out_at: null });
        }
      }
      const appointmentId = book(clientId, args.p_service_id as string, "public_booking");
      // 0195: with an entry id the booking and the conversion commit together and
      // answer `created_and_converted`.
      if (args.p_entry_id) {
        convertEntry(args.p_entry_id as string, clientId, appointmentId);
        return { data: createdRow(appointmentId, clientId, "created_and_converted"), error: null };
      }
      return { data: createdRow(appointmentId, clientId), error: null };
    }
    return { data: null, error: null };
  },
};

// --- scenario state ---------------------------------------------------------

const scenario = {
  session: null as null | { id: string; studioId: string; clientId: string; expiresAt: string },
  studioReadFails: false,
  admissionReadFails: false,
  /** Tables whose reads fail (the eligibility history reads). */
  failTables: new Set<string>(),
};

function seedStudio(mode: "open" | "waitlist" | "closed") {
  db.studios.length = 0;
  db.studios.push({
    id: STUDIO_ID,
    slug: SLUG,
    name: "Scenario Studio",
    owner_email: "owner@example.test",
    timezone: "UTC",
    default_appointment_duration_minutes: 45,
    buffer_minutes: 0,
    public_booking_horizon_months: 6,
    send_confirmation_emails: false,
    show_treatment_time_to_clients: false,
    notify_practitioner_on_new_booking: false,
    new_client_admission_mode: mode,
    new_client_admission_mode_set_at: STAMPED,
  });
}

function issueInvitation(email: string) {
  const entryId = uuid();
  const invitationId = uuid();
  const token = `token-${invitationId}`;
  db.entries.push({ id: entryId, studio_id: STUDIO_ID, email_normalized: email, status: "invited", converted_client_id: null });
  db.invitations.push({ id: invitationId, entry_id: entryId, token, email, scope_service_id: FREE_CONSULT, redeemed_at: null });
  return { entryId, invitationId, token };
}

// --- module edges ----------------------------------------------------------

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/booking/waitlist-invitation", async (orig) => {
  const actual = await orig<typeof import("@/lib/booking/waitlist-invitation")>();
  return {
    ...actual,
    // Honours issue, recipient, scope and single use, which is what the real
    // token check proves against its own tables.
    authorizeInvitationForBooking: vi.fn(async (input: { rawToken: string; requestedServiceId: string; submittedEmail: string }) => {
      const inv = db.invitations.find((i) => i.token === input.rawToken);
      if (!inv || inv.redeemed_at != null) return { kind: "refused", reason: "invalid" } as never;
      if (inv.email !== input.submittedEmail.toLowerCase()) return { kind: "refused", reason: "recipient" } as never;
      if (inv.scope_service_id !== input.requestedServiceId) return { kind: "scope_refused", reason: "service" } as never;
      return { kind: "authorized", rawToken: input.rawToken, invitation: { invitationId: inv.id, entryId: inv.entry_id } } as never;
    }),
    consumeInvitationForBooking: vi.fn(async (input: { rawToken: string }) => {
      const inv = db.invitations.find((i) => i.token === input.rawToken && i.redeemed_at == null);
      if (!inv) return { kind: "refused" } as never;
      inv.redeemed_at = new Date().toISOString();
      return { kind: "redeemed", studioId: STUDIO_ID, entryId: inv.entry_id } as never;
    }),
  };
});
vi.mock("@/lib/portal/session", () => ({
  getCurrentPortalSession: async () => scenario.session,
  requirePortalSessionForAction: async (expired: string) =>
    scenario.session
      ? { ok: true as const, session: scenario.session }
      : { ok: false as const, code: "session_expired" as const, error: expired },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicBooking: async () => ({ allowed: true }),
  limitPublicSlots: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://studio.example.test" }));
vi.mock("@/lib/booking/readiness", async (orig) => {
  const actual = await orig<typeof import("@/lib/booking/readiness")>();
  return { ...actual, isPubliclyBookable: () => true };
});
vi.mock("@/lib/booking/slots", async (orig) => {
  const actual = await orig<typeof import("@/lib/booking/slots")>();
  return {
    ...actual,
    getAvailableSlots: async () => [
      { start: START_ISO, end: new Date(START.getTime() + 45 * 60_000).toISOString(), startLabel: "3:00 PM" },
    ],
  };
});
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
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotification: () => {} }));

const { publicBookAppointmentAction } = await import("@/app/book/[slug]/actions");
const { bookAnotherAppointmentAction } = await import("@/app/portal/rebook-actions");
const { getPortalBookableServices, getPortalUpcomingAppointments } = await import("@/lib/portal/queries");

// --- the doors --------------------------------------------------------------

function bookForm(over: Record<string, string>): FormData {
  const fd = new FormData();
  fd.set("slug", SLUG);
  fd.set("service_id", FREE_CONSULT);
  fd.set("starts_at", START_ISO);
  fd.set("name", "Synthetic Person");
  fd.set("phone", "+15550100");
  fd.set("client_type", "new");
  for (const [k, v] of Object.entries(over)) fd.set(k, v);
  return fd;
}

function viaPublicBook(over: Record<string, string>) {
  return publicBookAppointmentAction(bookForm(over));
}

function viaPortal(clientId: string, serviceId: string) {
  scenario.session = { id: "portal-session", studioId: STUDIO_ID, clientId, expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
  const fd = new FormData();
  fd.set("serviceId", serviceId);
  fd.set("startsAt", START_ISO);
  return bookAnotherAppointmentAction(fd);
}

async function portalMenu(clientId: string) {
  scenario.session = { id: "portal-session", studioId: STUDIO_ID, clientId, expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
  return ((await getPortalBookableServices(STUDIO_ID, clientId)) ?? []).map((s) => s.id);
}

/** A client of this studio with exactly the history given. */
function seedClient(history: Array<{ status: string; past: boolean; service?: string }> = []) {
  const id = uuid();
  const email = `client-${id.slice(-4)}@example.test`;
  db.clients.push({ id, studio_id: STUDIO_ID, name: "Synthetic Client", email, normalized_email: email, phone: "+15550122", archived_at: null, sms_consent_at: null, sms_opted_out_at: null });
  for (const h of history) {
    db.appointments.push({
      id: uuid(), studio_id: STUDIO_ID, client_id: id, service_id: h.service ?? FREE_CONSULT, status: h.status,
      starts_at: h.past ? "2026-06-01T15:00:00Z" : START_ISO, source: "public_booking",
    });
  }
  return id;
}

/** A refusal that wrote nothing and issued no booking command. */
async function expectRefusedWithNothingWritten(attempt: () => Promise<{ ok: boolean }>) {
  const appointmentsBefore = db.appointments.length;
  const clientsBefore = db.clients.length;
  writes.length = 0;
  rpcs.length = 0;
  const out = await attempt();
  expect(out.ok, "refused").toBe(false);
  expect(bookingCommands(), "no appointment command").toEqual([]);
  expect(writes, "nothing written").toEqual([]);
  expect(db.appointments).toHaveLength(appointmentsBefore);
  expect(db.clients).toHaveLength(clientsBefore);
  return out;
}

/** The invitee, booked through a valid invitation (scenario 1). */
async function inviteAndBook(): Promise<{ clientId: string; appointmentId: string }> {
  const inv = issueInvitation(INVITEE_EMAIL);
  const out = await viaPublicBook({ email: INVITEE_EMAIL, invitation_token: inv.token, invitation_capability: "cap" });
  expect(out.ok, JSON.stringify(out)).toBe(true);
  const entry = db.entries.find((e) => e.id === inv.entryId)!;
  const appointment = db.appointments.at(-1)!;
  expect(entry.status).toBe("converted");
  expect(db.invitations.find((i) => i.id === inv.invitationId)!.redeemed_at).not.toBeNull();
  expect(db.invitationBookings).toContainEqual({ invitation_id: inv.invitationId, appointment_id: appointment.id });
  expect(appointment.service_id).toBe(FREE_CONSULT);
  return { clientId: entry.converted_client_id as string, appointmentId: appointment.id as string };
}

/** What the public-token cancel does to these rows: nothing else moves. */
function cancelThroughPublicToken(appointmentId: string) {
  const a = db.appointments.find((x) => x.id === appointmentId)!;
  a.status = "cancelled";
}

const SEC_004_COPY = "We couldn't complete this booking with those details. Please contact Scenario Studio or use a different email.";

beforeEach(() => {
  for (const t of Object.values(db)) t.length = 0;
  writes.length = 0;
  rpcs.length = 0;
  scenario.session = null;
  scenario.studioReadFails = false;
  scenario.admissionReadFails = false;
  scenario.failTables = new Set();
  delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
  delete process.env.WAITLIST_BOOKING_COMMAND;
  db.services.push(
    { id: FREE_CONSULT, studio_id: STUDIO_ID, name: "NEW CLIENT Consultation", modality: null, price_cents: 0, default_duration_minutes: 45, active: true, sort_order: 1 },
    { id: PAID_CONSULT, studio_id: STUDIO_ID, name: "Consultation", modality: "consultation", price_cents: 5_000, default_duration_minutes: 45, active: true, sort_order: 2 },
    { id: TREATMENT, studio_id: STUDIO_ID, name: "Treatment", modality: "electrolysis", price_cents: 9_000, default_duration_minutes: 45, active: true, sort_order: 3 },
  );
  // A long-standing client who never came through the waitlist, with a past treatment.
  db.clients.push({ id: REGULAR_CLIENT, studio_id: STUDIO_ID, name: "Regular Client", email: REGULAR_EMAIL, normalized_email: REGULAR_EMAIL, phone: "+15550111", archived_at: null, sms_consent_at: null, sms_opted_out_at: null });
  db.appointments.push({ id: uuid(), studio_id: STUDIO_ID, client_id: REGULAR_CLIENT, service_id: TREATMENT, status: "completed", starts_at: "2026-06-01T15:00:00Z", source: "staff" });
});
afterEach(() => {
  delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
});

// The studio shapes: stored CLOSED with the slug NOT on the env list (the
// configuration that motivated this), and a stored WAITLIST variant.
for (const mode of ["closed", "waitlist"] as const) {
  describe(`stored ${mode.toUpperCase()}, slug not on the env list`, () => {
    beforeEach(() => seedStudio(mode));

    it("1. invited new client: a valid invitation books the free consultation through /book -> ALLOWED (invitation linked, entry converted, no portal involved)", async () => {
      await inviteAndBook();
      expect(rpcs.map((r) => r.fn)).toContain("create_public_appointment_for_new_client");
      expect(scenario.session, "the portal plays no part").toBeNull();
    });

    describe("2. that client cancels the free consultation through the public token, then tries again", () => {
      let clientId = "";
      beforeEach(async () => {
        const booked = await inviteAndBook();
        clientId = booked.clientId;
        cancelThroughPublicToken(booked.appointmentId);
        expect(db.entries.every((e) => e.status === "converted"), "cancel leaves the entry converted; nothing rejoins").toBe(true);
      });

      it("2a. the portal free consultation -> REFUSED, before any appointment command, nothing written, and absent from the menu", async () => {
        const out = await expectRefusedWithNothingWritten(() => viaPortal(clientId, FREE_CONSULT));
        expect((out as { code?: string }).code).toBe("service_unavailable");
        expect(await portalMenu(clientId)).not.toContain(FREE_CONSULT);
      });

      it("2b. /book with the same email and no invitation -> REFUSED (SEC-004 as a returning client; the admission gate as a 'new' one)", async () => {
        const asExisting = await expectRefusedWithNothingWritten(() => viaPublicBook({ email: INVITEE_EMAIL, client_type: "existing" }));
        expect(asExisting).toEqual({ ok: false, error: SEC_004_COPY });
        await expectRefusedWithNothingWritten(() => viaPublicBook({ email: INVITEE_EMAIL }));
      });

      it("2b'. the SPENT invitation cannot be replayed -> REFUSED", async () => {
        const spent = db.invitations[0].token as string;
        await expectRefusedWithNothingWritten(() => viaPublicBook({ email: INVITEE_EMAIL, invitation_token: spent, invitation_capability: "cap" }));
      });

      it("2c. a NEW invitation -> ALLOWED, on the same client record", async () => {
        const inv = issueInvitation(INVITEE_EMAIL);
        const out = await viaPublicBook({ email: INVITEE_EMAIL, invitation_token: inv.token, invitation_capability: "cap" });
        expect(out.ok, JSON.stringify(out)).toBe(true);
        const appointment = db.appointments.at(-1)!;
        expect(appointment.client_id).toBe(clientId);
        expect(appointment.service_id).toBe(FREE_CONSULT);
        expect(db.invitationBookings).toContainEqual({ invitation_id: inv.invitationId, appointment_id: appointment.id });
      });
    });

    it("3. returning treatment client: the portal books an ordinary treatment and a paid consultation -> ALLOWED", async () => {
      expect((await viaPortal(REGULAR_CLIENT, TREATMENT)).ok).toBe(true);
      expect((await viaPortal(REGULAR_CLIENT, PAID_CONSULT)).ok).toBe(true);
      expect(bookingCommands().map((r) => r.fn)).toEqual(["create_public_appointment", "create_public_appointment"]);
      expect(await portalMenu(REGULAR_CLIENT)).toEqual(expect.arrayContaining([TREATMENT, PAID_CONSULT]));
    });

    it("4. ESTABLISHED client (never waitlisted, a completed treatment) asking for a free consultation: portal -> ALLOWED; /book without an invitation -> REFUSED (SEC-004, unchanged)", async () => {
      expect(await portalMenu(REGULAR_CLIENT)).toContain(FREE_CONSULT);
      const out = await viaPortal(REGULAR_CLIENT, FREE_CONSULT);
      expect(out.ok, JSON.stringify(out)).toBe(true);
      expect(bookingCommands().map((r) => r.fn)).toEqual(["create_public_appointment"]);
      const viaBook = await expectRefusedWithNothingWritten(() => viaPublicBook({ email: REGULAR_EMAIL, client_type: "existing" }));
      expect(viaBook).toEqual({ ok: false, error: SEC_004_COPY });
    });

    // ------------------------------------------------------------------------
    // E. WHO COUNTS AS ESTABLISHED: the edge-case table (Sam, 7 Dec). One test
    // per row. ELIGIBLE = the free consultation is on the portal menu AND the
    // portal books it. NOT ELIGIBLE = absent from the menu AND refused before
    // any booking command, nothing written. UNAVAILABLE = the loader returns
    // null (no menu at all) AND the booking is refused.
    //
    // Rule: at THIS studio, the session's client has a `completed` appointment,
    // OR a charted (live block / electrolysis entry / laser entry) session that
    // is not soft-deleted and not record_status 'void'. Nothing else counts.
    // ------------------------------------------------------------------------
    describe("E. who counts as ESTABLISHED (the edge-case table)", () => {
      type Outcome = "ELIGIBLE" | "NOT ELIGIBLE" | "UNAVAILABLE";
      const PAST = "2026-06-01T15:00:00Z";
      const appt = (clientId: string, status: string, over: Row = {}) => {
        const id = uuid();
        db.appointments.push({ id, studio_id: STUDIO_ID, client_id: clientId, service_id: TREATMENT, status, starts_at: PAST, source: "staff", ...over });
        return id;
      };
      /** A sessions row plus the charting it holds. Defaults: live, draft, one live block. */
      const session = (
        clientId: string,
        over: { studio?: string; deleted_at?: string | null; record_status?: string; blocks?: Array<string | null>; electrolysis?: number; laser?: number; appointment_id?: string; started_at?: string } = {},
      ) => {
        const id = uuid();
        const studio = over.studio ?? STUDIO_ID;
        db.sessions.push({ id, studio_id: studio, client_id: clientId, started_at: over.started_at ?? PAST, deleted_at: over.deleted_at ?? null, record_status: over.record_status ?? "draft", appointment_id: over.appointment_id ?? null });
        for (const deleted of over.blocks ?? [null]) db.sessionBlocks.push({ id: uuid(), studio_id: studio, session_id: id, deleted_at: deleted });
        for (let i = 0; i < (over.electrolysis ?? 0); i++) db.electrolysisEntries.push({ id: uuid(), session_id: id, deleted_at: null });
        for (let i = 0; i < (over.laser ?? 0); i++) db.laserEntries.push({ id: uuid(), session_id: id, deleted_at: null });
        return id;
      };
      const OTHER_STUDIO = "22222222-2222-4222-8222-222222222222";

      const ROWS: Array<{ row: string; expected: Outcome; seed: () => Promise<string> | string }> = [
        { row: "completed visit only", expected: "ELIGIBLE", seed: () => { const c = seedClient(); appt(c, "completed"); return c; } },
        { row: "past confirmed only (never marked complete)", expected: "NOT ELIGIBLE", seed: () => seedClient([{ status: "confirmed", past: true, service: TREATMENT }]) },
        { row: "no_show only", expected: "NOT ELIGIBLE", seed: () => seedClient([{ status: "no_show", past: true }]) },
        { row: "cancelled only", expected: "NOT ELIGIBLE", seed: () => seedClient([{ status: "cancelled", past: true }]) },
        { row: "future booking only", expected: "NOT ELIGIBLE", seed: () => seedClient([{ status: "confirmed", past: false }]) },
        { row: "non-voided charted treatment (draft session, live block), no completed appointment", expected: "ELIGIBLE", seed: () => { const c = seedClient(); session(c); return c; } },
        { row: "voided treatment only (record_status void, live block)", expected: "NOT ELIGIBLE", seed: () => { const c = seedClient(); session(c, { record_status: "void" }); return c; } },
        { row: "treatment at ANOTHER studio only", expected: "NOT ELIGIBLE", seed: () => { const c = seedClient(); session(c, { studio: OTHER_STUDIO }); return c; } },
        { row: "completed visit at ANOTHER studio only", expected: "NOT ELIGIBLE", seed: () => { const c = seedClient(); appt(c, "completed", { studio_id: OTHER_STUDIO }); return c; } },
        { row: "imported client with no appointments and no treatments", expected: "NOT ELIGIBLE", seed: () => seedClient() },
        { row: "imported treatment record (imported_treatment_memories, not voided), nothing else", expected: "NOT ELIGIBLE", seed: () => { const c = seedClient(); db.importedTreatments.push({ id: uuid(), studio_id: STUDIO_ID, client_id: c, voided_at: null }); return c; } },
        {
          row: "waitlist consultation that was completed (real invitation flow)",
          expected: "ELIGIBLE",
          seed: async () => {
            const booked = await inviteAndBook();
            const a = db.appointments.find((x) => x.id === booked.appointmentId)!;
            a.status = "completed";
            a.starts_at = PAST;
            return booked.clientId;
          },
        },
        { row: "completed visit plus a later no_show", expected: "ELIGIBLE", seed: () => { const c = seedClient(); appt(c, "completed"); appt(c, "no_show", { starts_at: "2026-07-01T15:00:00Z" }); return c; } },
        { row: "read failure: appointments", expected: "UNAVAILABLE", seed: () => { scenario.failTables.add("appointments"); return seedClient(); } },
        // --- edges the schema reveals ---
        { row: "read failure: sessions (no completed appointment)", expected: "UNAVAILABLE", seed: () => { scenario.failTables.add("sessions"); return seedClient(); } },
        { row: "read failure: session blocks (a live session exists)", expected: "UNAVAILABLE", seed: () => { scenario.failTables.add("session_blocks"); const c = seedClient(); session(c); return c; } },
        { row: "soft-deleted session (deleted_at set) with a live block", expected: "NOT ELIGIBLE", seed: () => { const c = seedClient(); session(c, { deleted_at: PAST }); return c; } },
        { row: "empty session (start_session row, nothing charted)", expected: "NOT ELIGIBLE", seed: () => { const c = seedClient(); session(c, { blocks: [] }); return c; } },
        { row: "session whose only block is soft-deleted", expected: "NOT ELIGIBLE", seed: () => { const c = seedClient(); session(c, { blocks: [PAST] }); return c; } },
        { row: "legacy finalized session with a live block", expected: "ELIGIBLE", seed: () => { const c = seedClient(); session(c, { record_status: "finalized" }); return c; } },
        { row: "legacy session charted only as an electrolysis entry (no blocks)", expected: "ELIGIBLE", seed: () => { const c = seedClient(); session(c, { blocks: [], electrolysis: 1 }); return c; } },
        { row: "session charted only as a laser entry (no blocks)", expected: "ELIGIBLE", seed: () => { const c = seedClient(); session(c, { blocks: [], laser: 1 }); return c; } },
        { row: "voided imported treatment record only", expected: "NOT ELIGIBLE", seed: () => { const c = seedClient(); db.importedTreatments.push({ id: uuid(), studio_id: STUDIO_ID, client_id: c, voided_at: PAST }); return c; } },
        { row: "past confirmed visit plus a charted session (the chart is the proof)", expected: "ELIGIBLE", seed: () => { const c = seedClient(); const a = appt(c, "confirmed"); session(c, { appointment_id: a }); return c; } },
        // NO-SHOW CONFLICT (Sam, 7 Dec): a chart on a visit marked no_show does not
        // establish attendance until the conflicting record is corrected.
        { row: "chart on a no-show visit only (conflicting record)", expected: "NOT ELIGIBLE", seed: () => { const c = seedClient(); const a = appt(c, "no_show"); session(c, { appointment_id: a }); return c; } },
        { row: "chart on a no-show visit plus a separate completed visit", expected: "ELIGIBLE", seed: () => { const c = seedClient(); const a = appt(c, "no_show"); session(c, { appointment_id: a }); appt(c, "completed", { starts_at: "2026-05-01T15:00:00Z" }); return c; } },
        { row: "chart on a no-show visit plus a separate valid charted session", expected: "ELIGIBLE", seed: () => { const c = seedClient(); const a = appt(c, "no_show"); session(c, { appointment_id: a }); session(c, { started_at: "2026-05-01T15:00:00Z" }); return c; } },
        { row: "chart on a no-show visit plus a charted session linked to a COMPLETED visit", expected: "ELIGIBLE", seed: () => { const c = seedClient(); const a = appt(c, "no_show"); session(c, { appointment_id: a }); const ok = appt(c, "confirmed"); session(c, { appointment_id: ok, started_at: "2026-05-01T15:00:00Z" }); return c; } },
        { row: "ANOTHER client's completed visit and charted session at this studio", expected: "NOT ELIGIBLE", seed: () => { const other = seedClient(); appt(other, "completed"); session(other); return seedClient(); } },
        // NO LOOKUP CAP (Sam, 7 Dec): the answer is exact whatever the history size.
        {
          row: "valid charted session OLDER than 150 newer empty sessions",
          expected: "ELIGIBLE",
          seed: () => {
            const c = seedClient();
            session(c, { started_at: "2025-01-01T15:00:00Z" });
            for (let i = 0; i < 150; i++) session(c, { blocks: [], started_at: `2026-0${1 + (i % 6)}-${String(1 + (i % 28)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00Z` });
            return c;
          },
        },
        {
          row: "only empty sessions, more than 100 of them (150)",
          expected: "NOT ELIGIBLE",
          seed: () => { const c = seedClient(); for (let i = 0; i < 150; i++) session(c, { blocks: [] }); return c; },
        },
        {
          row: "chart on a no-show visit OLDER than 150 newer empty sessions",
          expected: "NOT ELIGIBLE",
          seed: () => {
            const c = seedClient();
            const a = appt(c, "no_show");
            session(c, { appointment_id: a, started_at: "2025-01-01T15:00:00Z" });
            for (let i = 0; i < 150; i++) session(c, { blocks: [] });
            return c;
          },
        },
      ];

      for (const { row, expected, seed } of ROWS) {
        it(`${row} -> ${expected}`, async () => {
          const clientId = await seed();
          const menu = await (async () => {
            scenario.session = { id: "portal-session", studioId: STUDIO_ID, clientId, expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
            return getPortalBookableServices(STUDIO_ID, clientId);
          })();
          if (expected === "UNAVAILABLE") {
            expect(menu, "no menu at all").toBeNull();
            await expectRefusedWithNothingWritten(() => viaPortal(clientId, FREE_CONSULT));
            return;
          }
          expect(menu, "a menu").not.toBeNull();
          const ids = menu!.map((s) => s.id);
          // CONTROL: the rest of the menu is unaffected either way.
          expect(ids).toEqual(expect.arrayContaining([PAID_CONSULT, TREATMENT]));
          if (expected === "ELIGIBLE") {
            expect(ids).toContain(FREE_CONSULT);
            rpcs.length = 0;
            const out = await viaPortal(clientId, FREE_CONSULT);
            expect(out.ok, JSON.stringify(out)).toBe(true);
            expect(bookingCommands().map((r) => r.fn)).toEqual(["create_public_appointment"]);
          } else {
            expect(ids).not.toContain(FREE_CONSULT);
            await expectRefusedWithNothingWritten(() => viaPortal(clientId, FREE_CONSULT));
          }
        });
      }
    });

    // ------------------------------------------------------------------------
    // P. AN EXISTING BOOKING IS PRESERVED (Sam, 7 Dec). The rule gates only
    // OFFERING and BOOKING a new free consultation. A client who already holds
    // one keeps it: it is still listed with its manage link, the link still
    // resolves to that appointment (the /manage and /cancel token doors, which
    // never consult the eligibility rule), and the eligibility read writes
    // nothing and leaves the row exactly as it was.
    // ------------------------------------------------------------------------
    describe("P. a client who is NOT eligible keeps a free consultation already booked", () => {
      const SECRET = "APPOINTMENT_SIGNING_SECRET";
      let savedSecret: string | undefined;
      beforeEach(() => {
        savedSecret = process.env[SECRET];
        process.env[SECRET] = "synthetic-test-signing-secret-0123456789abcdef";
      });
      afterEach(() => {
        if (savedSecret === undefined) delete process.env[SECRET];
        else process.env[SECRET] = savedSecret;
      });

      it("the booked free consultation still shows with a working manage link; only a NEW one is withheld; nothing is written", async () => {
        const booked = await inviteAndBook();
        const before = structuredClone(db.appointments.find((a) => a.id === booked.appointmentId)!);
        expect(before.status).toBe("confirmed");
        writes.length = 0;
        rpcs.length = 0;

        // Not eligible to book ANOTHER one: absent from the menu, refused on submit.
        expect(await portalMenu(booked.clientId)).not.toContain(FREE_CONSULT);
        await expectRefusedWithNothingWritten(() => viaPortal(booked.clientId, FREE_CONSULT));

        // The existing one is still listed, with a manage token for THAT appointment.
        const upcoming = await getPortalUpcomingAppointments(STUDIO_ID, booked.clientId);
        const listed = (upcoming ?? []).find((u) => u.id === booked.appointmentId);
        expect(listed, "still listed").toBeDefined();
        expect(listed!.manageToken, "manage link present").not.toBeNull();
        const verified = verifyCancellationToken(listed!.manageToken!);
        expect(verified.ok && verified.appointment_id).toBe(booked.appointmentId);

        // Nothing about the existing appointment changed, and nothing was written.
        expect(db.appointments.find((a) => a.id === booked.appointmentId)).toEqual(before);
        expect(writes).toEqual([]);
        expect(bookingCommands()).toEqual([]);
      });
    });

    it("an unreadable admission mode -> the portal answers unavailable, never a menu", async () => {
      scenario.admissionReadFails = true;
      scenario.session = { id: "portal-session", studioId: STUDIO_ID, clientId: REGULAR_CLIENT, expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
      expect(await getPortalBookableServices(STUDIO_ID, REGULAR_CLIENT)).toBeNull();
    });
  });
}

describe("5. CONTROL: stored OPEN, slug not on the env list", () => {
  beforeEach(() => seedStudio("open"));

  it("5. the existing client's portal free consultation -> ALLOWED", async () => {
    const out = await viaPortal(REGULAR_CLIENT, FREE_CONSULT);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(bookingCommands().map((r) => r.fn)).toEqual(["create_public_appointment"]);
    expect(await portalMenu(REGULAR_CLIENT)).toContain(FREE_CONSULT);
  });

  it("5'. the same studio named on the env list: a client with only a cancelled consultation -> REFUSED; the established client -> ALLOWED", async () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    const cancelledOnly = seedClient([{ status: "cancelled", past: true }]);
    await expectRefusedWithNothingWritten(() => viaPortal(cancelledOnly, FREE_CONSULT));
    expect((await viaPortal(REGULAR_CLIENT, FREE_CONSULT)).ok).toBe(true);
  });

  it("5''. at an OPEN studio a client with no history at all still books the free consultation (the rule only applies in scope)", async () => {
    const id = seedClient();
    expect((await viaPortal(id, FREE_CONSULT)).ok).toBe(true);
  });
});
