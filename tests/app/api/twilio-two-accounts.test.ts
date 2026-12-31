import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CA_SUB_SID, CA_SUB_TOKEN, HONE_ENV, LEGACY_ENV, LEGACY_SID, LEGACY_TOKEN, PARENT_SID, PARENT_TOKEN, US_SUB_SID, US_SUB_TOKEN } from "../../fixtures/twilio-accounts";
import { OLDER_ACCOUNT_HELP_REPLY } from "@/lib/sms/appointment-sms-copy";
import { madeUpTwilio } from "@/tests/lib/sms/helpers/made-up-twilio";

type Stored = "absent" | "broken" | "none" | "legacy" | "us" | "ca" | null;
const h = vi.hoisted(() => ({ keywords: [] as Array<{ sender: string; kind: string }>, reports: [] as unknown[], alerts: [] as string[], told: [] as Array<{ event: string; severity: string; dedupeKey?: string }>, receipts: new Set<string>(), due: null as null | { from: string; marked: boolean }, noted: 0,
  failedAlert: false as false | "write" | "throw", uncheckedResult: true as unknown, refusedOrigins: [] as unknown[], finished: [] as string[], recordFails: false, failFirstReceipt: false, resumes: false, help: 0, stored: "us" as Stored, assignment: "held" as "held" | "orphan" | "released" | "changed_account" | "changed_studio" | "unreadable", known: { us: "active", ca: "active" } as Record<"us" | "ca", string>, reads: 0 }));
