import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hashAppointmentToken } from "@/lib/booking/appointment-token";
const STUDIO_ID = "22222222-2222-4222-8222-222222222222";
const COMMIT_FN = "create_public_appointment_for_new_client";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const SERVICE_ID = "55555555-5555-4555-8555-555555555555";
const PRACTITIONER_ID = "44444444-4444-4444-8444-444444444444";
const APPT_ID = "66666666-6666-4666-8666-666666666666";
const ORIGIN = "https://studio.example.test";
const EMAIL = "booker@example.test";
const START = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
const START_ISO = START.toISOString();
const END_ISO = new Date(START.getTime() + 45 * 60_000).toISOString();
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
const DEFAULTS = {
  sendConfirmationEmails: true,
  emailOk: true,
  originThrows: false,
  intakeThrows: false,
  treatmentTimeThrows: false,
  emailThrows: false,
  attemptWriteThrows: false,
  practitionerNotificationThrows: false,
  formatThrows: false,
  practitionerEmailThrows: false,
  revalidateThrows: false,
  showTreatmentTime: false,
  notifyPractitioner: false,
  commandRefuses: false,
  slotError: null as unknown,
  emptySlots: false,
  commandError: null as null | { code: string },
};
const scenario = { ...DEFAULTS };
type Flags = Partial<typeof DEFAULTS>;
const POISON = "POISONED-secret-token-A1b2C3d4E5f6G7h8I9j0K1l2/manage/LEAKED";
const boom = (what: string) => new Error(`${what} exploded ${POISON}`);
function makeChain(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain as never;
  const write = (op: string) => (payload: unknown) => {
    clientUpdates.push({ op, table, payload });
    return chain;
  };
  const result = () => {
    if (table === "services") return { count: 3, data: [], error: null };
    if (table === "studio_availability_default") {
      const day = { is_open: true, open_time: "09:00", close_time: "17:00" };
      return { data: [day, { ...day }], error: null };
    }
    return { data: null, error: null, count: 0 };
  };
  for (const method of ["select", "eq", "is", "not", "in", "order", "limit"]) chain[method] = self;
  Object.assign(chain, {
    insert: write("insert"),
    update: write("update"),
    upsert: write("upsert"),
    single: async () => chain.maybeSingle as never,
    maybeSingle: async () => {
      if (table === "services") return { data: { active: true, name: "Consultation", default_duration_minutes: 45, modality: "consultation" }, error: null };
      if (table === "practitioners") return { data: { id: PRACTITIONER_ID, display_name: "Pract", email: "p@example.test" }, error: null };
      return { data: null, error: null };
    },
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
  });
  return chain;
}
const admin = {
  from: (table: string) => makeChain(table),
  async rpc(fn: string, args: Record<string, unknown>) {
    rpcCalls.push({ fn, args });
    if (fn !== COMMIT_FN) return { data: null, error: null };
    if (scenario.commandError) return { data: null, error: scenario.commandError };
    if (scenario.commandRefuses) return { data: [{ result: "time_unavailable" }], error: null };
    return {
      data: [
        {
          result: "created",
          client_id: CLIENT_ID,
          appointment_id: APPT_ID,
          created_at: new Date().toISOString(),
          starts_at: START_ISO,
          ends_at: END_ISO,
          duration_minutes: 45,
          practitioner_id: PRACTITIONER_ID,
        },
      ],
      error: null,
    };
  },
};
vi.mock("@/lib/booking/new-client-admission", async (orig) => ({
  ...(await orig<typeof import("@/lib/booking/new-client-admission")>()),
  getNewClientAdmissionMode: vi.fn(async () => ({ ok: true, mode: "open", source: "persisted" })),
}));
vi.mock("@/lib/booking/tz", async (orig) => {
  const actual = await orig<typeof import("@/lib/booking/tz")>();
  return {
    ...actual,
    localTimeString12h: (...args: Parameters<typeof actual.localTimeString12h>) => {
      if (scenario.formatThrows) throw boom("format");
      return actual.localTimeString12h(...args);
    },
  };
});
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
  }),
}));
vi.mock("@/lib/booking/slots", () => ({
  getAvailableSlots: async () => {
    if (scenario.slotError !== null) throw scenario.slotError;
    return scenario.emptySlots ? [] : [{ start: START_ISO, end: END_ISO }];
  },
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
    return scenario.emailOk ? { ok: true } : { ok: false, error: "provider refused", retryable: true };
  },
  sendBookingNotificationToPractitioner: async (payload: unknown) => {
    practitionerEmails.push(payload);
    if (scenario.practitionerEmailThrows) throw boom("practitioner email");
    return { ok: true };
  },
  recordEmailAttempt: async (_admin: unknown, appointmentId: string, emailType: string, success: boolean) => {
    emailAttempts.push({ appointmentId, emailType, success });
    if (scenario.attemptWriteThrows) throw boom("attempt write");
  },
  logEmailFailure: (payload: unknown) => void emailFailures.push(payload),
}));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: async (payload: unknown) => {
    smsCalls.push(payload);
    return { ok: false, skipped: true };
  },
}));
vi.mock("@/lib/conversion/dispatch", () => ({ dispatchBookingConversion: async (payload: unknown) => void conversions.push(payload) }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: (payload: unknown) => void analyticsEvents.push(payload) }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: (payload: unknown) => {
    practitionerNotifications.push(payload);
    if (scenario.practitionerNotificationThrows) throw boom("notification");
  },
}));
const { publicBookAppointmentAction, fetchPublicSlotsAction } = await import("@/app/book/[slug]/actions");
function form(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  const fields = { slug: "test-studio", service_id: SERVICE_ID, starts_at: START_ISO, name: "Booker", email: EMAIL, phone: "+15555550123" };
  for (const [k, v] of Object.entries({ ...fields, client_type: "new", referral_source: "", ...overrides })) fd.set(k, v);
  return fd;
}
const book = (overrides?: Record<string, string>) => publicBookAppointmentAction(form(overrides));
const slots = () => fetchPublicSlotsAction({ slug: "test-studio", serviceId: SERVICE_ID, date: START_ISO.slice(0, 10) });
const commits = () => rpcCalls.filter((c) => c.fn === COMMIT_FN);
const manageToken = (url: string) => url.slice(`${ORIGIN}/manage/`.length);
const allEmittedPayloads = () =>
  JSON.stringify({ rpcCalls, consoleErrors, analyticsEvents, emailAttempts, emailFailures, conversions, practitionerNotifications, clientUpdates });
let errSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  for (const a of [rpcCalls, consoleErrors, analyticsEvents, emailAttempts, emailFailures, conversions]) a.length = 0;
  for (const a of [practitionerNotifications, smsCalls, confirmationEmails, practitionerEmails, clientUpdates]) a.length = 0;
  Object.assign(scenario, DEFAULTS);
  errSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  });
});
afterEach(() => {
  errSpy.mockRestore();
});
async function expectSettledSuccess() {
  const r = await book();
  expect(r.ok, `committed booking reported failure: ${r.ok ? "" : r.error}`).toBe(true);
  if (!r.ok) throw new Error("unreachable");
  expect(r.appointmentId).toBe(APPT_ID);
  expect(String(r.manageUrl).startsWith(`${ORIGIN}/manage/`)).toBe(true);
  expect(manageToken(String(r.manageUrl))).toMatch(/^[A-Za-z0-9_-]{32}$/);
  expect(commits()).toHaveLength(1);
  return r;
}
function expectSafeEvidence(event: string) {
  const joined = consoleErrors.join(" ");
  expect(joined, `no evidence recorded for ${event}`).toContain(event);
  expect(joined, "err.message leaked into evidence").not.toContain(POISON);
  expect(joined).not.toContain("exploded");
  expect(joined).toContain("errorClass");
}
function expectRefusedWithoutManagement(r: Awaited<ReturnType<typeof book>>) {
  expect(r.ok).toBe(false);
  expect(Object.keys(r)).not.toContain("manageUrl");
  expect(Object.keys(r)).not.toContain("confirmationEmailStatus");
  expect(confirmationEmails).toEqual([]);
  expect(smsCalls).toEqual([]);
}
describe("BOOK-01 T1 — a committed booking returns an in-band management path", () => {
  it.each([
    ["email succeeds", {}, "sent", true],
    ["provider refuses normally", { emailOk: false }, "failed", false],
  ] as Array<[string, Flags, string, boolean]>)("%s — manageUrl returned, status follows the PROVIDER", async (_label, flags, status, success) => {
    Object.assign(scenario, flags);
    const r = await expectSettledSuccess();
    expect(r.confirmationEmailStatus).toBe(status);
    expect(emailAttempts).toEqual([{ appointmentId: APPT_ID, emailType: "confirmation", success }]);
    expect(emailFailures).toHaveLength(success ? 0 : 1);
    expect(smsCalls, "SMS carries the same management URL and cannot change the verdict").toEqual([expect.objectContaining({ manageUrl: r.manageUrl })]);
    expect(JSON.stringify(confirmationEmails)).toContain("/intake/abc");
    expect(consoleErrors.join(" ")).not.toContain("_threw");
  });
  it("studio has confirmations disabled — manageUrl returned, status is `disabled`", async () => {
    scenario.sendConfirmationEmails = false;
    const r = await expectSettledSuccess();
    expect(r.confirmationEmailStatus).toBe("disabled");
    expect(confirmationEmails).toEqual([]);
    expect(emailAttempts).toEqual([]);
    expect(emailFailures).toEqual([]);
  });
  it("a pre-commit refusal returns NO management URL", async () => {
    expectRefusedWithoutManagement(await book({ starts_at: "not-a-date" }));
    expect(commits()).toEqual([]);
  });
  it("the URL is the /manage entry point carrying the raw token whose SHA-256 the command stored", async () => {
    const raw = manageToken(String((await expectSettledSuccess()).manageUrl));
    const storedHash = commits()[0].args.p_cancellation_token_hash as string;
    expect(storedHash).toBe(hashAppointmentToken(raw));
    expect(storedHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(commits()[0].args)).not.toContain(raw);
  });
});
describe("BOOK-01 T1 — the secrecy wall", () => {
  it.each([
    ["email sent", {}, true],
    ["email failed", { emailOk: false }, true],
    ["email disabled", { sendConfirmationEmails: false }, false],
  ] as Array<[string, Flags, boolean]>)("%s: the links reach only the client's own channels, never a durable or emitted payload", async (_label, flags, delivered) => {
    Object.assign(scenario, flags);
    const r = await expectSettledSuccess();
    const raw = manageToken(String(r.manageUrl));
    const emitted = allEmittedPayloads();
    expect(emitted, "raw token leaked into an emitted payload").not.toContain(raw);
    expect(emitted, "manage URL leaked into an emitted payload").not.toContain(r.manageUrl);
    for (const path of ["/manage/", "/cancel/", "/reschedule/"]) expect(emitted, `a ${path} link leaked`).not.toContain(path);
    expect(JSON.stringify(analyticsEvents)).not.toContain(EMAIL);
    expect(consoleErrors.join(" ")).not.toContain(EMAIL);
    expect(JSON.stringify(confirmationEmails).includes(raw)).toBe(delivered);
  });
});
describe("BOOK-01 T1 — confirmation surface structure", () => {
  const SRC = readFileSync(join(__dirname, "..", "..", "..", "app/book/[slug]/PublicBookForm.tsx"), "utf8");
  it("renders the management anchor, the copy builder's lines and the portal path on an EXISTING route", () => {
    expect(SRC).toContain("href={confirmation.manageUrl}");
    expect(SRC).toContain("buildBookingConfirmationCopy");
    expect(SRC).toContain("copy.steps.map");
    expect(SRC).toContain("{copy.manageLabel}");
    expect(SRC).toContain("/portal/login?studio=");
  });
  it("branches on the email outcome NOWHERE and no longer hardcodes the unconditional email claims", () => {
    expect(SRC).not.toMatch(/emailStatus\s*(===|!==|\?)/);
    expect(SRC).not.toContain("We sent a confirmation to");
    expect(SRC).not.toContain("The email includes links to cancel or reschedule");
  });
});
describe("BOOK-01 P2-A — a committed booking survives every post-commit failure", () => {
  const intakeUrl = () => (confirmationEmails[0] as { intakeUrl: string | null }).intakeUrl;
  const treatmentTimeLine = () => (confirmationEmails[0] as { treatmentTimeLine: string | null }).treatmentTimeLine;
  const ROWS: Array<[string, Flags, string, string, () => void]> = [
    ["B: intake throws, intake omitted", { intakeThrows: true }, "sent", "intake_threw", () => expect(intakeUrl()).toBeNull()],
    ["C: treatment-time context throws", { showTreatmentTime: true, treatmentTimeThrows: true }, "sent", "treatment_time_threw", () => expect(treatmentTimeLine()).toBeNull()],
    ["D: email construction/send throws", { emailThrows: true }, "failed", "confirmation_email_threw", () => {}],
    ["F: attempt write throws after provider SUCCESS", { attemptWriteThrows: true }, "sent", "email_attempt_write_threw", () => {}],
    ["G: attempt write throws after provider FAILURE", { emailOk: false, attemptWriteThrows: true }, "failed", "email_attempt_write_threw", () => {}],
    ["H: practitioner notification throws", { practitionerNotificationThrows: true }, "sent", "practitioner_notification_threw", () => {}],
    ["H1: formatting the notification text throws", { formatThrows: true }, "sent", "practitioner_notification_threw", () => expect(practitionerNotifications).toHaveLength(0)],
    ["H2: the practitioner EMAIL throws", { notifyPractitioner: true, practitionerEmailThrows: true }, "sent", "practitioner_email_threw", () => expect(practitionerEmails).toHaveLength(1)],
    ["H3: revalidatePath throws", { revalidateThrows: true }, "sent", "revalidate_threw", () => {}],
  ];
  it.each(ROWS)("CASE %s — the booking still settles", async (_label, flags, status, event, check) => {
    Object.assign(scenario, flags);
    const r = await expectSettledSuccess();
    expect(r.confirmationEmailStatus).toBe(status);
    expectSafeEvidence(`public_booking_${event}`);
    check();
  });
  it("CASE I: every row's failure together (bar formatting) — still settles, still no leak", async () => {
    Object.assign(scenario, ...ROWS.map(([, flags]) => flags), { formatThrows: false });
    const r = await expectSettledSuccess();
    expect(r.confirmationEmailStatus).toBe("failed");
    const logs = consoleErrors.join(" ");
    for (const [, , , event] of ROWS) expect(logs, `missing evidence: ${event}`).toContain(`public_booking_${event}`);
    const raw = manageToken(String(r.manageUrl));
    for (const secret of [POISON, raw, r.manageUrl, "/manage/", EMAIL]) expect(logs).not.toContain(secret);
    expect(allEmittedPayloads()).not.toContain(raw);
  });
});
describe("BOOK-01 P2-B — required configuration resolves BEFORE the durability boundary", () => {
  it("CASE J: a missing app origin refuses with NOTHING committed", async () => {
    scenario.originThrows = true;
    const r = await book();
    expectRefusedWithoutManagement(r);
    if (r.ok) throw new Error("unreachable");
    expect(r.error).not.toContain("APPOINTMENT");
    expect(r.error).not.toContain(POISON);
    expect(commits()).toEqual([]);
    const logs = consoleErrors.join(" ");
    expect(logs).toContain("public_booking_app_origin_unresolved");
    expect(logs).toContain("errorClass");
    expect(logs).not.toContain(POISON);
  });
  it("CASE K: the booking command itself refuses — normal failure, no management URL", async () => {
    scenario.commandRefuses = true;
    expectRefusedWithoutManagement(await book());
    expect(commits()).toHaveLength(1);
  });
});
describe("SCH-002 public submit advisory availability failures", () => {
  it.each(["blockouts", "reservations", "window", "defaults"])("still reaches the locked command after %s read failure", async (stage) => {
    scenario.slotError = new Error(`availability_read_failed:${stage}`);
    expect(await book()).toMatchObject({ ok: true, appointmentId: APPT_ID });
    expect(commits()).toEqual([expect.objectContaining({ args: expect.objectContaining({ p_studio_id: STUDIO_ID, p_client_id: null, p_service_id: SERVICE_ID, p_starts_at: START_ISO }) })]);
    expect(consoleErrors.join(" ")).not.toContain(`availability_read_failed:${stage}`);
  });
  it.each([
    ["refusal", { slotError: new Error("availability_read_failed:blockouts"), commandRefuses: true }],
    ["error 23514", { slotError: new Error("availability_read_failed:reservations"), commandError: { code: "23514" } }],
    ["error 42501", { slotError: new Error("availability_read_failed:reservations"), commandError: { code: "42501" } }],
  ] as Array<[string, Flags]>)("preserves the authoritative command %s after an advisory failure", async (_label, flags) => {
    Object.assign(scenario, flags);
    expect(await book()).toMatchObject({ ok: false });
    expect(commits()).toHaveLength(1);
    expect(confirmationEmails).toEqual([]);
  });
  it.each(["blockouts", "window", "reservations"])("returns a sanitized typed refusal for discovery %s failures, never empty slots", async (stage) => {
    scenario.slotError = new Error(`availability_read_failed:${stage}:PRIVATE_SENTINEL`);
    expect(await slots()).toEqual({ ok: false, error: "We couldn't complete your booking. Please try again or contact the studio." });
    expect(consoleErrors.join(" ")).not.toContain("PRIVATE_SENTINEL"); expect(rpcCalls).toEqual([]);
  });
  it.each([new Error("unexpected discovery error"), "availability_read_failed:blockouts"])("does not absorb unrelated/non-Error discovery or submit throws", async (failure) => {
    scenario.slotError = failure;
    await expect(slots()).rejects.toBe(failure);
    await expect(book()).rejects.toBe(failure);
    expect(rpcCalls).toEqual([]);
  });
  it("retains a genuinely empty day as successful empty discovery, and still refuses it at submit without command", async () => {
    scenario.emptySlots = true;
    expect(await slots()).toEqual({ ok: true, slots: [] });
    expect(await book()).toMatchObject({ ok: false });
    expect(rpcCalls).toEqual([]);
  });
});
