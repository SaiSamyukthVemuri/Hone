import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureConsole, expectMinimumNecessary } from "../sms/helpers/log-capture";
const PHONE = "+1 555 010 0199";
const EMAIL = "leak.probe@example.test";
const HOSTILE = `Invalid \`to\` field: ${EMAIL} / ${PHONE} https://provider.example.test/r/${EMAIL}`;
type SendReply = { data: { id?: string } | null; error: { statusCode?: number; name?: string; message?: string } | null } | undefined;
const transport = vi.hoisted(() => ({ send: (async () => undefined) as (payload: unknown) => Promise<unknown> }));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <noreply@hone.test>",
  getResendTransport: () => ({ emails: { send: (payload: unknown) => transport.send(payload) } }),
}));
import * as sendModule from "@/lib/email/send-appointment";
import { logEmailFailure, sendEmailSafely } from "@/lib/email/send-appointment";
const BASE = { subject: "s", html: "<p>h</p>", text: "t" };
function reply(r: SendReply) {
  transport.send = async () => r;
}
function expectClean(value: unknown) {
  const text = JSON.stringify(value);
  expect(text).not.toContain(EMAIL);
  expect(text).not.toContain("leak.probe");
  expect(text.replace(/\D/g, "")).not.toContain("5550100199");
  expect(text).not.toMatch(/https?:\/\//);
}
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});
const CASES: ReadonlyArray<readonly [string, () => void, string, boolean, string]> = [
  ["a provider refusal (422 validation_error) quoting the recipient", () => reply({ data: null, error: { statusCode: 422, name: "validation_error", message: HOSTILE } }), "provider_rejected", false, EMAIL],
  ["a provider outage (503) quoting the recipient", () => reply({ data: null, error: { statusCode: 503, name: "internal_server_error", message: HOSTILE } }), "provider_unavailable", true, EMAIL],
  ["rate limiting (429) quoting the recipient", () => reply({ data: null, error: { statusCode: 429, name: "rate_limit_exceeded", message: HOSTILE } }), "provider_unavailable", true, EMAIL],
  ["an unfamiliar error envelope whose only text is the recipient", () => reply({ data: null, error: { name: HOSTILE, message: HOSTILE } }), "unknown", true, EMAIL],
  ["a thrown transport error quoting the request", () => { transport.send = async () => { throw new Error(`connect ECONNRESET while sending to ${EMAIL} ${PHONE}`); }; }, "unknown", true, EMAIL],
  ["an empty provider reply", () => reply(undefined), "unknown", true, EMAIL],
  ["a phone number typed into the email field (no '@')", () => reply({ data: { id: "never" }, error: null }), "invalid_recipient", false, PHONE],
];
describe("MSG-LOG-RAW-ERROR: sendEmailSafely never returns the destination or the provider's text", () => {
  it.each(CASES)("%s", async (_name, arrange, category, retryable, to) => {
    arrange();
    const result = await sendEmailSafely({ ...BASE, to });
    expect(result).toEqual({ ok: false, error: category, retryable });
    expectClean(result);
  });
  it("every category is in the closed set", async () => {
    const closed: readonly string[] = sendModule.EMAIL_SEND_FAILURES;
    expect([...closed].sort()).toEqual(
      ["invalid_recipient", "no_recipient", "not_configured", "provider_rejected", "provider_unavailable", "timeout", "unknown"],
    );
    for (const [, arrange, category] of CASES) {
      arrange();
      expect(closed).toContain(category);
    }
  });
  it("an empty recipient is no_recipient, without calling the provider", async () => {
    const send = vi.fn(async () => ({ data: { id: "x" }, error: null }));
    transport.send = send;
    expect(await sendEmailSafely({ ...BASE, to: "" })).toEqual({ ok: false, error: "no_recipient", retryable: false });
    expect(send).not.toHaveBeenCalled();
  });
});
describe("MSG-LOG-RAW-ERROR: no log line carries them, including the caller's", () => {
  it.each(CASES)("%s", async (_name, arrange, _category, _retryable, to) => {
    vi.restoreAllMocks();
    const log = captureConsole();
    arrange();
    const result = await sendEmailSafely({ ...BASE, to });
    if (result.ok) throw new Error("expected a failure");
    logEmailFailure({ appointmentId: "appointment-ref", emailType: "confirmation", error: result.error, retryable: result.retryable, attemptNumber: 1 });
    console.error(JSON.stringify({ event: "caller_email_send_failed", retryable: result.retryable, error: result.error }));
    const text = log.text();
    expect(text).toContain("caller_email_send_failed");
    expectMinimumNecessary(text, { phones: [PHONE], secrets: [EMAIL] });
    expect(text).not.toContain("leak.probe");
  });
});

describe("timed reminder receipts only", () => {
  it.each([
    [429, "rate_limit_exceeded", "provider_unavailable", true],
    [422, "validation_error", "provider_rejected", false],
    [401, "restricted_api_key", "provider_rejected", false],
    [429, "daily_quota_exceeded", "provider_unavailable", true],
  ] as const)("releases a definitive %i %s refusal without the provider message", async (statusCode, name, error, retryable) => {
    const send = vi.fn(async () => ({ data: null, error: { statusCode, name, message: HOSTILE } }));
    transport.send = send;
    const result = await sendEmailSafely({ ...BASE, to: EMAIL, timedReminder: true });
    expect(result).toEqual({ ok: false, error, retryable, definiteReminderRefusal: true });
    expectClean(result);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["unreadable 429", { data: null, error: { statusCode: 429, name: "application_error" } }],
    ["unconfirmed rate limit", { data: null, error: { name: "rate_limit_exceeded" } }],
    ["mismatched rate limit", { data: null, error: { statusCode: 503, name: "rate_limit_exceeded" } }],
    ["conflicting ID", { data: { id: "receipt" }, error: { statusCode: 429, name: "rate_limit_exceeded" } }],
    ["conflicting request", { data: null, error: { statusCode: 409, name: "concurrent_idempotent_requests" } }],
    ["missing receipt", { data: {}, error: null }],
  ] as const)("holds %s without asserting it was refused or accepted", async (_label, envelope) => {
    reply(envelope);
    const result = await sendEmailSafely({ ...BASE, to: EMAIL, timedReminder: true });
    expect(result).toMatchObject({ ok: false, retryable: false });
    expect(result).not.toHaveProperty("definiteReminderRefusal");
    expectClean(result);
  });

  it("recognizes a valid positive receipt", async () => {
    reply({ data: { id: "receipt_1" }, error: null });
    expect(await sendEmailSafely({ ...BASE, to: EMAIL, timedReminder: true })).toEqual({ ok: true, messageId: "receipt_1" });
  });
});