vi.unmock("@/lib/sms/sender-account-read");
vi.unmock("@/lib/sms/subaccount-key");
vi.mock("@/lib/ops/alerts", () => {
  async function record(a: { event: string; severity: string; dedupeKey?: string }) {
    h.alerts.push(a.event);
    h.told.push(a);
    if (h.failedAlert === "throw") throw new Error("synthetic read failure");
    return !h.failedAlert;
  }
  return { recordOpsAlert: record, recordOpsAlertDurably: record };
});
vi.mock("@/lib/sms/consent-ledger-store", async (load) => ({
  ...(await load<object>()),
  recordSmsKeyword: async (_admin: unknown, a: { sender: string | null; kind: string; messageSid: string }) => {
    if (h.recordFails) return "error";
    if (h.failFirstReceipt) {
      h.failFirstReceipt = false;
      expect(a).toMatchObject({ sender: null, kind: "start" });
      return "error";
    }
    if (h.receipts.has(a.messageSid)) return "duplicate";
    h.receipts.add(a.messageSid);
    if (a.sender === null) {
      expect(a.kind).toBe("start");
      return "noop";
    }
    h.keywords.push({ sender: a.sender, kind: a.kind });
    return a.kind === "stop" ? "recorded" : h.resumes ? "restored" : "noop";
  },
  recordSmsStopHolds: async () => ({ ok: true, held: 0 }),
  readTextingResumes: async () => ({ ok: true, resumes: h.resumes, stillBlocked: false }),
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
      rpc: (fn: string, args: Record<string, unknown>) => {
        if (fn === "record_signed_sms_keyword" && args.p_phone === "604-55") {
          h.refusedOrigins.push(args.p_kind);
          return Promise.resolve({ data: null, error: { code: "22023", message: "unusable signed keyword" } });
        }
        if (fn === "record_signed_sms_keyword") return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function public.record_signed_sms_keyword(p_kind, p_phone) in the schema cache", hint: null } });
        if (fn === "studio_sms_sender_account") {
          h.reads += 1;
          if (h.stored === "absent") return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function public.studio_sms_sender_account(p_phone_number, p_studio_id) in the schema cache", hint: null } });
          if (h.stored === "broken") return Promise.resolve({ data: null, error: { code: "08006", message: "connection lost" } });
          const sid = h.stored === "us" ? US_SUB_SID : h.stored === "ca" ? CA_SUB_SID : null;
          const row = { studio_id: h.assignment === "orphan" ? null : ROW, account_owner: sid ? "hone" : h.stored, account_sid: sid, account_country: null, account_state: sid ? "active" : null };
          if (args.p_studio_id !== null) {
            if (args.p_studio_id !== ROW || !args.p_phone_number || h.assignment === "released") return Promise.resolve({ data: [], error: null });
            if (h.assignment === "unreadable") return Promise.resolve({ data: null, error: { code: "08006", message: "connection lost" } });
            if (h.assignment === "changed_account") row.account_sid = CA_SUB_SID;
            if (h.assignment === "changed_studio") row.studio_id = "other";
          }
          return Promise.resolve({ data: h.stored === "none" ? [] : [row], error: null });
        }
        if (fn === "studio_twilio_account") {
          const name = args.p_account_sid === US_SUB_SID ? "us" : args.p_account_sid === CA_SUB_SID ? "ca" : null;
          return Promise.resolve({ data: name ? [{ studio_id: name, account_sid: args.p_account_sid, state: h.known[name] }] : [], error: null });
        }
        if (fn === "note_unchecked_twilio_inbound") {
          h.noted += 1;
          if (h.uncheckedResult !== true) return Promise.resolve({ data: h.uncheckedResult, error: null });
          h.due ??= { from: "2027-01-05T00:00:00Z", marked: true };
          return Promise.resolve({ data: true, error: null });
        }
        if (fn === "claim_twilio_inbound_check") {
          const due = h.due;
          h.due = null;
          return Promise.resolve({ data: due ? [{ account_sid: US_SUB_SID, studio_id: "studio", marked: due.marked, read_from: due.from, phone_numbers: ["+18445550123"] }] : [], error: null });
        }
        if (fn === "finish_twilio_inbound_check") return Promise.resolve((h.finished.push(String(args.p_through)), { data: null, error: null }));
        if (fn === "unrecorded_twilio_messages") return Promise.resolve({ data: (args.p_message_sids as string[]).filter((sid) => !h.receipts.has(sid)), error: null });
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
const recover = (await import("@/app/api/cron/sms-inbound-recovery/route")).GET;
const { forgetAllSubaccountKeys, REREAD_GAP_MS } = await import("@/lib/sms/subaccount-key");

const SILENT = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
const SHARED = "+16045550100";
const TOLL_FREE = "+18445550123";
const CLIENT = "+16045550199";
const ROW = "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10";
const ACCOUNTS = { legacy: { sid: LEGACY_SID, token: LEGACY_TOKEN }, us: { sid: US_SUB_SID, token: US_SUB_TOKEN }, ca: { sid: CA_SUB_SID, token: CA_SUB_TOKEN }, parent: { sid: PARENT_SID, token: PARENT_TOKEN } };
let twilio: ReturnType<typeof madeUpTwilio>;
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
const text = (account: Name, to: string, body: string, token = ACCOUNTS[account].token, messageSid = `SM${crypto.randomBytes(16).toString("hex")}`) =>
  inbound(signed("/api/twilio/inbound-sms", { AccountSid: ACCOUNTS[account].sid, From: CLIENT, To: to, Body: body, MessageSid: messageSid }, token));
const report = (account: Name, from: string, token = ACCOUNTS[account].token, extra: Record<string, string> = {}) =>
  status(signed(`/api/twilio/message-status?m=${ROW}`, { AccountSid: ACCOUNTS[account].sid, From: from, To: CLIENT, MessageSid: `SM${"1".repeat(32)}`, MessageStatus: "delivered", ...extra }, token));

beforeEach(() => {
  h.keywords.length = 0;
  h.reports.length = 0;
  h.alerts.length = 0;
  h.told.length = 0;
  h.finished.length = 0;
  h.receipts.clear();
  h.due = null;
  h.noted = 0;
  h.failedAlert = false;
  h.uncheckedResult = true;
  h.refusedOrigins.length = 0;
  h.recordFails = false;
  h.failFirstReceipt = false;
  h.resumes = false;
  h.help = 0;
  h.reads = 0;
  h.stored = "us";
  h.assignment = "held";
  h.known = { us: "active", ca: "active" };
  forgetAllSubaccountKeys();
  twilio = madeUpTwilio({});
  vi.stubGlobal("fetch", twilio.fetch);
  for (const [name, value] of Object.entries({ ...LEGACY_ENV, ...HONE_ENV, TWILIO_FROM_NUMBER: SHARED, TWILIO_WEBHOOK_BASE_URL: "https://hone.care", HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "2026-01-01" })) vi.stubEnv(name, value);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the shared number never guesses a studio", () => {
  it("HELP gets Hone's own words, a free reply gets no word, and no studio is looked up or told", async () => {
    expect(await (await text("legacy", SHARED, "HELP")).text()).toContain(OLDER_ACCOUNT_HELP_REPLY.replaceAll("&", "&amp;"));
    const free = await text("legacy", SHARED, "Can I come at 3 instead?");
    expect(free.status).toBe(200);
    expect(await free.text()).not.toContain("<Message>");
    expect([h.help, h.keywords, h.reports, h.told]).toEqual([0, [], [], []]);
  });
});

describe.each([["legacy", SHARED], ["us", TOLL_FREE]] as const)("the %s account, for its own number, with sending and registration both off", (account, number) => {
  it("STOP and START are recorded for that number", async () => {
    expect((await text(account, number, "STOP")).status).toBe(200);
    expect((await text(account, number, "START")).status).toBe(200);
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }, { sender: number, kind: "start" }]);
  });
  it("HELP says today's words on the older account; a studio's own number stays silent until sending is on", async () => {
    const help = async () => (await text(account, number, "HELP")).text();
    if (account === "legacy") expect(await help()).toContain(OLDER_ACCOUNT_HELP_REPLY.replaceAll("&", "&amp;"));
    else {
      expect(await help()).toBe(SILENT);
      vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "true");
      expect(await help()).toContain("Maple Studio");
    }
  });
  it("a delivery report is recorded", async () => {
    expect((await report(account, number)).status).toBe(200);
    expect(h.reports).toHaveLength(1);
  });
  it("no other account's token is taken on either route, and nothing is touched", async () => {
    for (const other of (Object.keys(ACCOUNTS) as Name[]).filter((name) => name !== account)) {
      forgetAllSubaccountKeys();
      expect((await text(account, number, "STOP", ACCOUNTS[other].token)).status, other).toBe(403);
      forgetAllSubaccountKeys();
      expect((await report(account, number, ACCOUNTS[other].token)).status, other).toBe(403);
    }
    expect([h.keywords, h.reports, h.alerts]).toEqual([[], [], []]);
  });
});

describe("a studio's own number while its texts are switched off", () => {
  const WORDS = ["STOP", "START", "HELP", "stop texting me", "thanks"];
  it.each([undefined, "", "false", "TRUE", "1"])("switch %j: no answer to any word, and STOP and START still count", async (value) => {
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", value);
    h.resumes = true;
    for (const body of WORDS) {
      const answer = await text("us", TOLL_FREE, body);
      expect([body, answer.status, await answer.text()]).toEqual([body, 200, SILENT]);
    }
    expect(h.keywords.map((k) => k.kind)).toEqual(["stop", "start", "stop"]);
  });
  it("switched on, it answers START, HELP and a STOP in free words as before", async () => {
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "true");
    h.resumes = true;
    for (const body of WORDS.slice(1, 4)) expect(await (await text("us", TOLL_FREE, body)).text(), body).toContain("<Message>");
  });
  it("the older account answers with the switch off", async () => {
    h.resumes = true;
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "");
    for (const body of ["START", "HELP"]) expect(await (await text("legacy", SHARED, body)).text(), body).toContain("<Message>");
  });
});

