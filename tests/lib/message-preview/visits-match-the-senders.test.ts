import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({ h: null as null | typeof import("./harness"), firstVisit: false }));
const START_SLOT = vi.hoisted(() => ({ iso: "" }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => shared.h!.admin }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => shared.h!.admin }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: shared.h!.world.tables.practitioners![0], studio: shared.h!.world.tables.studios![0] }),
}));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@example.test>", resend: null, getResendTransport: () => shared.h!.emailTransport }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.example.test" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (work: (() => unknown) | Promise<unknown>) => { shared.h!.world.after.push(() => (typeof work === "function" ? work() : work)); },
}));
vi.mock("@/lib/rate-limit/public", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit/public")>()),
  limitPublicBooking: async () => ({ allowed: true }),
  limitTokenRoute: async () => ({ allowed: true }),
  limitNewClientBookingWaitlist: async () => ({ allowed: true }),
}));
vi.mock("@/lib/booking/queries", () => ({ getStudioBySlug: async () => shared.h!.world.tables.studios![0] }));
vi.mock("@/lib/booking/readiness", () => ({ isPubliclyBookable: () => true, UNAVAILABLE_PUBLIC_BOOKING_MESSAGE: "unavailable" }));
vi.mock("@/lib/booking/slots", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/booking/slots")>()),
  getAvailableSlots: async () => [{ start: START_SLOT.iso, end: START_SLOT.iso, startLabel: "" }],
}));
vi.mock("@/lib/booking/waitlist-invitation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/booking/waitlist-invitation")>()),
  authorizeInvitationForBooking: async () => ({ kind: "authorized", rawToken: "t", invitation: { invitationId: shared.h!.IDS.message } }),
  consumeInvitationForBooking: async () => ({ kind: "redeemed", entryId: shared.h!.IDS.message }),
}));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: async () => ({ ok: true, session: { studioId: shared.h!.IDS.studio, clientId: shared.h!.IDS.client } }) }));
vi.mock("@/lib/booking/booking-access", () => ({
  requireBookingAccessForAction: async () => ({ ok: true, session: { studioId: shared.h!.IDS.studio, clientId: shared.h!.IDS.client, ...(shared.firstVisit ? { kind: "first_visit", holdId: shared.h!.IDS.hold } : {}) } }),
}));
vi.mock("@/lib/portal/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/portal/queries")>()),
  getPortalBookingReadiness: async () => true,
  getPortalBookableServices: async () => shared.h!.world.tables.services,
}));
vi.mock("@/lib/booking/holds", () => ({
  loadOpenHold: async () => ({ ok: true, hold: { serviceId: shared.h!.IDS.service, startsAt: START_SLOT.iso } }),
  otherClientsHoldReservations: async () => ({ ok: true, rows: [] }),
}));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => undefined }));

import * as harness from "./harness";
import { bookAppointmentForClientAction, cancelAppointmentAction, markAppointmentCompleteAction, markAppointmentNoShowAction } from "@/app/(app)/calendar/actions";
import { publicBookAppointmentAction } from "@/app/book/[slug]/actions";
import { submitNewClientBookingWaitlistAction } from "@/app/book/[slug]/waitlist-actions";
import { portalPageOwner } from "@/lib/portal/page-owner";
import { bookAnotherAppointmentAction } from "@/app/portal/rebook-actions";
import { publicCancelAppointmentAction } from "@/app/cancel/[token]/actions";
import { rescheduleAppointmentViaTokenAction } from "@/app/reschedule/[token]/actions";
import { autoSendReceiptAfterCharge } from "@/lib/billing/auto-payment-receipt";
import { hashAppointmentToken } from "@/lib/booking/appointment-token";
import { notifyAppointmentMoved } from "@/lib/email/notify-appointment-moved";
import { APPOINTMENT_SMS_CONSENT_VERSION_FIELD, appointmentSmsConsentText, smsConsentShown } from "@/lib/sms/appointment-sms-copy";
import { buildJourney, type JourneyInput, type JourneyStep, type StepId } from "@/lib/message-preview/journey";
import { deliverInvitation } from "@/lib/waitlist/invite-to-book-adapter";
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";

