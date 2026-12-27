import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendWaitlistJoinAckSms } from "@/lib/waitlist/delivery/join-ack-sms";
import { SMS_RETRY_DELAY_MS } from "@/lib/waitlist/delivery/retry";
import { withNoProviderStop } from "@/tests/lib/sms/helpers/twilio-stop-read";
import { buildWaitlistJoinAckSms } from "@/lib/sms/templates";
import { pagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
import { permissionRpc, TEST_STUDIO_SENDER, withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";
const alerts: Array<Record<string, unknown>> = [];
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: (input: Record<string, unknown>) => {
    alerts.push(input);
    return Promise.resolve();
  },
}));
const ROW = "6d1f2a0e-3b7c-4e55-9a1d-1c2b3d4e5f60";
const SID = `SM${"7a".repeat(16)}`;
type Claim = Record<string, unknown>;
const target = (over: Claim = {}): Claim => ({
  result: "claimed",
  message_id: ROW,
  phone: "(604) 555-0199",
  sms_consent_at: "2026-10-10T15:00:01Z",
  sms_opted_out_at: null,
  mobile_verified_at: null,
  ...over,
});
type Candidate = { id: string; studio_id: string; phone: string | null; sms_opted_out_at: string | null };
const h: {
  claim: { data: unknown; error: unknown };
  settle: "ok" | "hang";
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
  optedOutClients: Candidate[];
  prospectCandidates: Candidate[];
  lookupFails: boolean;
  keywords: Array<{ sender: string | null; last_stop_at: string | null; last_start_at: string | null }>;
} = {
  claim: { data: [target()], error: null },
  settle: "ok",
  rpcs: [],
  optedOutClients: [],
  prospectCandidates: [],
  lookupFails: false,
  keywords: [],
};
function admin(): SupabaseClient {
  const clients = pagedSource(() => h.optedOutClients, { fail: () => h.lookupFails });
  const prospects = pagedSource(() => h.prospectCandidates);
  return {
    from(table: string) {
      if (table !== "clients") throw new Error(`unexpected table ${table}`);
      return clients.query();
    },
    rpc(fn: string, args: Record<string, unknown>) {
      const permission = permissionRpc(fn, args);
      if (permission && fn === "sms_send_permission_facts") {
        return Promise.resolve({ data: { ...(permission.data as object), keywords: withRowStampFacts(h.keywords, args.p_row_stop_at) }, error: null }) as never;
      }
      if (permission) return Promise.resolve(permission) as never;
      h.rpcs.push({ fn, args });
      if (fn === "claim_waitlist_join_ack_sms") return Promise.resolve(h.claim);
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
const send = () =>
  sendWaitlistJoinAckSms({
    admin: admin(),
    studio: { id: "studio-1", name: "Willow" },
    entryId: "entry-1",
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
  h.optedOutClients = [];
  h.prospectCandidates = [];
  h.lookupFails = false;
  h.keywords = [];
  sleeps.length = 0;
  alerts.length = 0;
  logs = [];
  fetchMock = vi.fn(() => answer(201, { sid: SID }));
  vi.stubGlobal("fetch", withNoProviderStop(fetchMock as never));
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
const settled = () => h.rpcs.filter((c) => c.fn === "settle_sms_message").map((c) => c.args);
const form = (i = 0) => new URLSearchParams(String(fetchMock.mock.calls[i]![1]!.body));
describe("the text itself", () => {
  it("is the approved copy, with the studio first", () => {
    expect(buildWaitlistJoinAckSms({ studioName: "Willow Electrolysis" })).toBe(
      "Willow Electrolysis: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out.",
    );
  });
  it("carries no link: there is nothing to do yet, and a link could read as a way to rejoin", () => {
    const body = buildWaitlistJoinAckSms({ studioName: "Willow" });
    expect(body).not.toMatch(/https?:|\/invitation\/|\/book\//i);
  });
});
describe("a claimed join is texted once", () => {
  it("sends ONE text to the number the claim read, and records it accepted", async () => {
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(form().get("Body")).toBe(buildWaitlistJoinAckSms({ studioName: "Willow" }));
    expect(form().get("To")).toBe("+16045550199");
    expect(form().get("StatusCallback")).toBe(`https://hone.care/api/twilio/message-status?m=${ROW}`);
    expect(form().get("MessagingServiceSid")).toBe(TEST_STUDIO_SENDER.messaging_service_sid);
    expect(form().get("From")).toBe(TEST_STUDIO_SENDER.phone_number);
    expect(settled()).toEqual([
      expect.objectContaining({ p_message_id: ROW, p_outcome: "accepted", p_provider_message_sid: SID }),
    ]);
    expect(alerts).toHaveLength(0);
  });
  it("claims for exactly this studio and entry", async () => {
    await send();
    expect(h.rpcs[0]).toEqual({
      fn: "claim_waitlist_join_ack_sms",
      args: { p_studio_id: "studio-1", p_entry_id: "entry-1" },
    });
  });
});
describe("every database refusal sends nothing and settles nothing", () => {
  for (const result of [
    "already_claimed",
    "recently_acknowledged",
    "not_eligible",
    "not_fresh",
    "studio_disabled",
    "not_found",
    "invalid_input",
  ]) {
    it(`${result} -> no text`, async () => {
      h.claim = { data: [{ result }], error: null };
      expect(await send()).toEqual({ state: "not_claimed", reason: result });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(settled()).toEqual([]);
      expect(alerts).toHaveLength(0);
    });
  }
  it("a claim that cannot be reached fails CLOSED", async () => {
    h.claim = { data: null, error: { message: "function does not exist" } };
    expect(await send()).toEqual({ state: "not_claimed", reason: "unavailable" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("an unrecognised answer, or a claim without a ledger row id, fails CLOSED", async () => {
    for (const data of [[{ result: "maybe" }], [{ result: "claimed", message_id: "not-a-uuid" }], [], null]) {
      h.claim = { data, error: null };
      expect(await send()).toEqual({ state: "not_claimed", reason: "unavailable" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
describe("after the claim: the invitation text's protections, in the same order", () => {
  for (const [label, over, reason] of [
    ["the row's own STOP", { sms_opted_out_at: "2026-10-10T15:01:00Z" }, "opted_out"],
    ["no consent on the row", { sms_consent_at: null }, "no_consent"],
    ["an unusable phone", { phone: "12345" }, "invalid_phone"],
    ["no phone at all", { phone: null }, "invalid_phone"],
  ] as const) {
    it(`${label} -> skipped (${reason}), no text`, async () => {
      h.claim = { data: [target(over)], error: null };
      expect(await send()).toEqual({ state: "skipped", reason });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: reason })]);
    });
  }
  it("STOP IS PHONE-WIDE: a client in another studio who said STOP, written differently, blocks it", async () => {
    h.optedOutClients = [
      { id: "client-x", studio_id: "studio-other", phone: "+16045550199", sms_opted_out_at: "2026-09-20T10:00:00Z" },
    ];
    expect(await send()).toEqual({ state: "skipped", reason: "opted_out" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(settled()).toEqual([
      expect.objectContaining({ p_message_id: ROW, p_outcome: "skipped", p_skip_reason: "opted_out" }),
    ]);
  });
  it("STOP IS PHONE-WIDE: an older prospect row with the same number that said STOP blocks it", async () => {
    h.prospectCandidates = [
      { id: "entry-old", studio_id: "studio-1", phone: "604-555-0199", sms_opted_out_at: "2026-09-20T10:00:00Z" },
    ];
    expect(await send()).toEqual({ state: "skipped", reason: "opted_out" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("an opt-out on a DIFFERENT number does not block it", async () => {
    h.optedOutClients = [
      { id: "client-y", studio_id: "studio-1", phone: "604-555-0100", sms_opted_out_at: "2026-09-20T10:00:00Z" },
    ];
    expect(await send()).toEqual({ state: "accepted" });
  });
  it("an unreadable STOP check fails CLOSED and says so", async () => {
    h.lookupFails = true;
    expect(await send()).toEqual({ state: "skipped", reason: "suppression_check_failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("THE PRODUCTION FENCE: a preview deployment records the skip and calls no provider", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") });
    expect(await send()).toEqual({ state: "skipped", reason: "non_production_deployment" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(settled()).toEqual([
      expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "non_production_deployment" }),
    ]);
  });
  it("verification is optional (D4(2)): an unverified number with the join's own Yes is texted", async () => {
    h.claim = { data: [target({ mobile_verified_at: null })], error: null };
    expect(await send()).toEqual({ state: "accepted" });
  });
});
describe("provider failures", () => {
  it("a definite refusal is recorded, alerted once, and not retried", async () => {
    fetchMock.mockImplementationOnce(() => answer(400, { code: 21211 }));
    expect(await send()).toEqual({ state: "refused" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "refused", p_provider_error_code: 21211 })]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      severity: "warning",
      event: "sms_send_failed",
      studioId: "studio-1",
      route: "lib/waitlist/delivery/join-ack-sms",
      safeDetails: {
        purpose: "waitlist_join_acknowledgement",
        sms_message_id: ROW,
        outcome: "refused",
        provider_error_code: 21211,
      },
    });
  });
  it("rate-limited (definitely not sent) is tried ONCE more after a short gap", async () => {
    fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 }));
    expect(await send()).toEqual({ state: "accepted" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([SMS_RETRY_DELAY_MS]);
    expect(settled()).toHaveLength(1);
  });
  it("an AMBIGUOUS answer is never retried: it may already have reached the person", async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
    );
    expect(await send()).toEqual({ state: "unknown" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ safeDetails: { outcome: "unknown" } });
  });
  it("the alert is raised even when the ledger settle never answers", async () => {
    h.settle = "hang";
    fetchMock.mockImplementationOnce(() => answer(400, { code: 21211 }));
    const done = send();
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    void done;
  });
});
describe("permission is read again before the one retry", () => {
  const sendWithWait = (onWait: () => void) =>
    sendWaitlistJoinAckSms({ admin: admin(), studio: { id: "studio-1", name: "Maple" }, entryId: "entry-1", sleep: async () => onWait() });
  it.each([
    ["a STOP that arrives during the wait", () => { h.keywords = [{ sender: TEST_STUDIO_SENDER.phone_number, last_stop_at: "2026-10-10T15:01:00.000Z", last_start_at: null }]; }, "opted_out"],
    ["a STOP check that cannot be read after the wait", () => { h.lookupFails = true; }, "suppression_check_failed"],
  ] as const)("%s: no second provider call, recorded skipped", async (_label, onWait, reason) => {
    fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 }));
    expect(await sendWithWait(onWait)).toEqual({ state: "skipped", reason });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(settled()).toEqual([expect.objectContaining({ p_message_id: ROW, p_outcome: "skipped", p_skip_reason: reason })]);
  });
});
describe("no number reaches a log", () => {
  it("the phone appears in no log line or alert, on any path", async () => {
    await send();
    h.claim = { data: [target({ sms_consent_at: null })], error: null };
    await send();
    fetchMock.mockImplementationOnce(() => answer(400, { code: 21211 }));
    h.claim = { data: [target()], error: null };
    await send();
    const all = [...logs, ...alerts.map((a) => JSON.stringify(a))].join("\n");
    expect(all).not.toMatch(/6045550199|604\) 555-0199|604-555-0199/);
    expect(all).not.toContain("you've joined our waitlist");
  });
});
describe("MSG-007 success-path log privacy", () => {
  it("an accepted join acknowledgement logs its outcome with no record id, phone or body", async () => {
    const { captureConsole, expectMinimumNecessary } = await import("@/tests/lib/sms/helpers/log-capture");
    const logs = captureConsole();
    const r = await sendWaitlistJoinAckSms({
      admin: admin(),
      studio: { id: "5e1d2c3b-4a59-4687-9a8b-7c6d5e4f3a2b", name: "Synthetic Studio" },
      entryId: "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
      sleep: async () => undefined,
    });
    expect(r).toMatchObject({ state: "accepted" });
    const phone = String(target().phone);
    const body = new URLSearchParams(String(fetchMock.mock.calls[0]![1]!.body)).get("Body")!;
    expectMinimumNecessary(logs.text(), { phones: [phone], bodies: [body] });
    expect(logs.events()).toContainEqual(
      expect.objectContaining({ event: "waitlist_join_ack_sms", outcome: "accepted", messageSid: SID }),
    );
  });
});
describe("owner decision, 11 Dec 2026: the join acknowledgement follows the per-number STOP and START", () => {
  const STOPPED_AT = "2026-10-10T15:01:00.000Z";
  it("a STOP to another studio's number, which stamped this entry, does not block it; a STOP to this studio's number does until START", async () => {
    h.claim = { data: [target({ sms_opted_out_at: STOPPED_AT })], error: null };
    h.keywords = [{ sender: "+15550009999", last_stop_at: STOPPED_AT, last_start_at: null }];
    expect(await send()).toEqual({ state: "accepted" });
    h.keywords = [{ sender: TEST_STUDIO_SENDER.phone_number, last_stop_at: STOPPED_AT, last_start_at: null }];
    expect(await send()).toEqual({ state: "skipped", reason: "opted_out" });
    h.keywords = [{ sender: TEST_STUDIO_SENDER.phone_number, last_stop_at: STOPPED_AT, last_start_at: "2026-10-11T15:01:00.000Z" }];
    expect(await send()).toEqual({ state: "accepted" });
  });
});

describe("the join acknowledgement is an immediate reply to the client's own action, so quiet hours do not hold it (owner, 13 Dec)", () => {
  for (const at of ["2026-10-09T03:00:00.000Z", "2026-10-08T10:30:00.000Z"]) {
    it(`sends at ${at} (night in Toronto and Vancouver)`, async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(at));
      try {
        expect(await send()).toEqual({ state: "accepted" });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  }
});

describe("a texts agreement covers only the number it named", () => {
  const sendWith = (agreementSender: string) =>
    sendWaitlistJoinAckSms({
      admin: admin(),
      studio: { id: "studio-1", name: "Maple" },
      entryId: "entry-1",
      textChoice: async () => ({ ok: true, emailOnly: false, agreementSender }),
    });
  it("an agreement naming another number: no text, recorded skipped (no_consent)", async () => {
    expect(await sendWith("+15550002222")).toEqual({ state: "skipped", reason: "no_consent" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("an agreement naming the number the studio sends from now: sent", async () => {
    expect((await sendWith(TEST_STUDIO_SENDER.phone_number)).state).toBe("accepted");
  });
});