it.each([false, null, "true"])("does not accept an unchecked inbound mark of %j as confirmation", async mark => {
  h.uncheckedResult = mark;
  const response = await inbound(signed("/api/twilio/inbound-sms", {
    AccountSid: ACCOUNTS.us.sid, From: "unknown-origin", To: TOLL_FREE, Body: "STOP", MessageSid: "SM" + "2".repeat(32),
  }, ACCOUNTS.us.token));
  expect([h.noted, h.keywords, h.receipts.size, twilio.sent]).toEqual([1, [], 0, []]);
  expect(h.told).toMatchObject([{ event: "twilio_inbound_stop_record_failed", severity: "critical" }]);
  expect([response.status, await response.json()]).toEqual([500, { ok: false }]);
});

const advanced = (account: Name, To: string, Body: string, OptOutType: string) =>
  inbound(signed("/api/twilio/inbound-sms", {
    AccountSid: ACCOUNTS[account].sid, From: CLIENT, To, Body, OptOutType,
    MessageSid: "SM" + crypto.randomBytes(16).toString("hex"),
  }, ACCOUNTS[account].token));

describe.each([["legacy", SHARED], ["us", TOLL_FREE]] as const)("signed Advanced Opt-Out on %s", (account, number) => {
  beforeEach(() => {
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "true");
    h.resumes = true;
  });
  it.each(["ARRET", "arrêt", " Arre\u0302t!! ", "ARRET."])("keeps a Canadian withdrawal %j even without a provider classification", async (word) => {
    const response = await text(account, number, word);
    expect([response.status, await response.text()]).toEqual([200, SILENT]);
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }]);
  });
  it("treats a stand-alone LEAVE as a withdrawal, never a request about moving an appointment", async () => {
    expect(await (await text(account, number, "leave my appointment alone")).text()).toBe(SILENT);
    expect(h.keywords).toEqual([]);
    expect(await (await text(account, number, "  Leave!  ")).text()).toBe(SILENT);
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }]);
  });
  it("escalates a signed withdrawal with no sender identity without disclosing it or replying", async () => {
    if (account === "legacy") h.stored = "none";
    const response = await inbound(signed("/api/twilio/inbound-sms", {
      AccountSid: ACCOUNTS[account].sid, From: "missing-origin", To: number, Body: "stop-word",
      OptOutType: "STOP", MessageSid: "SM" + "9".repeat(32),
    }, ACCOUNTS[account].token));
    expect([response.status, await response.text()]).toEqual([200, SILENT]);
    expect([h.keywords, h.receipts.size, twilio.sent]).toEqual([[], 0, []]);
    expect(h.noted).toBe(account === "us" ? 1 : 0);
    expect(h.told).toMatchObject([{ event: "twilio_inbound_stop_record_failed", severity: "critical", safeDetails: {} }]);
    for (const text of ["missing-origin", "stop-word", number, CLIENT, ACCOUNTS[account].sid]) {
      expect(JSON.stringify(h.told)).not.toContain(text);
    }
  });
  it.each(["write", "throw"] as const)("leaves an untraceable withdrawal unacknowledged on alert %s failure", async failure => {
    if (account === "legacy") h.stored = "none";
    h.failedAlert = failure;
    const message = { AccountSid: ACCOUNTS[account].sid, From: "missing-origin", To: number,
      Body: "stop-word", OptOutType: "STOP", MessageSid: "SM" + "9".repeat(32) };
    const post = () => inbound(signed("/api/twilio/inbound-sms", message, ACCOUNTS[account].token));
    const failed = await post();
    expect([failed.status, await failed.json()]).toEqual([500, { ok: false }]);
    expect(h.noted).toBe(account === "us" ? 1 : 0);
    h.failedAlert = false;
    const retry = await post();
    expect([retry.status, await retry.text()]).toEqual([200, SILENT]);
    expect([h.keywords, h.receipts.size, twilio.sent]).toEqual([[], 0, []]);
    expect(h.told.map(a => a.dedupeKey)).toEqual(Array(2).fill("no-origin:" + message.MessageSid));
  });
  it("keeps a partial sender unacknowledged when both signed receipt and hold are refused", async () => {
    if (account === "legacy") h.stored = "none";
    const response = await inbound(signed("/api/twilio/inbound-sms", {
      AccountSid: ACCOUNTS[account].sid, From: "604-55", To: number, Body: "LEAVE", MessageSid: "SM" + "8".repeat(32),
    }, ACCOUNTS[account].token));
    expect([response.status, await response.json()]).toEqual([500, { ok: false }]);
    expect(h.refusedOrigins).toEqual(["stop", "hold"]);
    expect([h.keywords, h.receipts.size, twilio.sent]).toEqual([[], 0, []]);
    expect(h.noted).toBe(account === "us" ? 1 : 0);
    expect(h.told).toMatchObject([{ event: "twilio_inbound_stop_record_failed", severity: "critical", safeDetails: { held: null } }]);
    expect(JSON.stringify(h.told)).not.toContain("604-55");
  });
  it("does not send a second AIDE reply", async () => {
    const response = await advanced(account, number, "AIDE", "HELP");
    expect([response.status, await response.text()]).toEqual([200, SILENT]);
    expect([h.keywords, h.help]).toEqual([[], 0]);
  });
  it("never treats a French reply as permission to restart", async () => {
    for (const word of ["OUI", "DÉBUT", "ARRÊT du rendez-vous", "aidez-moi"]) {
      expect(await (await text(account, number, word)).text()).toBe(SILENT);
    }
    expect(h.keywords).toEqual([]);
  });
  it.each(["ARRET", "LEAVE", "START", "please stop", ""])("preserves a provider STOP with body %j without a second reply", async (word) => {
    const response = await advanced(account, number, word, "STOP");
    expect([response.status, await response.text()]).toEqual([200, SILENT]);
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }]);
  });
  it.each(["REVOKE", "stop texting me"])("a personal withdrawal %s takes precedence even if the provider reports START", async (word) => {
    const response = await advanced(account, number, word, "START");
    expect([response.status, await response.text()]).toEqual([200, SILENT]);
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }]);
  });
  it.each(["START", "UNSTOP"])("a signed explicit %s keeps its usual scope with no second confirmation", async (word) => {
    const response = await advanced(account, number, word, "START");
    expect([response.status, await response.text()]).toEqual([200, SILENT]);
    expect(h.keywords).toEqual([{ sender: number, kind: "start" }]);
  });
  it.each([["YES", "START"], ["START", "HELP"], ["UNSTOP", "OTHER"], ["START", ""], ["HELP", "HELP"], ["INFO", "HELP"]])(
    "the pair %j and %j never lifts a stop or answers again", async (word, kind) => {
      const response = await advanced(account, number, word, kind);
      expect([response.status, await response.text()]).toEqual([200, SILENT]);
      expect(h.keywords).toEqual([]);
      expect(h.help).toBe(0);
    },
  );
});

