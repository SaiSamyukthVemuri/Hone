import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_FALLBACK, LEAKY_PRACTITIONERS, PRACTITIONER_EMAIL, expectNoPractitionerEmail, renderClientConfirmation } from "../../lib/email/practitioner-name-leak-helpers";
const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
const sentEmails: Array<Record<string, unknown>> = [];
const practitionerRow: { display_name: string | null; email: string } = { display_name: "Pract", email: "p@example.test" };
const notifications: Array<Record<string, unknown>> = [];
const emailAttempts: Array<{ appointmentId: string; ok: boolean }> = [];
const smsCalls: Array<Record<string, unknown>> = [];
const defaultScenario = () => ({
  clientLookupError: null as { code?: string; message: string } | null,
  clientRow: {
    name: "Test Client",
    email: "client@example.test",
    phone: "+15555550000",
    sms_consent_at: null,
    sms_opted_out_at: null,
  } as Record<string, unknown> | null,
  studioRow: {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Studio",
    timezone: "UTC",
    send_confirmation_emails: true,
    show_treatment_time_to_clients: false,
  } as Record<string, unknown> | null,
  rpcResult: null as Record<string, unknown> | null,
  rpcError: null as { code?: string; message: string } | null,
  failing: new Set<string>(),
});
const scenario = defaultScenario();
const ORIGINAL = {
  id: "11111111-1111-4111-8111-111111111111",
  studio_id: "22222222-2222-4222-8222-222222222222",
  client_id: "33333333-3333-4333-8333-333333333333",
  practitioner_id: "44444444-4444-4444-8444-444444444444",
  service_id: "55555555-5555-4555-8555-555555555555",
  status: "confirmed",
  starts_at: new Date(Date.now() + 86_400_000).toISOString(),
  duration_minutes: 45,
  cancellation_token_hash: "a".repeat(64),
};
const SUCCESSOR_ID = "66666666-6666-4666-8666-666666666666";
function successRow(overrides: Record<string, unknown> = {}) {
  return {
    result: "success",
    original_appointment_id: ORIGINAL.id,
    new_appointment_id: SUCCESSOR_ID,
    studio_id: ORIGINAL.studio_id,
    client_id: ORIGINAL.client_id,
    service_id: ORIGINAL.service_id,
    practitioner_id: ORIGINAL.practitioner_id,
    original_starts_at: ORIGINAL.starts_at,
    starts_at: new Date(Date.now() + 172_800_000).toISOString(),
    ends_at: new Date(Date.now() + 172_800_000 + 45 * 60_000).toISOString(),
    duration_minutes: 45,
    created_at: new Date().toISOString(),
    policy_acknowledgement_id: null,
    ...overrides,
  };
}
function makeQuery(table: string) {
  const chain = {
    select() {
      return chain;
    },
    eq() {
      return chain;
    },
    is() {
      return chain;
    },
    async maybeSingle() {
      if (table === "appointments") return { data: { ...ORIGINAL }, error: null };
      if (table === "studios") return { data: scenario.studioRow, error: null };
      if (table === "clients") {
        if (scenario.clientLookupError) return { data: null, error: scenario.clientLookupError };
        return { data: scenario.clientRow, error: null };
      }
      if (table === "practitioners") {
        if (scenario.failing.has("practitionerThrows")) throw new Error("practitioner lookup exploded");
        return { data: { ...practitionerRow }, error: null };
      }
      if (table === "services") {
        if (scenario.failing.has("serviceThrows")) throw new Error("service lookup exploded");
        return {
          data: { name: "Svc", default_duration_minutes: 45, pre_care_instructions: null },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    async single() {
      return chain.maybeSingle();
    },
  };
  return chain;
}
const admin = {
  from(table: string) {
    return makeQuery(table);
  },
  async rpc(fn: string, args: Record<string, unknown>) {
    rpcCalls.push({ fn, args });
    if (scenario.rpcError) return { data: null, error: scenario.rpcError };
    return { data: [scenario.rpcResult ?? successRow()], error: null };
  },
};
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => admin,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitTokenRoute: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));
vi.mock("@/lib/booking/appointment-token", () => ({
  generateAppointmentToken: () => "RAW-SUCCESSOR-TOKEN",
  hashAppointmentToken: (t: string) => (t === "RAW-SUCCESSOR-TOKEN" ? "b".repeat(64) : "a".repeat(64)),
}));
vi.mock("@/lib/booking/tokens", () => ({
  verifyCancellationToken: () => ({ ok: false }),
}));
vi.mock("@/lib/booking/tz", async (orig) => {
  const actual = await orig<typeof import("@/lib/booking/tz")>();
  return {
    ...actual,
    localTimeString12h: (...args: Parameters<typeof actual.localTimeString12h>) => {
      if (scenario.failing.has("formatThrows")) throw new Error("format exploded");
      return actual.localTimeString12h(...args);
    },
  };
});
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: (p: Record<string, unknown>) => {
    if (scenario.failing.has("notificationThrows")) throw new Error("notification exploded");
    notifications.push(p);
  },
}));
vi.mock("@/lib/app-origin", () => ({
  getRequiredAppOrigin: () => {
    if (scenario.failing.has("originThrows")) throw new Error("origin exploded");
    return "https://hone.test";
  },
}));
vi.mock("@/lib/intake/queries", () => ({
  ensureIntakeForClient: async () => {
    if (scenario.failing.has("intakeThrows")) throw new Error("intake exploded");
    return null;
  },
}));
vi.mock("@/lib/treatment-time/queries", () => ({
  buildTreatmentTimeLine: () => null,
  getTreatmentTimeContextForEmail: async () => {
    if (scenario.failing.has("treatmentTimeThrows")) throw new Error("treatment time exploded");
    return null;
  },
}));
vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: async (p: Record<string, unknown>) => {
    if (scenario.failing.has("emailThrows")) throw new Error("email exploded");
    sentEmails.push(p);
    return scenario.failing.has("emailFailsNormally")
      ? { ok: false, error: "provider down", retryable: true }
      : { ok: true };
  },
  recordEmailAttempt: async (_a: unknown, id: string, _t: string, ok: boolean) => {
    if (scenario.failing.has("emailAttemptThrows")) throw new Error("attempt write exploded");
    emailAttempts.push({ appointmentId: id, ok });
  },
  logEmailFailure: () => {},
}));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: async (p: Record<string, unknown>) => {
    if (scenario.failing.has("smsThrows")) throw new Error("sms exploded");
    smsCalls.push(p);
  },
}));
const { rescheduleAppointmentViaTokenAction } = await import(
  "@/app/reschedule/[token]/actions"
);
function run() {
  const fd = new FormData();
  fd.set("token", "raw-url-token");
  fd.set("starts_at", new Date(Date.now() + 172_800_000).toISOString());
  return rescheduleAppointmentViaTokenAction(fd);
}
const MANAGE_URL = "https://hone.test/manage/RAW-SUCCESSOR-TOKEN";
const LINK_REFUSAL = "This reschedule link can't be used right now.";
beforeEach(() => {
  for (const seen of [rpcCalls, sentEmails, notifications, emailAttempts, smsCalls]) seen.length = 0;
  Object.assign(practitionerRow, { display_name: "Pract", email: "p@example.test" });
  Object.assign(scenario, defaultScenario());
});
describe("0171 — the reschedule does not commit without a deliverable credential", () => {
  it.each([
    ["the client lookup errors", (): void => { scenario.clientLookupError = { code: "57014", message: "canceling statement" }; }],
    ["the client row is missing", (): void => { scenario.clientRow = null; }],
    ["the client email is null", (): void => { scenario.clientRow = { ...scenario.clientRow, email: null }; }],
    ["the client email is empty", (): void => { scenario.clientRow = { ...scenario.clientRow, email: "" }; }],
    ["the client email is whitespace-only", (): void => { scenario.clientRow = { ...scenario.clientRow, email: "   " }; }],
    ["the app origin cannot be resolved", (): void => { scenario.failing.add("originThrows"); }],
  ])("REFUSES before the command, and before any side effect, when %s", async (_label, arrange) => {
    arrange();
    const r = await run();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(LINK_REFUSAL);
    expect(rpcCalls).toHaveLength(0);
    expect(sentEmails).toHaveLength(0);
    expect(notifications).toHaveLength(0);
    expect(smsCalls).toHaveLength(0);
  });
  it("commits with the successor token's HASH only, and every management link carries the NEW raw token", async () => {
    const r = await run();
    expect(r.ok).toBe(true);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe("reschedule_appointment_v2");
    expect(rpcCalls[0].args.p_new_cancellation_token_hash).toBe("b".repeat(64));
    expect(JSON.stringify(rpcCalls[0].args)).not.toContain("RAW-SUCCESSOR-TOKEN");
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].cancellationUrl).toBe("https://hone.test/cancel/RAW-SUCCESSOR-TOKEN");
    expect(sentEmails[0].rescheduleUrl).toBe("https://hone.test/reschedule/RAW-SUCCESSOR-TOKEN");
    expect(sentEmails[0].practitionerDisplayName).toBe("Pract");
    if (!r.ok) return;
    expect(r.confirmationEmailStatus).toBe("sent");
    expect(r.manageUrl).toBe(MANAGE_URL);
  });
});
const POST_COMMIT_FAILURES: Array<[string, string, "sent" | "failed", string | null, unknown]> = [
  ["practitioner metadata lookup throws (studio-name fallback)", "practitionerThrows", "sent", "practitionerDisplayName", "Studio"],
  ["service metadata lookup throws (null service)", "serviceThrows", "sent", "service", null],
  ["practitioner notification throws synchronously", "notificationThrows", "sent", null, null],
  ["a date/timezone formatting failure while the notification text is made", "formatThrows", "sent", null, null],
  ["intake helper throws (no intake link)", "intakeThrows", "sent", "intakeUrl", null],
  ["treatment-time helper throws", "treatmentTimeThrows", "sent", null, null],
  ["confirmation email helper throws", "emailThrows", "failed", null, null],
  ["provider returns a normal failure", "emailFailsNormally", "failed", null, null],
  ["email-attempt recording throws", "emailAttemptThrows", "sent", null, null],
  ["SMS helper throws despite its never-throw contract", "smsThrows", "sent", null, null],
];
describe("0171 — once committed, no post-commit failure may report failure or suppress the confirmation", () => {
  it.each(POST_COMMIT_FAILURES)("still returns success, once, with a management path, when the %s", async (_label, flag, status, field, value) => {
    scenario.failing.add(flag);
    const r = await run();
    expect(rpcCalls).toHaveLength(1);
    expect(sentEmails).toHaveLength(flag === "emailThrows" ? 0 : 1);
    if (field) expect(sentEmails[0][field]).toBe(value);
    expect(smsCalls).toHaveLength(flag === "smsThrows" ? 0 : 1);
    if (flag === "emailFailsNormally") expect(emailAttempts).toEqual([{ appointmentId: SUCCESSOR_ID, ok: false }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.newAppointmentId).toBe(SUCCESSOR_ID);
    expect(r.confirmationEmailStatus).toBe(status);
    expect(r.manageUrl).toBe(MANAGE_URL);
  });
  it("confirmation emails DISABLED: no email call, status 'disabled', URL returned and SMS still attempted", async () => {
    scenario.studioRow = { ...scenario.studioRow, send_confirmation_emails: false };
    const r = await run();
    expect(r.ok).toBe(true);
    expect(rpcCalls).toHaveLength(1);
    expect(sentEmails).toHaveLength(0);
    expect(emailAttempts).toHaveLength(0);
    expect(smsCalls).toHaveLength(1);
    expect(smsCalls[0].manageUrl).toBe(MANAGE_URL);
    if (!r.ok) return;
    expect(r.confirmationEmailStatus).toBe("disabled");
    expect(r.manageUrl).toBe(MANAGE_URL);
  });
});
describe("0171 — malformed command success rows", () => {
  it.each([
    [{ new_appointment_id: null }, false],
    [{ studio_id: null }, true],
    [{ client_id: null }, true],
    [{ starts_at: null }, true],
    [{ ends_at: null }, true],
    [{ created_at: null }, true],
    [{ original_starts_at: null }, true],
    [{ duration_minutes: 0 }, true],
  ])("does not build downstream state from the malformed success row %j", async (overrides, ok) => {
    scenario.rpcResult = successRow(overrides);
    const r = await run();
    expect(r.ok).toBe(ok);
    expect(sentEmails).toHaveLength(0);
  });
  it("accepts null service_id and null practitioner_id as legitimate", async () => {
    scenario.rpcResult = successRow({ service_id: null, practitioner_id: null });
    const r = await run();
    expect(r.ok).toBe(true);
    expect(sentEmails).toHaveLength(1);
    expect(notifications[0].practitionerId).toBeNull();
  });
});
describe("0171 — refusal codes still map before any side effect", () => {
  it.each([
    ["", LINK_REFUSAL],
    ["unknown_command_result", LINK_REFUSAL],
    ["appointment_not_found", LINK_REFUSAL],
    ["appointment_not_reschedulable", LINK_REFUSAL],
    ["same_time", null],
    ["policy_changed", null],
    ["policy_ack_required", null],
    ["payment_state_requires_studio", null],
    ["practitioner_unavailable", null],
    ["not_a_public_slot", null],
    ["time_unavailable", null],
  ])("%s produces no side effects", async (code, exactCopy) => {
    scenario.rpcResult = { result: code };
    const r = await run();
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe("reschedule_appointment_v2");
    expect(emailAttempts).toHaveLength(0);
    expect(r.ok).toBe(false);
    if (!r.ok && exactCopy) expect(r.error).toBe(exactCopy);
    if (!r.ok) expect(r.error).not.toMatch(/postgres|sqlstate|constraint|relation/i);
    expect(sentEmails).toHaveLength(0);
    expect(notifications).toHaveLength(0);
    expect(smsCalls).toHaveLength(0);
  });
});
describe("0171 — the raw token never reaches a log", () => {
  it("no logged line contains the raw successor token, in any failure mode", async () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => {
      logged.push(args.map(String).join(" "));
    });
    try {
      for (const [, flag] of POST_COMMIT_FAILURES) {
        Object.assign(scenario, defaultScenario());
        scenario.failing.add(flag);
        await run();
      }
    } finally {
      spy.mockRestore();
    }
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      expect(line).not.toContain("RAW-SUCCESSOR-TOKEN");
      expect(line).not.toContain("/manage/");
      expect(line).not.toContain("exploded");
    }
  });
});
describe("HON-48 reschedule: the client confirmation never names the practitioner by email", () => {
  it.each(LEAKY_PRACTITIONERS)("display name %s", async (_label, displayName) => {
    practitionerRow.display_name = displayName;
    practitionerRow.email = PRACTITIONER_EMAIL;
    const r = await run();
    expect(r.ok).toBe(true);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].practitionerDisplayName).toBe(CLIENT_FALLBACK);
    expectNoPractitionerEmail(renderClientConfirmation(sentEmails[0].practitionerDisplayName as string));
  });
});
