import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CA_ACCOUNT_ENV, CA_ACCOUNT_SID, CA_AUTH_TOKEN, US_ACCOUNT_ENV, US_ACCOUNT_SID, US_AUTH_TOKEN } from "../../fixtures/us-twilio-account";

const h = vi.hoisted(() => ({ keywords: [] as Array<{ sender: string; kind: string }>, reports: [] as unknown[], alerts: [] as string[], help: 0, stored: "absent" as "absent" | "broken" | "ca" | "us" | null, reads: 0 }));
vi.unmock("@/lib/sms/sender-account-read");
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: { event: string }) => void h.alerts.push(a.event) }));
vi.mock("@/lib/sms/consent-ledger-store", async (load) => ({
  ...(await load<object>()),
  recordSmsKeyword: async (_admin: unknown, a: { sender: string; kind: string }) => (h.keywords.push({ sender: a.sender, kind: a.kind }), a.kind === "start" ? "noop" : "recorded"),
  readTextingResumes: async () => ({ ok: true, resumes: false, stillBlocked: false }),
  readStopEventState: async () => ({ ok: true, state: null }),
}));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const page = () => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "not", "is", "order", "limit", "gt", "eq", "range", "update", "insert"]) b[m] = () => b;
      b.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r);
      return b;
    };
    return {
      from: page,
      rpc: (fn: string, args: unknown) => {
        if (fn === "studio_sms_sender_account") {
          h.reads += 1;
          if (h.stored === "absent") return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function public.studio_sms_sender_account(p_phone_number, p_studio_id) in the schema cache", hint: null } });
          if (h.stored === "broken") return Promise.resolve({ data: null, error: { code: "08006", message: "connection lost" } });
          return Promise.resolve({ data: [{ studio_id: null, twilio_account: h.stored }], error: null });
        }
        if (fn === "sms_help_studio_for_number") {
          h.help += 1;
          return Promise.resolve({ data: [{ studio_name: "Maple Studio", display_name: null, help_contact: null }], error: null });
        }
        if (fn === "record_sms_delivery_status") {
          h.reports.push(args);
          return Promise.resolve({ data: [{ result: "updated", studio_id: null, purpose: "appointment_reminder_24h", status: "delivered", appointment_id: null }], error: null });
        }
        return page();
      },
    };
  },
}));
const inbound = (await import("@/app/api/twilio/inbound-sms/route")).POST;
const status = (await import("@/app/api/twilio/message-status/route")).POST;

const SHARED = "+16045550100";
const TOLL_FREE = "+18445550123";
const CLIENT = "+16045550199";
const ROW = "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10";
const ACCOUNTS = { ca: { sid: CA_ACCOUNT_SID, token: CA_AUTH_TOKEN }, us: { sid: US_ACCOUNT_SID, token: US_AUTH_TOKEN } };
type Name = keyof typeof ACCOUNTS;

function signed(path: string, params: Record<string, string>, token: string): Request {
  const url = `https://hone.care${path}`;
  const payload = Object.keys(params).sort().reduce((text, key) => text + key + params[key], url);
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": crypto.createHmac("sha1", token).update(payload).digest("base64") },
    body: new URLSearchParams(params).toString(),
  });
}
const text = (account: Name, to: string, body: string, token = ACCOUNTS[account].token) =>
  inbound(signed("/api/twilio/inbound-sms", { AccountSid: ACCOUNTS[account].sid, From: CLIENT, To: to, Body: body, MessageSid: `SM${"1".repeat(32)}` }, token));
const report = (account: Name, from: string, token = ACCOUNTS[account].token, extra: Record<string, string> = {}) =>
  status(signed(`/api/twilio/message-status?m=${ROW}`, { AccountSid: ACCOUNTS[account].sid, From: from, To: CLIENT, MessageSid: `SM${"1".repeat(32)}`, MessageStatus: "delivered", ...extra }, token));

beforeEach(() => {
  h.keywords.length = 0;
  h.reports.length = 0;
  h.alerts.length = 0;
  h.help = 0;
  h.reads = 0;
  h.stored = "absent";
  for (const [name, value] of Object.entries({ ...CA_ACCOUNT_ENV, ...US_ACCOUNT_ENV, TWILIO_FROM_NUMBER: SHARED, TWILIO_WEBHOOK_BASE_URL: "https://hone.care", HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "2026-01-01" })) vi.stubEnv(name, value);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each([["ca", SHARED], ["us", TOLL_FREE]] as const)("the %s account, for its own number, with US sending and registration both off", (account, number) => {
  it("STOP and START are recorded for that number", async () => {
    expect((await text(account, number, "STOP")).status).toBe(200);
    expect((await text(account, number, "START")).status).toBe(200);
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }, { sender: number, kind: "start" }]);
  });
  it("HELP names the studio", async () => {
    expect(await (await text(account, number, "HELP")).text()).toContain("Maple Studio");
  });
  it("a delivery report is recorded", async () => {
    expect((await report(account, number)).status).toBe(200);
    expect(h.reports).toHaveLength(1);
  });
  it("the other account's token is refused on both routes, and nothing is touched", async () => {
    const other = ACCOUNTS[account === "ca" ? "us" : "ca"].token;
    expect((await text(account, number, "STOP", other)).status).toBe(403);
    expect((await report(account, number, other)).status).toBe(403);
    expect([h.keywords, h.reports, h.alerts]).toEqual([[], [], []]);
  });
});