// W4: a valid signature and a historical owner are not proof that a studio still holds the number.
describe.each([
  ["reserved", "legacy", "+18885550191", "none", "held"],
  ["unknown", "legacy", "+16045550192", "none", "held"],
  ["released on the older account", "legacy", "+16045550193", "legacy", "released"],
  ["released on the commercial account", "us", TOLL_FREE, "us", "released"],
  ["no studio on the historical record", "us", TOLL_FREE, "us", "orphan"],
  ["no matching assignment on the commercial account", "ca", "+16045550194", "none", "held"],
] as const)("W4: %s", (_example, account, number, stored, assignment) => {
  beforeEach(() => {
    h.stored = stored;
    h.assignment = assignment;
    h.resumes = true;
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "true");
  });

  it("accepts a provider STOP and ignores provider restarts even with an explicit word", async () => {
    for (const [body, kind] of [["LEAVE","STOP"], ["UNSTOP","START"], ["START","START"]] as const) {
      const response = await advanced(account, number, body, kind);
      expect([response.status, await response.text()]).toEqual([200, SILENT]);
    }
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }]);
  });

  it.each(["START", "UNSTOP"])("%s cannot lift any STOP even on replay", async (word) => {
    for (const until of ["", "2026-01-01"]) {
      vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", until);
      const response = await text(account, number, word);
      expect([response.status, await response.text()]).toEqual([200, SILENT]);
      expect(h.keywords).toEqual([]);
      expect(h.help).toBe(0);
      if (assignment !== "held") expect(h.alerts).not.toContain("twilio_inbound_number_on_other_account");
    }
  });

  it.each(["START", "UNSTOP"])("a retry of ignored %s after assignment cannot clear a newer STOP", async (word) => {
    const old = `SM${"b".repeat(32)}`;
    const repeat = () => text(account, number, word, ACCOUNTS[account].token, old);
    expect(await (await repeat()).text()).toBe(SILENT);
    expect(h.keywords).toEqual([]);
    h.stored = account;
    h.assignment = "held";
    expect((await text(account, number, "STOP")).status).toBe(200);
    expect(await (await repeat()).text()).toBe(SILENT);
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }]);
    expect(h.receipts.has(old)).toBe(true);
    expect((await text(account, number, word)).status).toBe(200);
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }, { sender: number, kind: "start" }]);
  });

  it.each(["STOP", "REVOKE", "stop texting me"])("%s remains recorded on its own destination with no reply", async (word) => {
    const response = await text(account, number, word);
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }]);
    expect([response.status, await response.text()]).toEqual([200, SILENT]);
  });
});

describe("W4: prove current ownership before a restart", () => {
  it.each(["unreadable", "changed_account", "changed_studio"] as const)("%s does not lift anything", async (assignment) => {
    h.assignment = assignment;
    h.resumes = true;
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "true");
    const response = await text("us", TOLL_FREE, "START");
    expect([response.status, await response.text()]).toEqual([200, SILENT]);
    expect(h.keywords).toEqual([]);
    if (assignment === "unreadable") expect(h.alerts).toContain("twilio_inbound_start_record_failed");
  });
  it("retries a transient receipt failure without ever applying the old START", async () => {
    h.assignment = "released";
    h.failFirstReceipt = true;
    const message = `SM${"b".repeat(32)}`;
    const repeat = () => text("us", TOLL_FREE, "START", US_SUB_TOKEN, message);
    expect(await (await repeat()).text()).toBe(SILENT);
    expect(h.receipts.has(message)).toBe(true);
    h.assignment = "held";
    expect((await text("us", TOLL_FREE, "STOP")).status).toBe(200);
    expect(await (await repeat()).text()).toBe(SILENT);
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
  });
  it("silently marks the account for recovery and alerts when a released number's receipt cannot be stored", async () => {
    h.assignment = "released";
    h.recordFails = true;
    const response = await text("us", TOLL_FREE, "UNSTOP");
    expect([response.status, await response.text()]).toEqual([200, SILENT]);
    expect(h.alerts).toEqual(["twilio_inbound_start_record_failed"]);
    expect([h.noted, h.keywords, h.receipts.size]).toEqual([1, [], 0]);
  });
  it("still records a late delivery receipt on a released number", async () => {
    h.assignment = "released";
    expect((await report("us", TOLL_FREE)).status).toBe(200);
    expect(h.reports).toHaveLength(1);
  });
  it.each(["legacy", "us"] as const)("allows an assigned %s number to receive UNSTOP", async (account) => {
    h.stored = account;
    expect((await text(account, TOLL_FREE, "UNSTOP")).status).toBe(200);
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "start" }]);
  });
});

