import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const textScope = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sms/client-sms-scope", () => ({ readClientSmsScope: textScope }));
import { APPOINTMENT_SMS_CONSENT_VERSION, appointmentSmsConsentText, appointmentSmsConsentWording, smsConsentShown, smsConsentWording } from "@/lib/sms/appointment-sms-copy";
import { clientAppointmentText } from "@/lib/sms/client-sms-availability";
const STUDIO_ID = "22222222-2222-4222-8222-222222222222";
const SERVICE_ID = "55555555-5555-4555-8555-555555555555";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const APPT_ID = "66666666-6666-4666-8666-666666666666";
const SLUG = "sec-004-studio";
const OTHER_STUDIO_ID = "99999999-9999-4999-8999-999999999999";
const START = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
const START_ISO = START.toISOString();
const dbWrites: Array<{ table: string; op: string }> = [];
const rpcCalls: string[] = [];
const consentLedgerCalls: Array<Record<string, unknown>> = [];
let newClientConsentAt: unknown;
const intakeCalls: unknown[] = [];
const confirmationEmails: unknown[] = [];
const practitionerEmails: unknown[] = [];
const smsCalls: unknown[] = [];
const conversions: unknown[] = [];
const analyticsEvents: unknown[] = [];
const practitionerNotifications: unknown[] = [];
function resetTripwires() {
  eqCalls.length = 0;
  for (const a of [
    dbWrites, rpcCalls, intakeCalls, confirmationEmails, practitionerEmails,
    smsCalls, conversions, analyticsEvents, practitionerNotifications,
  ]) a.length = 0;
}
const scenario = {
  existingClientOnFile: false,
  clientStudioId: STUDIO_ID,
  clientSmsConsentAt: null as string | null,
  clientSmsOptedOutAt: null as string | null,
  clientSmsOptOutSource: null as string | null,
  rpcResult: "created" as string,
  commandClientPhone: null as string | null,
  consentWriteFails: false,
  consentLedgerAbsent: false,
};
const eqCalls: Array<[string, unknown]> = [];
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
    select: self, eq: (col: string, val: unknown) => { if (table === "clients") eqCalls.push([col, val]); return chain; }, is: self, not: self, in: self, order: self, limit: self,
    insert: () => {
      dbWrites.push({ table, op: "insert" });
      if (table === "clients") insertedClient = true;
      return chain;
    },
    update: () => { dbWrites.push({ table, op: "update" }); return chain; },
    delete: () => { dbWrites.push({ table, op: "delete" }); return chain; },
    upsert: () => { dbWrites.push({ table, op: "upsert" }); return chain; },
    maybeSingle: async () => {
      if (table === "studio_sms_identities") {
        return { data: { sms_display_name: "Waitlisted Studio", sms_help_contact: "help@example.test" }, error: null };
      }
      if (table === "services") {
        return {
          data: {
            id: SERVICE_ID, studio_id: STUDIO_ID, name: "Consultation",
            modality: "consultation", default_duration_minutes: 45, active: true,
          },
          error: null,
        };
      }
      if (table === "clients") {
        const scoped = eqCalls.some(([c, v]) => c === "studio_id" && v === scenario.clientStudioId);
        return scenario.existingClientOnFile && scoped
          ? {
              data: {
                id: CLIENT_ID, name: "Returning Client", email: "returning@example.test",
                phone: "+16045550100", sms_consent_at: scenario.clientSmsConsentAt, sms_opted_out_at: scenario.clientSmsOptedOutAt,
                sms_opt_out_source: scenario.clientSmsOptOutSource,
              },
              error: null,
            }
          : { data: null, error: null };
      }
      return { data: null, error: null };
    },
    single: async () =>
      table === "clients" && insertedClient
        ? {
            data: {
              id: CLIENT_ID, name: "Forged Booker", email: "forged@example.test",
              phone: "+16045550111", sms_consent_at: null, sms_opted_out_at: null,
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
  rpc: async (fn: string, args?: Record<string, unknown>) => {
    rpcCalls.push(fn);
    if (fn === "create_public_appointment_for_new_client") newClientConsentAt = args?.p_sms_consent_at;
    if (fn === "record_sms_consent") {
      consentLedgerCalls.push({ ...args, smsSentBefore: smsCalls.length });
      if (scenario.consentLedgerAbsent) {
        return { data: null, error: { code: "PGRST202", message: "Could not find the function public.record_sms_consent(p_agreed_phone, p_client_id, p_purposes, p_studio_id, p_wording_text, p_wording_version) in the schema cache", hint: null } };
      }
      return scenario.consentWriteFails ? { data: null, error: { code: "57014" } }
        : { data: Array.isArray(args?.p_purposes) ? args.p_purposes.length : 0, error: null };
    }
    return {
      data: scenario.rpcResult !== "created" ? [{ result: scenario.rpcResult }] : [{ result: "created", client_id: CLIENT_ID, appointment_id: APPT_ID, created_at: new Date().toISOString(), ...(scenario.commandClientPhone ? { client_phone: scenario.commandClientPhone } : {}) }],
      error: null,
    };
  },
};
let admissionOverride:
  | import("@/lib/booking/new-client-admission").NewClientAdmission
  | null = null;
vi.mock("@/lib/booking/new-client-admission", async (orig) => {
  const actual =
    await orig<typeof import("@/lib/booking/new-client-admission")>();
  return {
    ...actual,
    getNewClientAdmissionMode: vi.fn(
      async (studio: { slug: string | null }) =>
        admissionOverride ??
        actual.resolveAdmission({
          storedMode: null,
          storedSetAt: null,
          readFailed: false,
          studioSlug: studio.slug,
        }),
    ),
  };
});
const authorizeCalls: unknown[] = [];
let authorizeResult: "authorized" | "scope_refused" = "authorized";
vi.mock("@/lib/booking/waitlist-invitation", async (orig) => {
  const actual =
    await orig<typeof import("@/lib/booking/waitlist-invitation")>();
  return {
    ...actual,
    authorizeInvitationForBooking: vi.fn(async (input: unknown) => {
      authorizeCalls.push(input);
      if (authorizeResult === "scope_refused") {
        return { kind: "scope_refused", reason: "service" } as never;
      }
      return {
        kind: "authorized",
        rawToken: "raw-token",
        invitation: { invitationId: "inv-1", entryId: "entry-1" },
      } as never;
    }),
    consumeInvitationForBooking: vi.fn(async () => ({
      kind: "redeemed",
      studioId: STUDIO_ID,
      entryId: "entry-1",
    })),
  };
});
let onOlderAccount = false;
vi.mock("@/lib/sms/shared-number-hold", async (orig) => ({
  ...(await orig<typeof import("@/lib/sms/shared-number-hold")>()),
  studioTextingName: async () => (onOlderAccount ? null : "Waitlisted Studio"),
}));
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
    id: STUDIO_ID,
    slug: SLUG,
    name: "Waitlisted Studio",
    owner_email: "owner@studio.test",
    timezone: "America/Toronto",
    default_appointment_duration_minutes: 45,
    buffer_minutes: 0,
    public_booking_horizon_months: 6,
    send_confirmation_emails: true,
    show_treatment_time_to_clients: false,
    notify_practitioner_on_new_booking: false,
  }),
}));
vi.mock("@/lib/booking/slots", () => ({
  getAvailableSlots: async () => [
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
  ensureIntakeForClient: async (p: unknown) => {
    intakeCalls.push(p);
    return { id: "intake-1", url: "https://studio.example.test/intake/abc" };
  },
}));
vi.mock("@/lib/treatment-time/queries", () => ({
  buildTreatmentTimeLine: () => null,
  getTreatmentTimeContextForEmail: async () => ({ sessionCount: 0, totalMinutes: 0 }),
}));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: async (p: unknown) => { confirmationEmails.push(p); return { ok: true }; },
  sendBookingNotificationToPractitioner: async (p: unknown) => { practitionerEmails.push(p); return { ok: true }; },
  recordEmailAttempt: async () => {},
  logEmailFailure: () => {},
}));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: async (p: unknown) => { smsCalls.push(p); return { ok: false, skipped: true }; },
}));
vi.mock("@/lib/conversion/dispatch", () => ({
  dispatchBookingConversion: async (p: unknown) => { conversions.push(p); },
}));
vi.mock("@/lib/analytics/server", () => ({
  captureServerEvent: (p: unknown) => { analyticsEvents.push(p); },
}));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: (p: unknown) => { practitionerNotifications.push(p); },
}));
const { publicBookAppointmentAction } = await import("@/app/book/[slug]/actions");
function form(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.set("slug", SLUG);
  fd.set("service_id", SERVICE_ID);
  fd.set("starts_at", START_ISO);
  fd.set("name", "Someone Else");
  fd.set("email", "returning@example.test");
  fd.set("phone", "+16045550100");
  fd.set("client_type", "new");
  for (const [k, v] of Object.entries(overrides)) fd.set(k, v);
  return fd;
}
const logged: string[] = [];
let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  textScope.mockReset().mockResolvedValue("ordinary");
  resetTripwires();
  scenario.existingClientOnFile = false;
  scenario.clientStudioId = STUDIO_ID;
  scenario.clientSmsConsentAt = null;
  scenario.clientSmsOptedOutAt = null;
  scenario.clientSmsOptOutSource = null;
  scenario.rpcResult = "created";
  scenario.commandClientPhone = null;
  scenario.consentWriteFails = false;
  scenario.consentLedgerAbsent = false;
  admissionOverride = null;
  authorizeCalls.length = 0;
  authorizeResult = "authorized";
  logged.length = 0;
  errSpy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
});
afterEach(() => errSpy.mockRestore());
function expectNothingMutated() {
  expect(dbWrites, "no client/consent/appointment row may be written").toEqual([]);
  expect(rpcCalls, "no booking command may be issued").toEqual([]);
  expect(intakeCalls).toEqual([]);
  expect(confirmationEmails, "nothing may be mailed to the stored client").toEqual([]);
  expect(practitionerEmails).toEqual([]);
  expect(smsCalls, "no SMS may be sent to the stored client").toEqual([]);
  expect(conversions).toEqual([]);
  expect(practitionerNotifications).toEqual([]);
  expect(analyticsEvents).toEqual([]);
}
const ARCHIVED_COPY = "We couldn't complete this booking with those details. Please contact Waitlisted Studio or use a different email.";
const CONSENT_SHOWN = smsConsentShown(appointmentSmsConsentText("Waitlisted Studio"));
describe("SEC-004: knowing an email does not attach a public booking to a client", () => {
  it("client_type=new + an ACTIVE client's email: refused, nothing written, nothing sent", async () => {
    scenario.existingClientOnFile = true;
    const r = await publicBookAppointmentAction(form());
    expect(r).toEqual({ ok: false, error: ARCHIVED_COPY });
    expectNothingMutated();
  });
  it("client_type=existing + a matched email: refused the same way (the legacy attach path is closed)", async () => {
    scenario.existingClientOnFile = true;
    const r = await publicBookAppointmentAction(form({ client_type: "existing" }));
    expect(r).toEqual({ ok: false, error: ARCHIVED_COPY });
    expectNothingMutated();
  });
  it("PRIVACY: matched, unmatched and ARCHIVED answers for client_type=existing are byte-identical", async () => {
    scenario.existingClientOnFile = true;
    const matched = await publicBookAppointmentAction(form({ client_type: "existing" }));
    scenario.existingClientOnFile = false;
    const unmatched = await publicBookAppointmentAction(form({ client_type: "existing", email: "nobody@example.test" }));
    const archived = await publicBookAppointmentAction(form({ client_type: "existing", email: "archived@example.test" }));
    expect(unmatched).toEqual(matched);
    expect(archived).toEqual(matched);
    expectNothingMutated();
  });
  it("PRIVACY: a matched new-client refusal is the archived-collision copy, so active and archived are not told apart", async () => {
    scenario.existingClientOnFile = true;
    const active = await publicBookAppointmentAction(form());
    resetTripwires();
    scenario.existingClientOnFile = false;
    scenario.rpcResult = "archived_client_collision";
    const archived = await publicBookAppointmentAction(form());
    expect(active).toEqual({ ok: false, error: ARCHIVED_COPY });
    expect(archived).toEqual({ ok: false, error: ARCHIVED_COPY });
  });
  it("the refusal logs a salted fingerprint, never the submitted email", async () => {
    scenario.existingClientOnFile = true;
    await publicBookAppointmentAction(form());
    const line = logged.join("\n");
    expect(line).toContain("public_booking_identity_unconfirmed");
    expect(line).not.toContain("returning@example.test");
  });
  it("CONSENT: a matching phone + SMS consent no longer stamps the stored client", async () => {
    scenario.existingClientOnFile = true;
    const r = await publicBookAppointmentAction(form({ sms_consent: "on", phone: "+16045550100" }));
    expect(r.ok).toBe(false);
    expect(dbWrites.filter((w) => w.table === "clients")).toEqual([]);
    expect(rpcCalls).toEqual([]);
  });
  it("RACE, ARCHIVED WINNER: the client is archived between the lookup and the commit -> the command's own refusal, same copy, nothing booked", async () => {
    scenario.existingClientOnFile = false;
    scenario.rpcResult = "archived_client_collision";
    const r = await publicBookAppointmentAction(form());
    expect(r).toEqual({ ok: false, error: ARCHIVED_COPY });
    expect(rpcCalls).toEqual(["create_public_appointment_for_new_client"]);
    expect(confirmationEmails).toEqual([]);
    expect(smsCalls).toEqual([]);
    expect(conversions).toEqual([]);
  });
  it("CROSS-STUDIO: the lookup is scoped to the booked studio, so another studio's client never matches", async () => {
    scenario.existingClientOnFile = true;
    scenario.clientStudioId = OTHER_STUDIO_ID;
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    const r = await publicBookAppointmentAction(form());
    expect(eqCalls).toContainEqual(["studio_id", STUDIO_ID]);
    expect(eqCalls.some(([c, v]) => c === "studio_id" && v === OTHER_STUDIO_ID)).toBe(false);
    expect(r.ok).toBe(true);
    expect(rpcCalls).toEqual(["create_public_appointment_for_new_client"]);
  });
  it("POSITIVE CONTROL: an unmatched new client still books", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    const r = await publicBookAppointmentAction(form({ email: "fresh@example.test" }));
    expect(r.ok).toBe(true);
    expect(rpcCalls).toEqual(["create_public_appointment_for_new_client"]);
  });
  it("SMS box unticked: the visit books and no consent is recorded", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    consentLedgerCalls.length = 0;
    const r = await publicBookAppointmentAction(form({ email: "fresh@example.test" }));
    expect(r.ok).toBe(true);
    expect(r.ok && r.smsConsentNotSaved).toBe(false);
    expect(rpcCalls).not.toContain("record_sms_consent");
    expect(consentLedgerCalls).toEqual([]);
  });
  it("keeps the appointment without a stamp or ledger write when the displayed SMS offer changes", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    for (const scope of ["closed", { confirmations: true, reminder_24h: false, reminder_2h: false }]) {
      textScope.mockResolvedValue(scope);
      consentLedgerCalls.length = 0;
      const r = await publicBookAppointmentAction(form({ email: "fresh@example.test", sms_consent: "true", sms_consent_version: CONSENT_SHOWN }));
      expect(r.ok).toBe(true);
      expect(r.ok && r.smsConsentNotSaved).toBe(true);
      expect(newClientConsentAt).toBeNull();
      expect(consentLedgerCalls).toEqual([]);
    }
  });
  it("checks the exact limited offer, refusing a stale or expanded choice and a missing ledger", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    const limited = { confirmations: true, reminder_24h: false, reminder_2h: false };
    const text = clientAppointmentText(appointmentSmsConsentText("Waitlisted Studio"), limited, "Waitlisted Studio")!;
    const shown = smsConsentShown(text);
    const optIn = () => publicBookAppointmentAction(form({ email: "fresh@example.test", sms_consent: "true", sms_consent_version: shown }));
    consentLedgerCalls.length = 0;
    for (const scope of ["ordinary", "closed", { ...limited, reminder_2h: true }]) {
      textScope.mockResolvedValue(scope);
      expect(await optIn()).toMatchObject({ ok: true, smsConsentNotSaved: true });
      expect(newClientConsentAt).toBeNull();
      expect(consentLedgerCalls).toEqual([]);
    }
    textScope.mockResolvedValueOnce(limited).mockResolvedValueOnce("closed");
    expect(await optIn()).toMatchObject({ ok: true, smsConsentNotSaved: true });
    expect(consentLedgerCalls).toEqual([]);
    textScope.mockResolvedValue(limited);
    expect(await optIn()).toMatchObject({ ok: true, smsConsentNotSaved: false });
    expect(newClientConsentAt).toEqual(expect.any(String));
    expect(consentLedgerCalls).toHaveLength(1);
    expect(consentLedgerCalls[0]).toMatchObject({
      p_wording_text: smsConsentWording(text),
      p_wording_version: "appointment_sms_pilot_v1_1",
      p_purposes: ["appointment_confirmations"],
      p_source: "public_booking",
    });
    scenario.consentLedgerAbsent = true;
    consentLedgerCalls.length = 0;
    expect(await optIn()).toMatchObject({ ok: true, smsConsentNotSaved: true });
    expect(consentLedgerCalls.map((c) => "p_source" in c)).toEqual([true]);
  });
  it("SMS box ticked: one ledger call, both purposes, the exact wording and version, before the SMS", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    consentLedgerCalls.length = 0;
    const r = await publicBookAppointmentAction(form({ email: "fresh@example.test", sms_consent: "true", sms_consent_version: CONSENT_SHOWN }));
    expect(r.ok).toBe(true);
    expect(consentLedgerCalls).toEqual([
      {
        p_studio_id: STUDIO_ID,
        p_client_id: CLIENT_ID,
        p_agreed_phone: "+16045550100",
        p_purposes: ["appointment_confirmations", "appointment_reminders"],
        p_wording_text: appointmentSmsConsentWording("Waitlisted Studio"),
        p_wording_version: APPOINTMENT_SMS_CONSENT_VERSION,
        p_source: "public_booking",
        smsSentBefore: 0,
      },
    ]);
    expect(newClientConsentAt).toEqual(expect.any(String));
    expect(String(consentLedgerCalls[0]!.p_wording_text)).toContain("I agree to receive appointment confirmations, changes, reminders");
    expect(Object.keys(consentLedgerCalls[0]!).join(",")).not.toMatch(/verif/i);
    expect(smsCalls.length).toBe(1);
    expect(r.ok && r.smsConsentNotSaved).toBe(false);
  });
  it("SMS box ticked with a different phone than the client on file: no consent is recorded", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    consentLedgerCalls.length = 0;
    scenario.commandClientPhone = "+16045550199";
    const r = await publicBookAppointmentAction(form({ email: "fresh@example.test", sms_consent: "true", sms_consent_version: CONSENT_SHOWN }));
    expect(r.ok).toBe(true);
    expect(consentLedgerCalls).toEqual([]);
  });
  it("SMS box ticked on a page that showed other words, such as the name before a rename (or none): no consent is recorded, the visit still books", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    for (const extra of [{ sms_consent_version: smsConsentShown(appointmentSmsConsentText("Its Earlier Name")) }, { sms_consent_version: APPOINTMENT_SMS_CONSENT_VERSION }, {}] as Array<Record<string, string>>) {
      consentLedgerCalls.length = 0;
      const r = await publicBookAppointmentAction(form({ email: "fresh@example.test", sms_consent: "true", ...extra }));
      expect(r.ok).toBe(true);
      expect(consentLedgerCalls).toEqual([]);
      expect(newClientConsentAt, "the client row carries no yes either").toBeNull();
      expect(r.ok && r.smsConsentNotSaved).toBe(true);
    }
  });
  it("SMS box ticked but the consent write FAILS: the visit still books, and the confirmation says texts are not on", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    scenario.consentWriteFails = true;
    consentLedgerCalls.length = 0;
    const r = await publicBookAppointmentAction(
      form({ email: "fresh@example.test", sms_consent: "true", sms_consent_version: CONSENT_SHOWN }),
    );
    expect(r.ok).toBe(true);
    expect(consentLedgerCalls).toHaveLength(1);
    expect(r.ok && r.smsConsentNotSaved).toBe(true);
  });
  it("a studio on the older account: the confirmation stays the one of production, with no line about texts", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    scenario.consentWriteFails = true;
    onOlderAccount = true;
    try {
      const r = await publicBookAppointmentAction(form({ email: "fresh@example.test", sms_consent: "true", sms_consent_version: CONSENT_SHOWN }));
      expect(r.ok && r.smsConsentNotSaved).toBe(false);
    } finally {
      onOlderAccount = false;
    }
  });
  it("deploy before apply: with 0409 not applied the row consent is today's record, so the confirmation does not say texts are off", async () => {
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    scenario.consentLedgerAbsent = true;
    consentLedgerCalls.length = 0;
    const r = await publicBookAppointmentAction(
      form({ email: "fresh@example.test", sms_consent: "true", sms_consent_version: CONSENT_SHOWN }),
    );
    expect(r.ok).toBe(true);
    expect(consentLedgerCalls.map((c) => "p_source" in c)).toEqual([true, false]);
    expect(r.ok && r.smsConsentNotSaved).toBe(false);
  });
  it("EXCEPTION: an AUTHORIZED invitation proves the address, so it is not refused as unconfirmed", async () => {
    scenario.existingClientOnFile = true;
    admissionOverride = { ok: true, mode: "open", source: "persisted" };
    const r = await publicBookAppointmentAction(
      form({ invitation_token: "tok", invitation_capability: "cap" }),
    );
    expect(r.ok === false && r.error).not.toBe(ARCHIVED_COPY);
    expect(rpcCalls.length).toBeGreaterThan(0);
  });
});