const { admin, appointmentRow, CLIENT_EMAIL, CLIENT_PHONE, has, IDS, inputFor, seed, settleAfter, world } = harness;
shared.h = harness;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("WAITLIST_BOOKING_COMMAND", "1");
  vi.stubEnv("TWILIO_ACCOUNT_SID", `AC${"1".repeat(32)}`);
  vi.stubEnv("TWILIO_AUTH_TOKEN", "synthetic");
  vi.stubEnv("TWILIO_FROM_NUMBER", "+15550001111");
  for (const k of ["APPOINTMENT_SIGNING_SECRET", "INTAKE_SIGNING_SECRET"]) vi.stubEnv(k, "synthetic-secret-for-tests-only-0123456789");
  vi.stubGlobal("fetch", async (url: unknown, init?: { body?: unknown }) => (String(url).includes("twilio.com") ? harness.textProvider(url, init) : new Response("{}")));
  for (const m of ["log", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const finishForm = () => { world.tables.client_intake_forms = [{ id: "form-1", studio_id: IDS.studio, client_id: IDS.client, status: "submitted", deleted_at: null, created_at: "2026-09-01T00:00:00.000Z" }]; };

async function bookVisit(input: JourneyInput) {
  const starts_at = new Date(input.startsAtMs).toISOString();
  START_SLOT.iso = starts_at;
  const v6 = input.studio.booking_steps_v6_enabled === true;
  if (input.path === "studio_booked") {
    return bookAppointmentForClientAction(form({ client_id: IDS.client, service_id: IDS.service, starts_at }));
  }
  if (input.path === "portal_return" || (input.path === "online_new" && v6)) {
    shared.firstVisit = input.path === "online_new";
    if (shared.firstVisit) Object.assign(world.tables.clients![0]!, { awaiting_first_booking: true });
    const book = () => bookAnotherAppointmentAction(form({
      page_owner: portalPageOwner({ studioId: IDS.studio, clientId: IDS.client }),
      serviceId: IDS.service, startsAt: starts_at, ...(v6 ? { holdId: IDS.hold } : {}),
    }));
    const first = await book();
    if (first.ok || !("code" in first) || first.code !== "steps_pending") return first;
    expect(world.sent).toEqual([]);
    finishForm();
    return book();
  }
  world.tables.clients![0]!.email = "not-matched-yet@example.test";
  const invited = input.path === "waitlist_invited";
  const result = await publicBookAppointmentAction(form({
    slug: "willow-studio", service_id: IDS.service, starts_at, name: "Synthetic Client", email: CLIENT_EMAIL, phone: CLIENT_PHONE,
    client_type: "new", sms_consent: String(input.agreedToTexts), [APPOINTMENT_SMS_CONSENT_VERSION_FIELD]: smsConsentShown(appointmentSmsConsentText(String(world.tables.studios![0]!.name))), ...(invited ? { invitation_token: "t", invitation_capability: "c" } : {}),
  }));
  world.tables.clients![0]!.email = CLIENT_EMAIL;
  return result;
}

type Seen = { email: boolean; text: boolean; intake: boolean; preCare: boolean };
function seen(): Seen {
  const emails = world.sent.filter((s) => s.channel === "email");
  const texts = world.sent.filter((s) => s.channel === "text");
  expect(emails.length).toBeLessThanOrEqual(1);
  expect(texts.length).toBeLessThanOrEqual(1);
  return { email: emails.length === 1, text: texts.length === 1, intake: world.sent.some(has.intakeLink), preCare: emails.some(has.preCare) };
}
const promised = (s: JourneyStep): Seen => {
  const email = s.email.kind === "goes";
  const text = s.text.kind === "goes";
  return { email, text, intake: s.carriesIntake && (email || text), preCare: s.carriesPreCare && email };
};
function stepOf(input: JourneyInput, id: StepId): JourneyStep {
  const j = buildJourney(input);
  if (!j.open) throw new Error(`path closed: ${j.reason}`);
  return [...j.before, ...j.after, ...j.changes, ...j.onRequest].find((s) => s.id === id)!;
}
const formOpen = () => world.tables.client_intake_forms!.some((f) => f.status === "in_progress");

const POLICIES = ["before_confirmation", "after_booking", "not_requested"] as const;
const SWITCHES = [
  ["both on", {}],
  ["email off", { send_confirmation_emails: false }],
  ["text off", { send_confirmation_sms: false }],
  ["email as backup", { confirmation_email_fallback: true }],
  ["both off", { send_confirmation_emails: false, send_confirmation_sms: false }],
] as const;
const PATHS = ["online_new", "portal_return", "studio_booked", "waitlist_invited"] as const;

const VISITS = PATHS.flatMap((path) =>
  [false, true].flatMap((v6) =>
    POLICIES.flatMap((policy) =>
      SWITCHES.map(([name, studio]) => ({ path, v6, policy, name, studio: { ...studio, booking_steps_v6_enabled: v6, booking_intake_policy: policy } })))));

describe("the preview matches what a booking really sends", () => {
  it.each(VISITS)("$path, steps first $v6, form $policy, $name", async ({ path, studio }) => {
    const states = path === "portal_return" || path === "studio_booked" ? (["none", "unfinished", "finished"] as const) : (["none"] as const);
    for (const intake of states) {
      for (const agreedToTexts of [true, false]) {
        const input = inputFor({ path, studio, intake, agreedToTexts });
        seed(input);
        const booked = await bookVisit(input);
        expect(booked.ok, JSON.stringify(booked)).toBe(true);
        await settleAfter();
        const where = `form ${intake}, texts ${agreedToTexts}`;
        expect(seen(), where).toEqual(promised(stepOf(input, "confirmation")));
        expect(formOpen(), `${where}: form still open at the reminder`).toBe(stepOf(input, "reminder_24h").carriesIntake);
      }
    }
  });

  it("sends no pre-care text for a service that has none", async () => {
    const input = inputFor({ service: { name: "Consultation", modality: "consultation", hasPreCare: false } });
    seed(input);
    await bookVisit(input);
    expect(seen()).toEqual(promised(stepOf(input, "confirmation")));
    expect(seen().preCare).toBe(false);
  });

  it("tries the confirmation text once, as the preview says, and the email is not held back", async () => {
    const input = inputFor();
    seed(input);
    world.textAnswer = "refused";
    await bookVisit(input);
    expect(world.attempts).toEqual({ email: 1, text: stepOf(input, "confirmation").textTries });
  });

  it.each([
    ["online_new", { studio_managed_appointments: true }, {}],
    ["waitlist_invited", { studio_managed_appointments: true }, {}],
    ["portal_return", { studio_managed_appointments: true }, {}],
    ["online_new", {}, { admission: "waitlist" }],
    ["online_new", {}, { admission: "closed" }],
    ["online_new", {}, { service: { name: "Electrolysis", modality: "electrolysis", hasPreCare: false } }],
    ["waitlist_invited", {}, { service: { name: "Electrolysis", modality: "electrolysis", hasPreCare: false } }],
  ] as const)("%s with %o %o is refused and shown as closed", async (path, studio, extra) => {
    const input = inputFor({ path, studio, ...extra });
    seed(input);
    expect(await bookVisit(input)).toMatchObject({ ok: false });
    expect(world.sent).toEqual([]);
    expect(buildJourney(input).open).toBe(false);
  });
});

describe("the preview refuses a time that has passed, as booking does", () => {
  it.each(["studio_booked", "online_new", "portal_return", "waitlist_invited"] as const)("%s", async (path) => {
    const nowMs = Date.parse("2027-01-13T17:10:00.000Z");
    for (const startsAtMs of [nowMs - 4 * 3_600_000, nowMs]) {
      const input = inputFor({ path, nowMs, startsAtMs });
      seed(input);
      expect(await bookVisit(input)).toMatchObject({ ok: false });
      expect(world.sent).toEqual([]);
      expect(buildJourney(input)).toEqual({ open: false, reason: "time_passed" });
    }
  });
});

describe("the preview matches the waitlist messages", () => {
  it.each([[true, true], [true, false], [false, true]])("text switch %s, agreed %s", async (on, agreedToTexts) => {
    const input = inputFor({ path: "waitlist_invited", admission: "waitlist", agreedToTexts, studio: { send_waitlist_invitation_sms: on } });
    seed(input);
    const joined = await submitNewClientBookingWaitlistAction(form({ slug: "willow-studio", name: "Synthetic Client", email: CLIENT_EMAIL, phone: CLIENT_PHONE, sms_consent_answer: agreedToTexts ? "yes" : "no" }));
    expect(joined).toEqual({ ok: true });
    await settleAfter();
    expect(seen()).toEqual(promised(stepOf(input, "waitlist_join")));

    seed(input);
    const now = new Date();
    await deliverInvitation({ studio: world.tables.studios![0] as never, invitationId: IDS.message, recipientEmail: CLIENT_EMAIL, rawToken: "t", issuedAt: now, expiresAt: new Date(now.getTime() + 86_400_000) });
    await sendWaitlistInvitationSms({ admin: admin as never, studio: world.tables.studios![0] as never, invitationId: IDS.message, invitationUrl: "https://hone.example.test/invitation/t" });
    expect(seen()).toEqual(promised(stepOf(input, "waitlist_invitation")));
  });

  it("a refused invitation text is tried as often as the preview says", async () => {
    const input = inputFor({ path: "waitlist_invited" });
    seed(input);
    world.textAnswer = "refused";
    await sendWaitlistInvitationSms({ admin: admin as never, studio: world.tables.studios![0] as never, invitationId: IDS.message, invitationUrl: "https://hone.example.test/invitation/t", sleep: async () => undefined });
    expect(world.attempts.text).toBe(stepOf(input, "waitlist_invitation").textTries);
  });

  it("nobody can join a waitlist the booking page does not offer", async () => {
    const input = inputFor({ path: "waitlist_invited", admission: "open" });
    seed(input);
    expect(await submitNewClientBookingWaitlistAction(form({ slug: "willow-studio", name: "Synthetic Client", email: CLIENT_EMAIL, phone: CLIENT_PHONE, sms_consent_answer: "yes" }))).toMatchObject({ ok: false });
    expect(seen()).toEqual(promised(stepOf(input, "waitlist_join")));
  });
});

describe("the preview matches what goes after the visit and when plans change", () => {
  const seedVisit = (input: JourneyInput) => {
    seed(input);
    if (input.intake === "none") world.tables.client_intake_forms = [];
    world.tables.appointments = [{ ...appointmentRow(new Date(input.startsAtMs).toISOString()), cancellation_token_hash: hashAppointmentToken("raw") }];
    START_SLOT.iso = new Date(input.startsAtMs + 86_400_000).toISOString();
  };

  const electrolysis = { name: "Electrolysis", modality: "electrolysis", hasPreCare: false };
  it.each([
    ["automatic, treatment", { service: electrolysis }],
    ["automatic, consultation", {}],
    ["manual, treatment", { service: electrolysis, studio: { postcare_delivery_mode: "manual" } }],
    ["automatic, no aftercare text", { service: electrolysis, studio: { postcare_aftercare_text: "  " } }],
  ] as Array<[string, harness.Case]>)("aftercare: %s", async (_name, c) => {
    const input = inputFor(c);
    seedVisit(input);
    expect(await markAppointmentCompleteAction(form({ appointment_id: IDS.appointment }))).toEqual({ ok: true });
    expect(seen()).toEqual(promised(stepOf(input, "aftercare")));
  });

  it("the studio moves the visit", async () => {
    const input = inputFor({ studio: { send_confirmation_emails: false } });
    seedVisit(input);
    await notifyAppointmentMoved(admin as never, { appointmentId: IDS.appointment, studioId: IDS.studio, appOrigin: "https://hone.example.test" });
    expect(seen()).toEqual(promised(stepOf(input, "studio_moves")));
  });

  it.each([
    ["both on", {}],
    ["email off", { studio: { send_confirmation_emails: false } }],
    ["no agreement", { agreedToTexts: false }],
    ["form finished", { intake: "finished" }],
    ["form not asked for", { path: "portal_return", studio: { booking_intake_policy: "not_requested" } }],
  ] as Array<[string, harness.Case]>)("the client picks a new time: %s", async (_name, c) => {
    const input = inputFor(c);
    seedVisit(input);
    expect(await rescheduleAppointmentViaTokenAction(form({ token: "raw", starts_at: START_SLOT.iso }))).toMatchObject({ ok: true });
    expect(seen()).toEqual(promised(stepOf(input, "client_moves")));
  });

  it("the client cannot pick a new time when that choice is off", async () => {
    const input = inputFor({ studio: { client_reschedule_enabled: false } });
    seedVisit(input);
    expect(await rescheduleAppointmentViaTokenAction(form({ token: "raw", starts_at: START_SLOT.iso }))).toMatchObject({ ok: false });
    expect(seen()).toEqual(promised(stepOf(input, "client_moves")));
  });

  it.each([[true, true], [false, false]])("the studio cancels, or the client cancels with that choice %s", async (on, ok) => {
    const input = inputFor({ studio: { client_cancellation_enabled: on, send_confirmation_emails: false } });
    seedVisit(input);
    expect(await cancelAppointmentAction(form({ appointment_id: IDS.appointment, reason: "Synthetic reason" }))).toEqual({ ok: true });
    expect(seen()).toEqual(promised(stepOf(input, "studio_cancels")));

    seedVisit(input);
    expect(await publicCancelAppointmentAction(form({ token: "raw" }))).toMatchObject({ ok });
    expect(seen()).toEqual(promised(stepOf(input, "client_cancels")));
  });

  it.each(["session_payment", "no_show_fee", "late_cancellation_fee"])("a card charge that goes through emails a receipt, whatever the switches say: %s", async (charge_reason) => {
    const input = inputFor({ agreedToTexts: true, studio: { send_confirmation_emails: false, send_confirmation_sms: false } });
    seedVisit(input);
    const attemptId = IDS.hold;
    world.tables.payment_charge_attempts = [{
      id: attemptId, studio_id: IDS.studio, client_id: IDS.client, charge_reason, amount_cents: 1000, currency: "usd", status: "succeeded", stripe_livemode: false,
      stripe_payment_intent_id: "pi_synthetic", stripe_charge_id: "ch_synthetic", charged_at: new Date().toISOString(), client_payment_method_id: null, receipt_status: null, refund_status: null,
    }];
    const outcome = await autoSendReceiptAfterCharge({
      charge: { ok: true, outcome: "succeeded", stripePaymentIntentId: "pi_synthetic", stripeChargeId: "ch_synthetic", committedNow: true } as never,
      attemptId, studioId: IDS.studio, practitionerId: IDS.practitioner, timeoutMs: 25_000,
    });
    expect(outcome).toMatchObject({ attempted: true, result: { ok: true } });
    expect(seen()).toEqual(promised(stepOf(input, "card_receipt")));
  });

  it("a missed visit sends the client nothing", async () => {
    const input = inputFor({ studio: { send_no_show_followup: true } });
    seedVisit(input);
    expect(await markAppointmentNoShowAction(form({ appointment_id: IDS.appointment }))).toEqual({ ok: true });
    expect(seen()).toEqual(promised(stepOf(input, "no_show")));
  });
});
