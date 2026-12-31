import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";
import { SMS_RETRY_DELAY_MS } from "@/lib/waitlist/delivery/retry";
import { withNoProviderStop } from "@/tests/lib/sms/helpers/twilio-stop-read";
import { invitationExpiryLabel } from "@/lib/waitlist/delivery/policy";
import type { WaitlistTextChoice } from "@/lib/sms/waitlist-reconsent-store";
import { pagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
import { permissionRpc, TEST_STUDIO_SENDER, withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";
const alerts: Array<Record<string, unknown>> = [];
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: (input: Record<string, unknown>) => {
    alerts.push(input);
    return Promise.resolve();
  },
}));
const ROW = "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10";
const SID = `SM${"5e".repeat(16)}`;
const TOKEN = "t".repeat(43);
const URL_ = `https://hone.care/invitation/${TOKEN}`;
const EXPIRES = "2026-10-09T17:00:00.000Z";
const NOON_TORONTO = "2026-10-08T16:00:00.000Z";
type Claim = Record<string, unknown>;
const target = (over: Claim = {}): Claim => ({
  result: "claimed",
  message_id: ROW,
  phone: "(604) 555-0199",
  sms_consent_at: "2026-09-01T00:00:00Z",
  sms_opted_out_at: null,
  mobile_verified_at: "2026-09-01T00:05:00Z",
  expires_at: EXPIRES,
  ...over,
});
type Candidate = { id: string; studio_id: string; phone: string | null; sms_opted_out_at: string | null };
type Read = { data: unknown; error: unknown };
const answerForEntry = (phone = "+16045550199", entryId = "entry-1") => ({
  data: [{ entry_id: entryId, phone, sms_consent: true }], error: null,
});
const h: {
  entry?: Read;
  choice?: Read;
  agreement?: Read;
  facts?: Read;
  evidenceCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  claim: { data: unknown; error: unknown };
  settle: "ok" | "hang";
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
  optedOutClients: Candidate[];
  prospectCandidates: Candidate[];
  lookupFails: boolean;
  keywords: Array<{ sender: string | null; last_stop_at: string | null; last_start_at: string | null }>;
} = {
  evidenceCalls: [],
  claim: { data: [target()], error: null },
  settle: "ok",
  rpcs: [],
  optedOutClients: [],
  prospectCandidates: [],
  lookupFails: false,
  keywords: [],
};
function admin(onPermissionRead?: () => void): SupabaseClient {
  const clients = pagedSource(() => h.optedOutClients, { fail: () => h.lookupFails });
  const prospects = pagedSource(() => h.prospectCandidates);
  return {
    from(table: string) {
      if (table !== "clients") throw new Error(`unexpected table ${table}`);
      return clients.query();
    },
    rpc(fn: string, args: Record<string, unknown>) {
      if (fn.startsWith("waitlist_sms_")) h.evidenceCalls.push({ fn, args });
      if (fn === "waitlist_sms_reconsent_entry" && h.entry) return Promise.resolve(h.entry);
      if (fn === "waitlist_sms_reconsent_state" && h.choice) return Promise.resolve(h.choice);
      if (fn === "waitlist_sms_texts_agreement_sender" && h.agreement) return Promise.resolve(h.agreement);
      if (fn === "sms_send_permission_facts" && h.facts) return Promise.resolve(h.facts);
      const permission = permissionRpc(fn, args);
      if (permission && fn === "sms_send_permission_facts") {
        onPermissionRead?.();
        return Promise.resolve({ data: { ...(permission.data as object), keywords: withRowStampFacts(h.keywords, args.p_row_stop_at) }, error: null }) as never;
      }
      if (permission) return Promise.resolve(permission) as never;
      h.rpcs.push({ fn, args });
      if (fn === "claim_waitlist_invitation_sms") return Promise.resolve(h.claim);
      if (fn === "settle_sms_message") {
        return h.settle === "hang"
          ? new Promise(() => undefined)
          : Promise.resolve({ data: "settled", error: null });
      }
      if (fn === "waitlist_prospect_suppression_candidates") return prospects.query();
      return Promise.resolve({ data: null, error: { message: `unexpected ${fn}` } });
    },
  } as unknown as SupabaseClient;
}
const sleeps: number[] = [];
const send = (timezone: string | null = "America/Toronto") =>
  sendWaitlistInvitationSms({
    admin: admin(),
    studio: { id: "studio-1", name: "Maple", timezone },
    invitationId: "inv-1",
    invitationUrl: URL_,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
const ENV_KEYS = ["VERCEL_ENV", "SMS_PHONE_HASH_KEYS", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_WEBHOOK_BASE_URL"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let fetchMock: ReturnType<typeof vi.fn>;
let logs: string[] = [];
const answer = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.VERCEL_ENV;
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+15550001111";
  process.env.TWILIO_WEBHOOK_BASE_URL = "https://hone.care";
  h.claim = { data: [target()], error: null };
  h.settle = "ok";
  h.rpcs = [];
  h.evidenceCalls = [];
  delete h.entry;
  delete h.choice;
  delete h.agreement;
  delete h.facts;
  h.optedOutClients = [];
  h.prospectCandidates = [];
  h.lookupFails = false;
  h.keywords = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOON_TORONTO));
  sleeps.length = 0;
  alerts.length = 0;
  logs = [];
  fetchMock = vi.fn(() => answer(201, { sid: SID }));
  vi.stubGlobal("fetch", withNoProviderStop(fetchMock as never));
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
const settled = () => h.rpcs.filter((c) => c.fn === "settle_sms_message").map((c) => c.args);
const form = (i = 0) => new URLSearchParams(String(fetchMock.mock.calls[i]![1]!.body));
describe("an eligible prospect is texted once, with the secure link and the email's deadline", () => {
  it("sends one SMS and records it accepted", async () => {
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = form().get("Body")!;
    expect(body).toContain("Maple");
    expect(body).toContain(URL_);
    expect(body).toContain(invitationExpiryLabel(new Date(EXPIRES), "America/Toronto"));
    expect(body).toMatch(/STOP/);
    expect(form().get("To")).toBe("+16045550199");
    expect(form().get("StatusCallback")).toBe(`https://hone.care/api/twilio/message-status?m=${ROW}`);
    expect(form().get("MessagingServiceSid")).toBe(TEST_STUDIO_SENDER.messaging_service_sid);
    expect(form().get("From")).toBe(TEST_STUDIO_SENDER.phone_number);
    expect(settled()).toEqual([
      expect.objectContaining({ p_message_id: ROW, p_outcome: "accepted", p_provider_message_sid: SID }),
    ]);
  });
  it("claims for exactly this studio and invitation", async () => {
    await send();
    expect(h.rpcs[0]).toEqual({
      fn: "claim_waitlist_invitation_sms",
      args: { p_studio_id: "studio-1", p_invitation_id: "inv-1" },
    });
  });
});
describe("duplicates, the studio switch and liveness are the DATABASE's answer", () => {
  for (const result of ["already_claimed", "studio_disabled", "not_live", "not_found"]) {
    it(`${result} -> no text, nothing settled`, async () => {
      h.claim = { data: [{ result }], error: null };
      expect(await send()).toEqual({ state: "not_claimed", reason: result });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(settled()).toEqual([]);
    });
  }
  it("a claim that cannot be reached fails CLOSED: no text", async () => {
    h.claim = { data: null, error: { message: "function does not exist" } };
    expect(await send()).toEqual({ state: "not_claimed", reason: "unavailable" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
describe("eligibility is prospectMayReceiveSms's, and every 'no' is recorded with its reason", () => {
  for (const [label, over, reason] of [
    ["STOP wins over consent and verification", { sms_opted_out_at: "2026-09-03T00:00:00Z" }, "opted_out"],
    ["no consent", { sms_consent_at: null }, "no_consent"],
    ["an unusable phone", { phone: "12345" }, "invalid_phone"],
    ["no phone at all", { phone: null, mobile_verified_at: null }, "invalid_phone"],
  ] as const) {
    it(`${label} -> skipped (${reason})`, async () => {
      h.claim = { data: [target(over)], error: null };
      expect(await send()).toEqual({ state: "skipped", reason });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: reason })]);
    });
  }
  it("a preview deployment is fenced and recorded as such", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") });
    expect(await send()).toEqual({ state: "skipped", reason: "non_production_deployment" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("VERIFICATION IS OPTIONAL: an unverified number with recorded consent is texted", async () => {
    h.claim = { data: [target({ mobile_verified_at: null })], error: null };
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "accepted", p_provider_message_sid: SID })]);
  });
  it("CONSENT BINDING: the text goes only to the number the claim read beside the consent", async () => {
    h.claim = { data: [target({ phone: "(604) 555-0142", mobile_verified_at: null })], error: null };
    h.entry = answerForEntry("+16045550142");
    await send();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(form().get("To")).toBe("+16045550142");
    expect(form().get("Body")).not.toMatch(/555/);
  });
  it("THE PRODUCTION FENCE: an eligible, unverified prospect on a preview is never texted", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") });
    h.claim = { data: [target({ mobile_verified_at: null })], error: null };
    expect(await send()).toEqual({ state: "skipped", reason: "non_production_deployment" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(settled()).toEqual([
      expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "non_production_deployment" }),
    ]);
  });
  it("NO mobile_unverified skip is produced any more", async () => {
    for (const over of [{ mobile_verified_at: null }, {}]) {
      h.claim = { data: [target(over)], error: null };
      expect(await send()).toEqual({ state: "accepted" });
    }
    expect(settled().map((a) => a.p_skip_reason)).not.toContain("mobile_unverified");
  });
});
describe("provider failures", () => {
  it("a definite refusal is recorded with its code and not retried", async () => {
    fetchMock.mockImplementationOnce(() => answer(400, { code: 21211 }));
    expect(await send()).toEqual({ state: "refused" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "refused", p_provider_error_code: 21211 })]);
  });
  it("rate-limited (definitely not sent) is tried ONCE more after a short gap", async () => {
    fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 }));
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([SMS_RETRY_DELAY_MS]);
    expect(settled()).toHaveLength(1);
  });
  it("a connection that never opened is tried once more, then recorded refused", async () => {
    const unreachable = () =>
      Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
    fetchMock.mockImplementationOnce(unreachable).mockImplementationOnce(unreachable);
    expect(await send()).toEqual({ state: "refused" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("an AMBIGUOUS answer is never retried: it may already have reached the prospect", async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
    );
    expect(await send()).toEqual({ state: "unknown" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "unknown" })]);
  });
});
describe("a versioned yes still requires the latest preference after the STOP check", () => {
  for (const attempt of [1, 2]) {
    it.each([
      ["email only", () => { h.agreement = { data: "email_only", error: null }; }, "no_consent"],
      ["denied", () => { h.agreement = { data: null, error: { code: "42501" } }; }, "suppression_check_failed"],
      ["incomplete", () => { h.choice = { data: { email_only: false, paused: false }, error: null }; }, "suppression_check_failed"],
    ] as const)(`%s during suppression prevents attempt ${attempt}`, async (_label, change, reason) => {
      if (attempt === 2) fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 }));
      let checks = 0;
      const result = await sendWaitlistInvitationSms({
        admin: admin(), studio: { id: "studio-1", name: "Maple", timezone: "America/Toronto" },
        invitationId: "inv-1", invitationUrl: URL_, sleep: async () => undefined,
        phoneSuppression: async () => {
          if (++checks === attempt) change();
          return { ok: true, suppressed: false };
        },
      });
      expect(checks).toBe(attempt);
      expect(result).toEqual({ state: "skipped", reason });
      expect(fetchMock).toHaveBeenCalledTimes(attempt - 1);
      expect(settled()).toEqual([expect.objectContaining({ p_message_id: ROW, p_outcome: "skipped", p_skip_reason: reason })]);
    });
  }
});
describe("permission is read again before the one retry", () => {
  const sendWithWait = (onWait: () => void, textChoice?: () => Promise<WaitlistTextChoice>) =>
    sendWaitlistInvitationSms({
      admin: admin(),
      studio: { id: "studio-1", name: "Maple", timezone: "America/Toronto" },
      invitationId: "inv-1",
      invitationUrl: URL_,
      sleep: async () => onWait(),
      ...(textChoice ? { textChoice } : {}),
    });
  const rateLimitedOnce = () => fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 }));
  const expectNoSecondTry = (reason: string) => {
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(settled()).toEqual([expect.objectContaining({ p_message_id: ROW, p_outcome: "skipped", p_skip_reason: reason })]);
    expect(alerts).toEqual([]);
  };
  it("a STOP that arrives during the wait: no second provider call, recorded skipped (opted_out)", async () => {
    rateLimitedOnce();
    const r = await sendWithWait(() => {
      h.keywords = [{ sender: TEST_STUDIO_SENDER.phone_number, last_stop_at: "2026-10-08T16:00:00.500Z", last_start_at: null }];
    });
    expect(r).toEqual({ state: "skipped", reason: "opted_out" });
    expectNoSecondTry("opted_out");
  });
  it("an email-only choice made during the wait: no second provider call, recorded skipped (no_consent)", async () => {
    rateLimitedOnce();
    let emailOnly = false;
    const r = await sendWithWait(() => { emailOnly = true; }, async () => ({ ok: true, emailOnly }));
    expect(r).toEqual({ state: "skipped", reason: "no_consent" });
    expectNoSecondTry("no_consent");
  });
  it("a STOP check that cannot be read after the wait fails closed", async () => {
    rateLimitedOnce();
    const r = await sendWithWait(() => { h.lookupFails = true; });
    expect(r).toEqual({ state: "skipped", reason: "suppression_check_failed" });
    expectNoSecondTry("suppression_check_failed");
  });
});
describe("a text that did not go raises ONE ops alert; every other outcome raises none", () => {
  it("refused: one sms_send_failed warning with the provider code and no secret", async () => {
    fetchMock.mockImplementationOnce(() => answer(400, { code: 21211 }));
    await send();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      severity: "warning",
      event: "sms_send_failed",
      studioId: "studio-1",
      safeDetails: { purpose: "waitlist_invitation", sms_message_id: ROW, outcome: "refused", provider_error_code: 21211 },
    });
    const text = JSON.stringify(alerts[0]);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toMatch(/6045550199|\/invitation\//);
  });
  it("an answer that was lost: one warning with outcome unknown", async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
    );
    await send();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ safeDetails: { outcome: "unknown", error: "twilio_timeout" } });
  });
  it("rate-limited twice (the one retry spent): one warning", async () => {
    fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 })).mockImplementationOnce(() => answer(429, { code: 20429 }));
    expect(await send()).toEqual({ state: "refused" });
    expect(alerts).toHaveLength(1);
  });
  for (const [label, providerAnswer, outcome] of [
    ["refused", () => answer(400, { code: 21211 }), "refused"],
    ["lost", () => Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })), "unknown"],
  ] as const) {
    it(`${label}: the alert is raised even when the ledger settle never answers`, async () => {
      h.settle = "hang";
      fetchMock.mockImplementationOnce(providerAnswer);
      void send();
      await vi.waitFor(() => expect(settled()).toHaveLength(1));
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ event: "sms_send_failed", safeDetails: { outcome } });
    });
  }
  it("accepted, skipped and unclaimed raise nothing", async () => {
    await send();
    h.claim = { data: [target({ mobile_verified_at: null })], error: null };
    await send();
    h.claim = { data: [{ result: "studio_disabled" }], error: null };
    await send();
    expect(alerts).toEqual([]);
  });
});
describe("no secret reaches a log", () => {
  it("the token, the link and the phone appear in no log line, on any path", async () => {
    await send();
    h.claim = { data: [target({ sms_opted_out_at: "2026-09-03T00:00:00Z" })], error: null };
    await send();
    fetchMock.mockImplementationOnce(() => answer(400, { code: 21211, message: `bad To ${URL_}` }));
    h.claim = { data: [target()], error: null };
    await send();
    const all = logs.join("\n");
    expect(all).toContain("waitlist_invitation_sms");
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain("/invitation/");
    expect(all).not.toMatch(/6045550199|604\) 555/);
  });
});
describe("STOP is phone-wide and wins over any recorded consent (0208)", () => {
  const STOPPED_AT = "2026-09-20T10:00:00Z";
  it("a STOP on a CLIENT row in another studio, in another format, blocks the text", async () => {
    h.optedOutClients = [
      { id: "client-x", studio_id: "studio-other", phone: "+16045550199", sms_opted_out_at: STOPPED_AT },
    ];
    expect(await send()).toEqual({ state: "skipped", reason: "opted_out" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(settled()).toEqual([
      expect.objectContaining({ p_message_id: ROW, p_outcome: "skipped", p_skip_reason: "opted_out" }),
    ]);
    expect(alerts).toHaveLength(0);
  });
  it("a STOP on another PROSPECT row with the same number blocks the text", async () => {
    h.prospectCandidates = [
      { id: "entry-old", studio_id: "studio-1", phone: "604-555-0199", sms_opted_out_at: STOPPED_AT },
      { id: "entry-new", studio_id: "studio-1", phone: "604-555-0199", sms_opted_out_at: null },
    ];
    expect(await send()).toEqual({ state: "skipped", reason: "opted_out" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("an opt-out on a DIFFERENT number does not block the text", async () => {
    h.optedOutClients = [
      { id: "client-y", studio_id: "studio-1", phone: "604-555-0100", sms_opted_out_at: STOPPED_AT },
    ];
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("an unreadable STOP check fails CLOSED and says so", async () => {
    h.lookupFails = true;
    expect(await send()).toEqual({ state: "skipped", reason: "suppression_check_failed" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(settled()).toEqual([
      expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "suppression_check_failed" }),
    ]);
  });
  it("the row's own stamp, with no ledger STOP to explain it, still blocks the text", async () => {
    h.claim = { data: [target({ sms_opted_out_at: STOPPED_AT })], error: null };
    expect(await send()).toEqual({ state: "skipped", reason: "opted_out" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
describe("owner decision, 11 Dec 2026: the invitation follows the per-number STOP and START", () => {
  const STOPPED_AT = "2026-09-20T10:00:00.000Z";
  const OTHER_STUDIO_NUMBER = "+15550009999";
  it("a STOP to another studio's number, which stamped this entry, does not block this studio's text", async () => {
    h.claim = { data: [target({ sms_opted_out_at: STOPPED_AT })], error: null };
    h.keywords = [{ sender: OTHER_STUDIO_NUMBER, last_stop_at: STOPPED_AT, last_start_at: null }];
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("a STOP to this studio's own number blocks it; a later START to that number restores it", async () => {
    h.claim = { data: [target({ sms_opted_out_at: STOPPED_AT })], error: null };
    h.keywords = [{ sender: TEST_STUDIO_SENDER.phone_number, last_stop_at: STOPPED_AT, last_start_at: null }];
    expect(await send()).toEqual({ state: "skipped", reason: "opted_out" });
    expect(fetchMock).not.toHaveBeenCalled();
    h.keywords = [{ sender: TEST_STUDIO_SENDER.phone_number, last_stop_at: STOPPED_AT, last_start_at: "2026-09-21T10:00:00.000Z" }];
    expect(await send()).toEqual({ state: "accepted" });
  });
  it("a START to another number does not lift a STOP to this studio's number", async () => {
    h.claim = { data: [target({ sms_opted_out_at: STOPPED_AT })], error: null };
    h.keywords = [
      { sender: TEST_STUDIO_SENDER.phone_number, last_stop_at: STOPPED_AT, last_start_at: null },
      { sender: OTHER_STUDIO_NUMBER, last_stop_at: null, last_start_at: "2026-09-21T10:00:00.000Z" },
    ];
    expect(await send()).toEqual({ state: "skipped", reason: "opted_out" });
  });
});
describe("personal waitlist agreement is required even if staff entered the phone", () => {
  it("the claim returns personal consent with no STOP, so the invitation is sent once", async () => {
    h.claim = { data: [target({ mobile_verified_at: null })], error: null };
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("when the claim masks a staff attestation the invitation stays email-only", async () => {
    h.claim = { data: [target({ sms_consent_at: null, mobile_verified_at: null })], error: null };
    expect(await send()).toEqual({ state: "skipped", reason: "no_consent" });
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "no_consent" })]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("no consent on record: no text, whatever the phone", async () => {
    h.claim = { data: [target({ sms_consent_at: null })], error: null };
    expect(await send()).toEqual({ state: "skipped", reason: "no_consent" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
describe("a staff note can be followed by the client's own waitlist choice", () => {
  const sender = TEST_STUDIO_SENDER.phone_number;
  const stopped = { sender, last_stop_at: "2026-10-05T00:00:00Z", last_start_at: null };
  beforeEach(() => {
    // 0410 masks the staff timestamp on the claim. 0428 can still identify a prior record for this entry.
    h.claim = { data: [target({ sms_consent_at: null, mobile_verified_at: null })], error: null };
    h.entry = answerForEntry();
    h.agreement = { data: sender, error: null };
  });

  it("uses the current entry and its latest SMS code agreement for exactly this studio and sender", async () => {
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect([form().get("From"), form().get("To")]).toEqual([sender, "+16045550199"]);
    expect(h.evidenceCalls).toContainEqual({ fn: "waitlist_sms_reconsent_entry", args: {
      p_studio_id: "studio-1", p_invitation_id: "inv-1", p_entry_id: null,
    } });
    expect(h.evidenceCalls).toContainEqual({ fn: "waitlist_sms_texts_agreement_sender", args: {
      p_studio_id: "studio-1", p_entry_id: "entry-1",
    } });
  });

  it("accepts a later code when the stamp belongs only to another studio's number", async () => {
    h.claim = { data: [target({ sms_consent_at: null, sms_opted_out_at: stopped.last_stop_at })], error: null };
    h.keywords = [{ ...stopped, sender: "+16045550111" }];
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the original stamp when the same sender has a new STOP after START", async () => {
    h.claim = { data: [target({ sms_consent_at: null, sms_opted_out_at: stopped.last_stop_at })], error: null };
    h.keywords = [{ sender, last_stop_at: "2026-10-07T00:00:00Z", last_start_at: "2026-10-06T00:00:00Z" }];
    expect(await send()).toEqual({ state: "skipped", reason: "opted_out" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed if the current choice is unreadable just before the first send", async () => {
    const result = await sendWaitlistInvitationSms({
      admin: admin(), studio: { id: "studio-1", name: "Maple", timezone: "America/Toronto" },
      invitationId: "inv-1", invitationUrl: URL_,
      phoneSuppression: async () => {
        h.agreement = { data: null, error: { code: "08006" } };
        return { ok: true, suppressed: false };
      },
    });
    expect(result).toEqual({ state: "skipped", reason: "suppression_check_failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([1, 2])("email only during the SMS code history check prevents attempt %i", async (attempt) => {
    if (attempt === 2) fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 }));
    let historyReads = 0;
    const result = await sendWaitlistInvitationSms({
      admin: admin(() => {
        if (++historyReads !== attempt) return;
        h.choice = { data: { email_only: true, paused: false, nonce_used: false }, error: null };
        h.agreement = { data: "email_only", error: null };
      }),
      studio: { id: "studio-1", name: "Maple", timezone: "America/Toronto" },
      invitationId: "inv-1", invitationUrl: URL_, sleep: async () => undefined,
      phoneSuppression: async () => ({ ok: true, suppressed: false }),
    });
    expect(historyReads).toBe(attempt);
    expect(result).toEqual({ state: "skipped", reason: "no_consent" });
    expect(fetchMock).toHaveBeenCalledTimes(attempt - 1);
    expect(settled()).toEqual([expect.objectContaining({ p_message_id: ROW, p_outcome: "skipped", p_skip_reason: "no_consent" })]);
  });

  it("an unchanged choice and sender permit one retry", async () => {
    fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 }));
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([SMS_RETRY_DELAY_MS]);
  });

  it.each([
    ["staff note alone", () => { h.agreement = { data: null, error: null }; }],
    ["an agreement for another number", () => { h.agreement = { data: "+16045550111", error: null }; }],
    ["email only", () => { h.agreement = { data: "email_only", error: null }; }],
    ["a changed phone", () => { h.entry = answerForEntry("+16045550198"); }],
    ["another studio owns the invitation", () => { h.entry = { data: [], error: null }; }],
    ["an ambiguous entry", () => { h.entry = { data: [...answerForEntry().data, ...answerForEntry().data], error: null }; }],
    ["no current record", () => { h.entry = { data: [{ ...answerForEntry().data[0], sms_consent: false }], error: null }; }],
    ["an incomplete state", () => { h.choice = { data: { email_only: false }, error: null }; }],
    ["a failed choice with a value", () => { h.agreement = { data: sender, error: { code: "08006" } }; }],
    ["an incomplete history", () => { h.facts = { data: { keywords: [] }, error: null }; }],
    ["a current STOP", () => { h.keywords = [stopped]; }],
    ["a STOP followed by START with no proof the code came later", () => {
      h.keywords = [{ ...stopped, last_start_at: "2026-10-06T00:00:00Z" }];
    }],
  ] as const)("keeps the invitation on email for %s", async (_label, arrange) => {
    arrange();
    expect((await send()).state).toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped" })]);
  });

  it.each([
    ["another entry for the same phone", () => { h.entry = answerForEntry("+16045550199", "entry-2"); }],
    ["a changed phone", () => { h.entry = answerForEntry("+16045550198"); }],
    ["a missing agreement", () => { h.agreement = { data: null, error: null }; }],
    ["a new email-only choice", () => { h.agreement = { data: "email_only", error: null }; }],
    ["a new STOP", () => { h.keywords = [stopped]; }],
    ["a STOP and START between attempts", () => { h.keywords = [{ ...stopped, last_start_at: "2026-10-06T00:00:00Z" }]; }],
    ["a failed entry read", () => { h.entry = { data: null, error: { code: "08006" } }; }],
  ] as const)("after a retryable refusal, %s prevents another text", async (_label, change) => {
    fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 }));
    const result = await sendWaitlistInvitationSms({
      admin: admin(), studio: { id: "studio-1", name: "Maple", timezone: "America/Toronto" },
      invitationId: "inv-1", invitationUrl: URL_, sleep: async () => change(),
    });
    expect(result.state).toBe("skipped");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped" })]);
  });
});

describe("MSG-007 success-path log privacy", () => {
  it("an accepted invitation logs outcome 'accepted' with no record id, phone, link or body", async () => {
    const { expectMinimumNecessary } = await import("@/tests/lib/sms/helpers/log-capture");
    const r = await sendWaitlistInvitationSms({
      admin: admin(),
      studio: { id: "5e1d2c3b-4a59-4687-9a8b-7c6d5e4f3a2b", name: "Synthetic Studio", timezone: "America/Toronto" },
      invitationId: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      invitationUrl: URL_,
      sleep: async () => undefined,
    });
    expect(r).toMatchObject({ state: "accepted" });
    const all = logs.join("\n");
    expectMinimumNecessary(all, {
      phones: ["(604) 555-0199"],
      bodies: [form().get("Body")!, TOKEN],
      secrets: [URL_],
    });
    expect(logs.map((l) => JSON.parse(l) as Record<string, unknown>)).toContainEqual(
      expect.objectContaining({ event: "waitlist_invitation_sms", outcome: "accepted", messageSid: SID }),
    );
  });
  it("a skipped invitation keeps its fixed reason and still logs no record id", async () => {
    const { expectMinimumNecessary } = await import("@/tests/lib/sms/helpers/log-capture");
    h.claim = { data: [target({ sms_opted_out_at: "2026-09-03T00:00:00Z" })], error: null };
    await sendWaitlistInvitationSms({
      admin: admin(),
      studio: { id: "5e1d2c3b-4a59-4687-9a8b-7c6d5e4f3a2b", name: "Synthetic Studio", timezone: "America/Toronto" },
      invitationId: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      invitationUrl: URL_,
      sleep: async () => undefined,
    });
    expectMinimumNecessary(logs.join("\n"), { phones: ["(604) 555-0199"] });
    expect(logs.map((l) => JSON.parse(l) as Record<string, unknown>)).toContainEqual(
      expect.objectContaining({ event: "waitlist_invitation_sms", outcome: "skipped", reason: "opted_out" }),
    );
  });
});

describe("quiet hours: an invitation issued outside 8 AM to 9 PM in the studio's timezone gets its email only, no text (owner, 13 Dec)", () => {
  for (const [label, at] of [
    ["23:00", "2026-10-09T03:00:00.000Z"],
    ["07:59", "2026-10-08T11:59:00.000Z"],
    ["21:00 exactly", "2026-10-09T01:00:00.000Z"],
  ] as const) {
    it(`${label} Toronto -> no text, recorded skipped (quiet_hours), never sent later`, async () => {
      vi.setSystemTime(new Date(at));
      expect(await send()).toEqual({ state: "skipped", reason: "quiet_hours" });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(settled()).toEqual([expect.objectContaining({ p_message_id: ROW, p_outcome: "skipped", p_skip_reason: "quiet_hours" })]);
    });
  }
  for (const [label, at] of [
    ["08:00", "2026-10-08T12:00:00.000Z"],
    ["20:59", "2026-10-09T00:59:00.000Z"],
  ] as const) {
    it(`${label} Toronto -> sent`, async () => {
      vi.setSystemTime(new Date(at));
      expect(await send()).toEqual({ state: "accepted" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  }
  it("the window is the studio's own: noon in Toronto is 09:00 in Vancouver (sent), 23:00 Toronto is 20:00 Vancouver (sent)", async () => {
    vi.setSystemTime(new Date("2026-10-09T03:00:00.000Z"));
    expect(await send("America/Vancouver")).toEqual({ state: "accepted" });
  });
  for (const tz of [null, "", "Not/AZone"]) {
    it(`a studio with no usable timezone (${JSON.stringify(tz)}) is never texted: treated as quiet`, async () => {
      expect(await send(tz)).toEqual({ state: "skipped", reason: "quiet_hours" });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }
});

describe("a texts agreement covers only the number it named", () => {
  const sendWith = (agreementSender: string) =>
    sendWaitlistInvitationSms({
      admin: admin(),
      studio: { id: "studio-1", name: "Maple", timezone: "America/Toronto" },
      invitationId: "inv-1",
      invitationUrl: URL_,
      textChoice: async () => ({ ok: true, emailOnly: false, agreementSender }),
    });
  it("an agreement naming another number: no text, recorded skipped (no_consent)", async () => {
    expect(await sendWith("+15550002222")).toEqual({ state: "skipped", reason: "no_consent" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "no_consent" })]);
  });
  it("an agreement naming the number the studio sends from now: sent", async () => {
    expect((await sendWith(TEST_STUDIO_SENDER.phone_number)).state).toBe("accepted");
    expect(form().get("From")).toBe(TEST_STUDIO_SENDER.phone_number);
  });
});