describe("an account that posts for another account's number", () => {
  it.each([
    ["us", SHARED, "none"], ["legacy", TOLL_FREE, "us"], ["ca", TOLL_FREE, "us"], ["us", TOLL_FREE, "legacy"], ["us", TOLL_FREE, null], ["us", TOLL_FREE, "none"],
  ] as const)("%s for %s, stored %s: a STOP still counts, a START changes nothing, HELP names no studio, a report changes nothing, and Hone is told", async (account, number, stored) => {
    h.stored = stored;
    await text(account, number, "START");
    expect(h.keywords).toEqual([]);
    expect(await (await text(account, number, "HELP")).text()).not.toContain("Maple Studio");
    expect(h.help).toBe(0);
    await text(account, number, "STOP");
    expect(h.keywords).toEqual([{ sender: number, kind: "stop" }]);
    expect((await report(account, number)).status).toBe(200);
    expect(h.reports).toEqual([]);
    expect(h.alerts).toContain("twilio_inbound_number_on_other_account");
  });
});

describe("the owner stored on the sender", () => {
  it.each(["broken", "absent"] as const)("%s: STOP counts, START is not lost silently, and Twilio is asked to send the report again", async (stored) => {
    h.stored = stored;
    await text("us", TOLL_FREE, "STOP");
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    if (stored === "broken") {
      await text("us", TOLL_FREE, "START");
      expect(h.alerts).toEqual(["twilio_inbound_start_record_failed"]);
      expect((await report("us", TOLL_FREE)).status).toBe(500);
    }
    expect(h.reports).toEqual([]);
  });
  it("is never read for the shared number, so a failing read cannot touch it", async () => {
    h.stored = "broken";
    await text("legacy", SHARED, "STOP");
    await text("legacy", SHARED, "START");
    expect(await (await text("legacy", SHARED, "HELP")).text()).toContain("sent by Hone on behalf of your studio");
    expect((await report("legacy", SHARED)).status).toBe(200);
    expect([h.keywords.length, h.reports.length, h.reads]).toEqual([2, 1, 0]);
  });
});

describe("the same post again, as Twilio does when an answer is late", () => {
  it.each([["legacy", SHARED, []], ["us", TOLL_FREE, ["parent"]]] as const)("%s: no post makes Hone buy or send; at most the account's key is read, once", async (account, number, calls) => {
    for (let i = 0; i < 2; i += 1) {
      for (const body of ["STOP", "START", "HELP", "thanks"]) await text(account, number, body);
      await report(account, number);
    }
    expect(twilio.calls).toEqual(calls);
    expect(h.reports).toHaveLength(2);
  });
});

describe("which key checks a post", () => {
  it("no account id: the older account's token, as before", async () => {
    const params = { From: CLIENT, To: SHARED, Body: "STOP", MessageSid: `SM${"1".repeat(32)}` };
    expect((await inbound(signed("/api/twilio/inbound-sms", params, LEGACY_TOKEN))).status).toBe(200);
    expect((await inbound(signed("/api/twilio/inbound-sms", params, US_SUB_TOKEN))).status).toBe(403);
    expect(twilio.calls).toEqual([]);
  });
  it.each([["an account Hone never made", `AC${"9".repeat(32)}`], ["Hone's own parent account", PARENT_SID]])("%s is refused whatever key signed it, and Twilio is not asked", async (_name, sid) => {
    for (const token of [LEGACY_TOKEN, PARENT_TOKEN, US_SUB_TOKEN]) {
      const params = { AccountSid: sid, From: CLIENT, To: TOLL_FREE, Body: "STOP", MessageSid: `SM${"1".repeat(32)}` };
      expect((await inbound(signed("/api/twilio/inbound-sms", params, token))).status).toBe(403);
    }
    expect([twilio.calls, h.keywords]).toEqual([[], []]);
  });
  it.each(["error", "slow"] as const)("Twilio does not give the key (%s): 503 in good time, and Twilio's next try is not held up by it", async (how) => {
    vi.useFakeTimers({ now: Date.parse("2027-01-05T12:00:00Z") });
    twilio.goDown("parent", how);
    const first = text("us", TOLL_FREE, "STOP");
    await vi.advanceTimersByTimeAsync(4_000);
    expect((await first).status).toBe(503);
    expect([h.keywords, h.noted]).toEqual([[], 1]);
    twilio.comeBack();
    expect((await text("us", TOLL_FREE, "STOP")).status).toBe(200);
    expect(h.keywords).toHaveLength(1);
  });
  it("a key replaced at Twilio is read once more and then accepted; the old one no longer is", async () => {
    vi.useFakeTimers({ now: Date.parse("2027-01-05T12:00:00Z"), toFake: ["Date"] });
    await text("us", TOLL_FREE, "STOP");
    const next = "e".repeat(32);
    twilio.tokens.us = next;
    vi.setSystemTime(Date.now() + REREAD_GAP_MS);
    expect((await text("us", TOLL_FREE, "STOP", next)).status).toBe(200);
    vi.setSystemTime(Date.now() + REREAD_GAP_MS);
    expect((await text("us", TOLL_FREE, "STOP", US_SUB_TOKEN)).status).toBe(403);
  });
  it("a flood of badly signed posts for a known account asks Twilio at most once a minute", async () => {
    vi.useFakeTimers({ now: Date.parse("2027-01-05T12:00:00Z"), toFake: ["Date"] });
    await text("us", TOLL_FREE, "STOP");
    const answers = new Set<number>();
    for (let i = 0; i < 50; i += 1) answers.add((await text("us", TOLL_FREE, "STOP", "f".repeat(32))).status);
    expect(answers).toEqual(new Set([403]));
    expect(twilio.calls).toEqual(["parent"]);
    expect(h.keywords).toHaveLength(1);
  });
  it.each(["suspended", "closed"])("a STOP to a %s account counts, the next one right after it too, and the key is not kept", async (state) => {
    h.known.us = state;
    expect((await text("us", TOLL_FREE, "STOP")).status).toBe(200);
    expect((await text("us", TOLL_FREE, "STOP")).status).toBe(200);
    expect([h.keywords.length, twilio.calls]).toEqual([2, ["parent", "parent"]]);
    expect((await text("us", TOLL_FREE, "STOP", CA_SUB_TOKEN)).status).toBe(403);
    expect(h.keywords).toHaveLength(2);
  });
});