describe("an account that posts for the other account's number", () => {
  it.each([["us", SHARED], ["ca", TOLL_FREE]] as const)("%s: a STOP still counts, a START changes nothing, HELP names no studio, a report changes nothing, and Hone is told", async (account, number) => {
    await text(account, number, "START");
    expect(h.keywords).toEqual([]);
    expect(await (await text(account, number, "HELP")).text()).not.toContain("Maple Studio");
    expect(h.help).toBe(0);
    await text(account, number, "STOP");
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }]);
    expect((await report(account, number)).status).toBe(200);
    expect(h.reports).toEqual([]);
    expect(new Set(h.alerts)).toEqual(new Set(["twilio_inbound_number_on_other_account"]));
  });
});

describe("the account stored on the sender decides for a studio's own number", () => {
  it.each(["ca", null] as const)("stored %s, posted by the US account: STOP counts, START changes nothing, HELP names no studio, a report changes nothing", async (value) => {
    h.stored = value;
    await text("us", TOLL_FREE, "START");
    expect(await (await text("us", TOLL_FREE, "HELP")).text()).not.toContain("Maple Studio");
    await text("us", TOLL_FREE, "STOP");
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    expect((await report("us", TOLL_FREE)).status).toBe(200);
    expect([h.reports, h.help]).toEqual([[], 0]);
  });
  it("unreadable: STOP counts, START changes nothing and is reported as a failed record, and Twilio is asked to send the report again", async () => {
    h.stored = "broken";
    await text("us", TOLL_FREE, "START");
    expect(h.alerts).toEqual(["twilio_inbound_start_record_failed"]);
    await text("us", TOLL_FREE, "STOP");
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    expect((await report("us", TOLL_FREE)).status).toBe(500);
    expect(h.reports).toEqual([]);
  });
  it("a STOP never waits for that read", async () => {
    h.stored = "ca";
    await text("us", TOLL_FREE, "STOP");
    expect([h.keywords.length, h.reads]).toEqual([1, 0]);
  });
  it("stored us: all of it works as before", async () => {
    h.stored = "us";
    await text("us", TOLL_FREE, "STOP");
    await text("us", TOLL_FREE, "START");
    expect(h.keywords).toHaveLength(2);
    expect((await report("us", TOLL_FREE)).status).toBe(200);
    expect(h.reports).toHaveLength(1);
  });
  it("the shared Canadian number is never looked up, so a failing read cannot touch it", async () => {
    h.stored = "broken";
    await text("ca", SHARED, "STOP");
    await text("ca", SHARED, "START");
    expect(await (await text("ca", SHARED, "HELP")).text()).toContain("Maple Studio");
    expect((await report("ca", SHARED)).status).toBe(200);
    expect([h.keywords.length, h.reports.length, h.reads]).toEqual([2, 1, 0]);
  });
});

describe("the same post again, as Twilio does when an answer is late", () => {
  it.each([["ca", SHARED], ["us", TOLL_FREE]] as const)("%s: no post makes Hone ask Twilio for anything, so it can buy and send nothing", async (account, number) => {
    const twilio = vi.fn();
    vi.stubGlobal("fetch", twilio);
    for (let i = 0; i < 2; i += 1) {
      for (const body of ["STOP", "START", "HELP", "thanks"]) await text(account, number, body);
      await report(account, number);
    }
    vi.unstubAllGlobals();
    expect(twilio).not.toHaveBeenCalled();
    expect(h.reports).toHaveLength(2);
  });
});

describe("a post that names no account, or one Hone does not know", () => {
  it.each([undefined, `AC${"9".repeat(32)}`])("AccountSid %s is held to the Canadian token, as before", async (sid) => {
    const params = { ...(sid ? { AccountSid: sid } : {}), From: CLIENT, To: SHARED, Body: "STOP", MessageSid: `SM${"1".repeat(32)}` };
    expect((await inbound(signed("/api/twilio/inbound-sms", params as Record<string, string>, CA_AUTH_TOKEN))).status).toBe(200);
    expect((await inbound(signed("/api/twilio/inbound-sms", params as Record<string, string>, US_AUTH_TOKEN))).status).toBe(403);
  });
  it("with no US account set, a post naming the US account is held to the Canadian token too", async () => {
    vi.stubEnv("TWILIO_US_AUTH_TOKEN", "");
    expect((await text("us", TOLL_FREE, "STOP")).status).toBe(403);
    expect(h.keywords).toEqual([]);
  });
});