describe("a text that no try could check is read from Twilio afterwards", () => {
  const NOW = Date.parse("2027-01-05T12:00:00Z");
  const sid = (n: number) => `SM${String(n).padStart(32, "0")}`;
  const arrives = (n: number, body: string, minutesAgo: number, over: Partial<(typeof twilio.inbox)[number]> = {}) =>
    void twilio.inbox.push({ account: "us", sid: sid(n), from: CLIENT, to: TOLL_FREE, body, at: new Date(NOW - minutesAgo * 60_000).toISOString(), ...over });
  const run = async (auth = "Bearer cron") => {
    const res = await recover(new Request("https://hone.care/api/cron/sms-inbound-recovery", { headers: { authorization: auth } }));
    return { status: res.status, body: await res.json() };
  };
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("CRON_SECRET", "cron");
    h.due = { from: "2027-01-05T00:00:00Z", marked: true };
  });
  it("leaves a missed opt-out open when only part of its origin could be read", async () => {
    arrives(1, "LEAVE", 15, { from: "unavailable" });
    arrives(2, "START", 10);
    expect((await run()).body).toMatchObject({ incomplete: 1, recovered: 0, startsLeft: 0 });
    expect(h.finished).toEqual([]);
    expect(h.receipts.size).toBe(0);
    expect(h.told).toMatchObject([{ event: "sms_inbound_not_recovered", severity: "critical" }]);
    expect(JSON.stringify(h.told)).not.toContain("unavailable");
    expect([h.keywords, twilio.sent]).toEqual([[], []]);
    twilio.inbox[0].from = CLIENT;
    h.due = { from: "2027-01-05T00:00:00Z", marked: true };
    expect((await run()).body).toMatchObject({ incomplete: 0, recovered: 1, startsLeft: 1 });
    expect(h.finished).toHaveLength(1);
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    expect(twilio.sent).toEqual([]);
  });
  it("never requires a phone for unrelated chatter in an otherwise complete list", async () => {
    arrives(1, "Thanks", 15, { from: "unavailable" });
    arrives(2, "STOP", 10);
    expect((await run()).body).toMatchObject({ incomplete: 0, recovered: 1, startsLeft: 0 });
    expect(h.finished).toHaveLength(1);
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    expect(twilio.sent).toEqual([]);
  });
  it("only the scheduler may start it", async () => {
    expect((await run("Bearer other")).status).toBe(401);
    expect(twilio.calls).toEqual([]);
  });
  it("a STOP whose every try failed is recorded once, an operator is told, and the next round finds nothing left", async () => {
    h.due = null;
    twilio.goDown("parent", "error");
    for (let i = 0; i < 4; i += 1) expect((await text("us", TOLL_FREE, "STOP")).status).toBe(503);
    arrives(1, "STOP", 2);
    twilio.comeBack();
    expect(await run()).toEqual({ status: 200, body: { ok: true, accounts: 1, recovered: 1, startsLeft: 0, incomplete: 0 } });
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    expect(h.told).toMatchObject([{ event: "sms_inbound_recovered", severity: "warning" }]);
    expect(h.finished).toHaveLength(1);
    h.due = { from: "2027-01-05T00:00:00Z", marked: true };
    expect((await run()).body).toMatchObject({ recovered: 0, incomplete: 0 });
    expect(h.keywords).toHaveLength(1);
  });
  it("a forged STOP is never obeyed: Hone reads the account's list, and the text is not there", async () => {
    h.due = null;
    twilio.goDown("parent", "error");
    expect((await text("us", TOLL_FREE, "STOP", "f".repeat(32))).status).toBe(503);
    twilio.comeBack();
    expect((await run()).body).toMatchObject({ ok: true, accounts: 1, recovered: 0, incomplete: 0 });
    expect(h.keywords).toEqual([]);
  });
  it.each(["suspended", "closed"])("a %s account's STOP is recovered as well", async (state) => {
    h.known.us = state;
    arrives(1, "STOP", 5);
    expect((await run()).body).toMatchObject({ recovered: 1 });
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
  });
  it.each([
    ["STOP, then START", ["STOP", "START"], ["stop"]],
    ["START, then STOP", ["START", "STOP"], ["stop"]],
  ] as const)("%s, both missed: each STOP needs a receipt even when a restart came later", async (_name, bodies, kinds) => {
    bodies.forEach((body, i) => arrives(i, body, 10 - i));
    await run();
    expect(h.keywords.map((k) => k.kind)).toEqual(kinds);
    expect(h.receipts).toEqual(new Set([sid(0), sid(1)]));
    expect(h.finished).toHaveLength(1);
  });
  it.each([
    ["STOP", "START"],
    ["REVOKE", "UNSTOP"],
    ["stop texting me", "START"],
  ])("W4: a missed %s stays effective despite a later %s to a released number", async (optOut, restart) => {
    h.assignment = "released";
    arrives(1, optOut, 10);
    arrives(2, restart, 5);
    expect((await run()).body).toMatchObject({ recovered: 1, startsLeft: 0, incomplete: 0 });
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    expect(h.receipts.has(sid(1))).toBe(true);
    expect(h.receipts.has(sid(2))).toBe(true);
    expect(h.finished).toHaveLength(1);
    h.due = { from: "2027-01-05T00:00:00Z", marked: true };
    expect((await run()).body).toMatchObject({ recovered: 0, startsLeft: 0, incomplete: 0 });
    expect(h.keywords).toHaveLength(1);
  });
  it("W4: a receipted STOP and restart remain settled after release", async () => {
    h.assignment = "released";
    arrives(1, "STOP", 12);
    h.receipts.add(sid(1));
    arrives(2, "START", 10);
    h.receipts.add(sid(2));
    arrives(3, "UNSTOP", 5);
    expect((await run()).body).toMatchObject({ recovered: 0, startsLeft: 0, incomplete: 0 });
    expect(h.keywords).toEqual([]);
    expect(h.finished).toHaveLength(1);
  });
  it("W4: an unreadable assignment cannot clear recovery when a restart could hide a STOP", async () => {
    h.assignment = "unreadable";
    arrives(1, "STOP", 10);
    arrives(2, "START", 5);
    expect((await run()).body).toMatchObject({ recovered: 0, incomplete: 1 });
    expect(h.finished).toEqual([]);
    expect(h.keywords).toEqual([]);
  });
  it.each(["START", "UNSTOP"])("a missed %s is consumed without undoing a later STOP", async (word) => {
    arrives(1, word, 10);
    arrives(2, "STOP", 5);
    h.receipts.add(sid(2));
    expect((await run()).body).toMatchObject({ recovered: 0, startsLeft: 0, incomplete: 0 });
    expect(h.receipts.has(sid(1))).toBe(true);
    expect(await (await text("us", TOLL_FREE, word, US_SUB_TOKEN, sid(1))).text()).toBe(SILENT);
    expect(h.keywords).toEqual([]);
  });
  it.each(["STOP", "REVOKE", "stop texting me"])("a missing %s still needs a receipt after a recorded restart, then a fresh START works", async (word) => {
    arrives(1, word, 10);
    arrives(2, "UNSTOP", 5);
    h.receipts.add(sid(2));
    expect((await run()).body).toMatchObject({ recovered: 1, incomplete: 0 });
    expect(h.receipts).toEqual(new Set([sid(1), sid(2)]));
    expect(h.finished).toHaveLength(1);
    expect(await (await text("us", TOLL_FREE, "UNSTOP", US_SUB_TOKEN, sid(2))).text()).toBe(SILENT);
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    h.resumes = true;
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "true");
    expect(await (await text("us", TOLL_FREE, "START")).text()).toContain("<Message>");
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }, { sender: TOLL_FREE, kind: "start" }]);
  });
  it("reconciles all STOPs, including earlier ones and one tied in time with a restart", async () => {
    arrives(1, "STOP", 10);
    arrives(2, "START", 8);
    arrives(3, "REVOKE", 6);
    arrives(4, "UNSTOP", 6);
    arrives(5, "stop texting me", 4);
    h.receipts.add(sid(5));
    expect((await run()).body).toMatchObject({ recovered: 2, startsLeft: 0, incomplete: 0 });
    expect(h.receipts).toEqual(new Set([1, 2, 3, 4, 5].map(sid)));
    expect(h.finished).toHaveLength(1);
    expect(h.keywords.map((k) => k.kind)).toEqual(["stop", "stop"]);
  });
  it.each([
    "REVOKE", "OPTOUT", "UNSUBSCRIBE", "QUIT", "END", "STOP", "STOPALL", "CANCEL",
    "ARRET", "arrêt", " Arre\u0302t!! ", " Leave. ", "Please stop",
  ])("holds a missed %j through a later restart and replay", async (word) => {
    arrives(1, word, 10);
    arrives(2, "UNSTOP", 5);
    expect((await run()).body).toMatchObject({ recovered: 1, startsLeft: 1, incomplete: 0 });
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    expect(h.receipts).toEqual(new Set([sid(1), sid(2)]));
    h.due = { from: "2027-01-05T00:00:00Z", marked: true };
    expect((await run()).body).toMatchObject({ recovered: 0, startsLeft: 0, incomplete: 0 });
    expect(h.keywords).toHaveLength(1);
    expect(twilio.sent).toEqual([]);
  });
  it.each([
    ["missing content", { body: "" }],
    ["only whitespace", { body: " \t " }],
    ["missing identity", { sid: "" }],
    ["missing origin", { from: "" }],
    ["unidentified origin", { from: "unavailable" }],
    ["incomplete phone", { from: "+12" }],
    ["missing direction", { direction: "" }],
  ] as const)("a gap in the provider record stays open for %s", async (_issue, patch) => {
    arrives(1, "Thanks", 9);
    arrives(2, "START", 7);
    arrives(3, "STOP", 4, patch);
    expect((await run()).body).toMatchObject({ incomplete: 1 });
    expect(h.finished).toEqual([]);
    expect(h.keywords).toEqual([]);
    expect(h.receipts.size).toBe(0);
    expect(h.told).toMatchObject([{ event: "sms_inbound_not_recovered", severity: "critical" }]);
    expect(twilio.sent).toEqual([]);
  });
  it.each([undefined, false, 0, ""])("a missing or malformed next-page reference %j never finishes a scan", async (cursor) => {
    arrives(1, "Thanks", 9);
    vi.stubGlobal("fetch", async (...args: Parameters<typeof twilio.fetch>) => {
      const list = await twilio.fetch(...args);
      if (!String(args[0]).includes("/Messages.json")) return list;
      return Response.json({ ...await list.json(), next_page_uri: cursor });
    });
    expect((await run()).body).toMatchObject({ incomplete: 1 });
    expect([h.keywords, h.finished, twilio.sent]).toEqual([[], [], []]);
  });
  it("an empty picture with a valid media count never hides the next withdrawal", async () => {
    arrives(1, "", 8);
    arrives(2, "STOP", 6);
    vi.stubGlobal("fetch", async (...args: Parameters<typeof twilio.fetch>) => {
      const list = await twilio.fetch(...args);
      if (!String(args[0]).includes("/Messages.json")) return list;
      const page = await list.json();
      page.messages[0].num_media = "1";
      return Response.json(page);
    });
    expect((await run()).body).toMatchObject({ recovered: 1, incomplete: 0 });
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
    expect(h.finished).toHaveLength(1);
  });
  it("does not advance past a missed STOP hidden by a later receipt when recording fails", async () => {
    arrives(1, "STOP", 10);
    arrives(2, "START", 5);
    h.receipts.add(sid(2));
    h.recordFails = true;
    expect((await run()).body).toMatchObject({ recovered: 0, incomplete: 1 });
    expect(h.finished).toEqual([]);
  });
  it("does not advance past an unrecordable restart to a released number", async () => {
    h.assignment = "released";
    arrives(1, "UNSTOP", 10);
    h.recordFails = true;
    expect((await run()).body).toMatchObject({ recovered: 0, incomplete: 1 });
    expect(h.finished).toEqual([]);
  });
  it("a STOP that arrives while an older START is being recovered stands", async () => {
    arrives(1, "START", 10);
    vi.stubGlobal("fetch", async (...args: Parameters<typeof twilio.fetch>) => {
      const list = await twilio.fetch(...args);
      if (h.keywords.length === 0 && String(args[0]).includes("/Messages.json")) await text("us", TOLL_FREE, "STOP");
      return list;
    });
    await run();
    expect(h.keywords).toEqual([{ sender: TOLL_FREE, kind: "stop" }]);
  });
  it("a missed START has no effect; the operator hears of it once and the reading is finished", async () => {
    arrives(1, "START", 10);
    expect((await run()).body).toEqual({ ok: true, accounts: 1, recovered: 0, startsLeft: 1, incomplete: 0 });
    h.due = { from: "2027-01-05T00:00:00Z", marked: true };
    await run();
    expect([h.keywords, h.finished.length]).toEqual([[], 2]);
    expect(h.told).toMatchObject([{ event: "sms_inbound_recovered", severity: "warning", safeDetails: { recovered: 0, starts_left: 1 } }]);
    expect(new Set(h.told.map((a) => a.dedupeKey)).size).toBe(1);
    expect(h.told[0].dedupeKey).toBeTruthy();
  });
  it("other words, texts Hone sent itself and other numbers are left alone; every page of the list is read", async () => {
    arrives(1, "thanks", 9);
    arrives(2, "STOP", 8, { direction: "outbound-api" });
    arrives(3, "STOP", 8, { to: "+18445550999" });
    for (let n = 4; n < 9; n += 1) arrives(n, "STOP", 7, { from: `+1604555010${n}` });
    expect((await run()).body).toMatchObject({ recovered: 5 });
    expect(h.keywords).toHaveLength(5);
  });
  it("a text of the last minute is left to its own way, and looked at again soon", async () => {
    arrives(1, "STOP", 0.5);
    expect((await run()).body).toMatchObject({ recovered: 0, incomplete: 0 });
    expect([h.keywords, h.finished, h.alerts]).toEqual([[], [], []]);
  });
  it.each([["the key", "parent"], ["the list", "us"]] as const)("Twilio does not give %s: nothing is finished, and one alert a day goes out for a marked account", async (_name, account) => {
    arrives(1, "STOP", 5);
    twilio.goDown(account, "error");
    expect((await run()).body).toMatchObject({ recovered: 0, incomplete: 1 });
    h.due = { from: "2027-01-05T00:00:00Z", marked: true };
    await run();
    expect(h.finished).toEqual([]);
    expect(h.told.map((a) => [a.event, a.severity])).toEqual(Array(2).fill(["sms_inbound_not_recovered", "critical"]));
    expect(new Set(h.told.map((a) => a.dedupeKey)).size).toBe(1);
    h.told.length = 0;
    h.due = { from: "2027-01-05T00:00:00Z", marked: false };
    await run();
    expect(h.told).toEqual([]);
  });
  it("a STOP that Hone cannot record stays open, and the operator is told", async () => {
    arrives(1, "STOP", 5);
    h.recordFails = true;
    expect((await run()).body).toMatchObject({ recovered: 0, incomplete: 1 });
    expect(h.finished).toEqual([]);
    expect(h.alerts).toContain("sms_inbound_not_recovered");
  });
  it("prints no number, text, account or key", async () => {
    arrives(1, "STOP", 5);
    twilio.goDown("us", "error");
    await run();
    twilio.comeBack();
    h.due = { from: "2027-01-05T00:00:00Z", marked: true };
    await run();
    const printed = JSON.stringify([...vi.mocked(console.error).mock.calls, ...vi.mocked(console.log).mock.calls]);
    expect(printed).not.toMatch(/\+1\d{10}|AC[0-9a-f]{32}|"[0-9a-f]{32}"/);
  });
});
