import { readFileSync } from "node:fs";
import { waitlistSmsEligibilitySkip } from "@/lib/waitlist/prospect-sms-consent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HONE_OPEN_ENV, LEGACY_SID } from "@/tests/fixtures/twilio-accounts";
import { pagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
import { withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";
import {
  FREE_TEXT_STOP_EMAIL_REPLY,
  freeTextStopReply,
  START_RESUMED_REPLY,
  START_STILL_BLOCKED_REPLY,
  startBothResumedReply,
  startEmailOnlyKeptReply,
  startWaitlistResumedReply,
} from "@/lib/sms/appointment-sms-copy";
const h = vi.hoisted(() => ({
  newAccount: true,
  numberOwner: "same" as "same" | "different" | "unreadable",
  validSignature: true,
  wrongStudio: false,
  remindersOff: false,
  keywordAnswer: "recorded" as string | null,
  keywordError: false,
  signedArgs: [] as Array<Record<string, unknown>>,
  signedReplies: [] as Array<{ data: unknown; error: unknown } | "disconnect">,
  ledgerAbsent: false,
  calls: [] as string[],
  keywordArgs: [] as Array<Record<string, unknown>>,
  alerts: [] as Array<Record<string, unknown>>,
  alertThrows: false,
  clients: [] as Array<{ id: string; studio_id: string; phone: string | null; sms_opted_out_at: string | null; sms_opt_out_source?: string }>,
  clientsScanFails: false,
  prospectsScanFails: false,
  twilioStops: { ok: true, stopSids: [], complete: true } as { ok: true; stopSids: string[]; complete: boolean } | { ok: false },
  unrecorded: [] as string[],
  stamps: [] as Array<Record<string, unknown>>,
  prospects: [] as Array<{ id: string; studio_id: string; phone: string | null; sms_opted_out_at: string | null }>,
  suppressArgs: [] as Array<Record<string, unknown>>,
  suppressError: false,
  stopState: { occurred_at: "2026-12-05T10:00:00.123+00:00", lifted: false } as { occurred_at: string; lifted: boolean } | null,
  phoneRows: [] as Array<Record<string, unknown>>,
  signedHistoryPhone: null as string | null,
  keywords: [] as Array<{ sender: string | null; last_stop_at: string | null; last_start_at: string | null }>,
  purposesByStudio: {} as Record<string, string[]>,
  senders: {} as Record<string, string | "fail">,
  notAllowlisted: new Set<string>(),
  waitlistRows: [] as Array<Record<string, unknown>>,
  waitlistTextDisabled: false,
  waitlistAgreementError: false,
  waitlistDetailQueries: [] as Array<{ studio: unknown; phone: unknown; columns: string }>,
  waitlistArgs: [] as Array<Record<string, unknown>>,
  waitlistError: false,
  helpStudio: null as string | null,
  pausedStudios: new Set<string>(),
  unverifiedStudios: new Set<string>(),
  holdArgs: [] as Array<Record<string, unknown>>,
  holdError: false,
}));
vi.mock("@/lib/sms/studio-allowlist", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-allowlist")>();
  const listed = (id: unknown) => typeof id === "string" && !h.notAllowlisted.has(id);
  return { ...real, studioMaySendSms: listed, sharedSenderPermission: (id: unknown) => (listed(id) ? "allowed" : "not_listed") };
});
vi.mock("@/lib/sms/twilio", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/twilio")>();
  return { ...real, validateTwilioFormRequest: () => h.validSignature, readProviderStops: async () => h.twilioStops };
});
vi.mock("@/lib/sms/subaccount-key", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/subaccount-key")>()),
  subaccountKey: async () => ({ ok: true, authToken: "token", justRead: true, studioId: null, state: "active" }),
}));
vi.mock("@/lib/sms/webhook-account", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/webhook-account")>();
  const webhookSigner: typeof real.webhookSigner = async (post) => {
    const signer = await real.webhookSigner(post);
    return signer.ok && h.newAccount ? { ...signer, account: { owner: "hone", accountSid: `AC${"5".repeat(32)}` } } : signer;
  };
  return { ...real, webhookSigner, webhookNumberOwner: async () => h.numberOwner };
});
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: (input: Record<string, unknown>) => {
    h.alerts.push(input);
    if (h.alertThrows) throw new Error("alert sink down");
    return Promise.resolve();
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const page = () => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "not", "is", "order", "limit", "gt", "eq", "range"]) b[m] = () => b;
      b.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r);
      return b;
    };
    const clientSource = pagedSource(() => h.clients, { fail: () => h.clientsScanFails });
    const prospectSource = pagedSource(() => h.prospects, { fail: () => h.prospectsScanFails });
    return {
      from(table: string) {
        h.calls.push(`from:${table}`);
        if (table === "studios") {
          let id: unknown;
          const b = {
            select: () => b,
            eq: (column: string, value: unknown) => {
              if (column === "id") id = value;
              return b;
            },
            maybeSingle: () => Promise.resolve({ data: {
              id: h.wrongStudio ? "other" : id,
              send_confirmation_sms: true,
              send_24h_sms_reminders: !h.remindersOff,
              send_2h_sms_reminders: !h.remindersOff,
              send_waitlist_invitation_sms: !h.waitlistTextDisabled,
            }, error: null }),
          };
          return b;
        }
        if (table === "new_client_waitlist_entries") {
          // As in production: service_role holds no privilege on the table (0185), so a direct read is refused.
          h.waitlistDetailQueries.push({ studio: null, phone: null, columns: "direct" });
          const refused = Promise.resolve({ data: null, error: { code: "42501", message: "permission denied for table new_client_waitlist_entries" } });
          const b: Record<string, unknown> = {};
          for (const m of ["select", "eq", "not", "order", "gt"]) b[m] = () => b;
          b.limit = () => refused;
          b.then = (r: (v: unknown) => unknown) => refused.then(r);
          return b;
        }
        const b = table === "clients" ? { ...clientSource.query() } : page();
        if (table === "clients") {
          const scanSelect = b.select as (cols: string) => unknown;
          b.select = (cols: string) => {
            if (!cols.startsWith("id, studio_id, sms_consent_at")) return scanSelect(cols);
            const chain: Record<string, unknown> = {};
            chain.eq = () => chain;
            chain.limit = () => Promise.resolve({ data: h.phoneRows.map((row, i) => ({ id: `c${i}`, ...row })), error: null });
            return chain;
          };
        }
        b.update = (payload: Record<string, unknown>) => {
          h.calls.push(`update:${table}`);
          h.stamps.push(payload);
          return page();
        };
        b.insert = () => {
          h.calls.push(`insert:${table}`);
          return Promise.resolve({ error: null });
        };
        return b;
      },
      rpc(fn: string, args: Record<string, unknown>) {
        h.calls.push(`rpc:${fn}`);
        if (fn === "record_signed_sms_keyword") {
          h.signedArgs.push(args);
          const reply = h.signedReplies.shift();
          if (reply === "disconnect") throw new Error("transport lost");
          return reply ? Promise.resolve(reply) : Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function public.record_signed_sms_keyword(p_kind, p_phone) in the schema cache", hint: null } });
        }
        if (fn === "unrecorded_twilio_messages") return Promise.resolve({ data: (args.p_message_sids as string[]).filter((sid) => h.unrecorded.includes(sid)), error: null });
        if (fn === "sms_stop_event_state") return Promise.resolve({ data: h.stopState, error: null });
        if (fn === "resolve_approved_studio_sms_sender") {
          if (h.pausedStudios.has(args.p_studio_id as string) || h.unverifiedStudios.has(args.p_studio_id as string)) {
            return Promise.resolve({ data: [], error: null });
          }
          const number = h.senders[args.p_studio_id as string];
          if (number === "fail") return Promise.resolve({ data: null, error: { code: "XX" } });
          return Promise.resolve({ data: number ? [{ messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: number }] : [], error: null });
        }
        if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: h.pausedStudios.has(args.p_studio_id as string) }, error: null });
        if (fn === "sms_legacy_stop_sender") return Promise.resolve({ data: { sender: null }, error: null });
        if (fn === "shared_texting_state") return Promise.resolve({ data: [{ state: "off", by_itself: true }], error: null });
        if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve({ data: false, error: null });
        if (fn === "waitlist_prospect_suppression_candidates") return prospectSource.query();
        if (fn === "waitlist_start_reply_entries") {
          h.waitlistArgs.push(args);
          return Promise.resolve(h.waitlistError ? { data: null, error: { code: "XX" } } : {
            data: h.waitlistRows.map((row) => ({
              studio_id: row.studio_id, phone: row.phone, sms_consent_at: row.sms_consent_at, sms_opted_out_at: row.sms_opted_out_at,
              email_only: row.email_only === true, entry_id: row.id, sms_consent_text_version: row.sms_consent_text_version,
            })),
            error: null,
          });
        }
        if (fn === "waitlist_sms_reconsent_entry") {
          const row = h.waitlistRows.find((r) => r.id === args.p_entry_id && r.studio_id === args.p_studio_id);
          return Promise.resolve({ data: row ? [{ entry_id: row.id, phone: row.phone, sms_consent: row.sms_consent_at !== null }] : [], error: null });
        }
        if (fn === "waitlist_sms_reconsent_state") {
          const row = h.waitlistRows.find((r) => r.id === args.p_entry_id && r.studio_id === args.p_studio_id);
          return Promise.resolve({ data: { paused: false, nonce_used: false, email_only: row?.email_only === true }, error: null });
        }
        if (fn === "waitlist_sms_texts_agreement_sender") {
          const row = h.waitlistRows.find((r) => r.id === args.p_entry_id && r.studio_id === args.p_studio_id);
          return Promise.resolve({ data: row?.agreement_sender ?? null, error: h.waitlistAgreementError ? { code: "XX" } : null });
        }
        if (fn === "sms_help_studio_for_number") {
          return Promise.resolve({ data: h.helpStudio ? [{ studio_name: h.helpStudio, display_name: null, help_contact: null }] : [], error: null });
        }
        if (fn === "suppress_waitlist_prospects") {
          h.suppressArgs.push(args);
          if (h.suppressError) return Promise.resolve({ data: null, error: { code: "08006" } });
          return Promise.resolve({ data: (args.p_entry_ids as string[]).map((id) => ({ stamped_id: id })), error: null });
        }
        if (fn === "sms_client_consent_version") return Promise.resolve({ data: "appointment_sms_consent_v2", error: null });
        if (fn === "sms_send_permission_facts") {
          const studio = args.p_studio_id as string | null;
          return Promise.resolve({
            data: {
              phone: h.signedHistoryPhone ?? FROM_E164,
              ...(h.signedHistoryPhone && !studio && !args.p_row_stop_at ? { shared_stop_accounts: [] } : {}),
              purposes: studio ? (h.purposesByStudio[studio] ?? []) : [],
              consents: [],
              unworded_consent: false,
              keywords: withRowStampFacts(h.keywords, args.p_row_stop_at),
            },
            error: null,
          });
        }
        if (h.ledgerAbsent && ["record_sms_keyword", "sms_send_permission_facts", "sms_stop_event_state"].includes(fn)) {
          return Promise.resolve({
            data: null,
            error: { code: "PGRST202", message: `Could not find the function public.${fn}(p_kind, p_message_sid, p_phone, p_sender) in the schema cache`, hint: null, details: "Searched for the function public." + fn },
          });
        }
        if (fn === "record_sms_stop_holds") {
          h.holdArgs.push(args);
          if (h.holdError) return Promise.resolve({ data: null, error: { code: "08006" } });
          return Promise.resolve({ data: (args.p_client_ids as string[]).length + (args.p_entry_ids as string[]).length, error: null });
        }
        if (fn === "record_sms_keyword") {
          h.keywordArgs.push(args);
          return Promise.resolve(h.keywordError ? { data: null, error: { code: "XX" } } : { data: h.keywordAnswer, error: null });
        }
        return page();
      },
    };
  },
}));
const FROM_E164 = "+16475551234";
const { POST } = await import("@/app/api/twilio/inbound-sms/route");
const FROM = "+16475551234";
const TO = "+16045550100";
const say = (Body: string, MessageSid: string | null = "SM1", From = FROM, To = TO, OptOutType?: string) =>
  POST(
    new Request("https://hone.care/api/twilio/inbound-sms", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "sig" },
      body: new URLSearchParams({ From, To, Body, ...(MessageSid === null ? {} : { MessageSid }), ...(OptOutType === undefined ? {} : { OptOutType }) }).toString(),
    }) as never,
  );
beforeEach(() => {
  vi.stubEnv("TWILIO_ACCOUNT_SID", LEGACY_SID);
  process.env.TWILIO_AUTH_TOKEN = "token";
  for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
  h.newAccount = true;
  h.numberOwner = "same";
  h.notAllowlisted = new Set();
  h.validSignature = true;
  h.wrongStudio = false;
  h.remindersOff = false;
  h.keywordAnswer = "recorded";
  h.keywordError = false;
  h.signedArgs = [];
  h.signedReplies = [];
  h.ledgerAbsent = false;
  h.calls = [];
  h.keywordArgs = [];
  h.alerts = [];
  h.alertThrows = false;
  h.clients = [];
  h.clientsScanFails = false;
  h.stamps = [];
  h.prospects = [];
  h.twilioStops = { ok: true, stopSids: [], complete: true };
  h.unrecorded = [];
  h.suppressArgs = [];
  h.suppressError = false;
  h.stopState = { occurred_at: "2026-12-05T10:00:00.123+00:00", lifted: false };
  h.phoneRows = [];
  h.signedHistoryPhone = null;
  h.keywords = [];
  h.purposesByStudio = {};
  h.senders = { s1: TO };
  h.waitlistRows = [];
  h.waitlistTextDisabled = false;
  h.waitlistAgreementError = false;
  h.waitlistDetailQueries = [];
  h.waitlistArgs = [];
  h.waitlistError = false;
  h.helpStudio = null;
  h.pausedStudios = new Set();
  h.unverifiedStudios = new Set();
  h.holdArgs = [];
  h.holdError = false;
  h.prospectsScanFails = false;
  h.clientsScanFails = false;
  process.env.TWILIO_FROM_NUMBER = TO;
  delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
describe("phone-hash keys (no env var in the same deploy)", () => {
  const withEnv = async (keys: string | undefined, active: string | undefined, run: () => Promise<void>) => {
    const saved = [process.env.SMS_PHONE_HASH_KEYS, process.env.SMS_PHONE_HASH_ACTIVE_KEY];
    if (keys === undefined) delete process.env.SMS_PHONE_HASH_KEYS;
    else process.env.SMS_PHONE_HASH_KEYS = keys;
    if (active === undefined) delete process.env.SMS_PHONE_HASH_ACTIVE_KEY;
    else process.env.SMS_PHONE_HASH_ACTIVE_KEY = active;
    try {
      await run();
    } finally {
      process.env.SMS_PHONE_HASH_KEYS = saved[0];
      process.env.SMS_PHONE_HASH_ACTIVE_KEY = saved[1];
    }
  };
  it("no key at all is plaintext mode: a STOP is recorded with #1941's arguments only and answers 200", async () => {
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    await withEnv(undefined, undefined, async () => {
      const res = await say("STOP");
      expect(res.status).toBe(200);
      expect(h.keywordArgs).toEqual([{ p_sender: TO, p_phone: FROM, p_kind: "stop", p_message_sid: "SM1" }]);
      expect(h.stamps).toEqual([expect.objectContaining({ sms_opt_out_source: "twilio_stop" })]);
    });
  });
  it("half a key: a STOP answers 500 (the provider retries it) and calls no ledger command, but still stamps the matching rows", async () => {
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    await withEnv(process.env.SMS_PHONE_HASH_KEYS, undefined, async () => {
      const res = await say("STOP");
      expect(res.status).toBe(500);
      expect(h.keywordArgs).toEqual([]);
      expect(h.calls).not.toContain("rpc:record_sms_keyword");
      expect(h.stamps).toEqual([expect.objectContaining({ sms_opt_out_source: "twilio_stop" })]);
    });
  });
  it("half a key: a free-text opt-out is the same, 500 and nothing recorded", async () => {
    await withEnv(process.env.SMS_PHONE_HASH_KEYS, undefined, async () => {
      expect((await say("Stop texting me")).status).toBe(500);
      expect(h.keywordArgs).toEqual([]);
    });
  });
  it("half a key: a START is not recorded (the person stays stopped, fail closed), raises an alert, and lifts nothing", async () => {
    await withEnv(undefined, process.env.SMS_PHONE_HASH_ACTIVE_KEY, async () => {
      const res = await say("START", "SM9");
      expect(res.status).toBe(200);
      expect(h.keywordArgs).toEqual([]);
      expect(h.alerts.map((a) => a.event)).toEqual(["twilio_inbound_start_record_failed"]);
      expect(h.calls.filter((c) => c.startsWith("update:") || c.startsWith("insert:"))).toEqual([]);
    });
  });
});
describe("STOP", () => {
  for (const body of ["STOP", "Stop.", "STOP!", "optout", "REVOKE"]) {
    it(`"${body}" is recorded for (To, From) with its MessageSid FIRST, then the existing row stamps run`, async () => {
      const res = await say(body);
      expect(res.status).toBe(200);
      expect(h.keywordArgs).toEqual([expect.objectContaining({ p_sender: TO, p_phone: FROM, p_kind: "stop", p_message_sid: "SM1" })]);
      expect(h.calls.slice(0, 2)).toEqual(["rpc:record_signed_sms_keyword", "rpc:record_sms_keyword"]);
      expect(h.calls).toContain("from:clients");
    });
  }
  it("a ledger failure still stamps the matching client and waitlist rows, then answers 500 so Twilio retries", async () => {
    h.keywordError = true;
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    h.prospects = [{ id: "p1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    const res = await say("STOP");
    expect(res.status).toBe(500);
    expect(h.calls.slice(0, 2)).toEqual(["rpc:record_signed_sms_keyword", "rpc:record_sms_keyword"]);
    expect(h.stamps).toEqual([expect.objectContaining({ sms_opt_out_source: "twilio_stop" })]);
    expect(h.suppressArgs.map((a) => a.p_entry_ids)).toEqual([["p1"]]);
    expect(h.calls).not.toContain("rpc:sms_stop_event_state");
  });
  it("a ledger failure on a free-text opt-out also stamps the rows and answers 500 with no reply text", async () => {
    h.keywordError = true;
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    const res = await say("Stop texting me");
    expect(res.status).toBe(500);
    expect(h.stamps).toHaveLength(1);
    expect(await res.text()).not.toContain("<Message>");
  });
  it("a retried STOP (duplicate MessageSid) still runs the row stamps, so a failed first pass is completed", async () => {
    h.keywordAnswer = "duplicate";
    const res = await say("STOP");
    expect(res.status).toBe(200);
    expect(h.calls).toContain("from:clients");
  });
});
describe("a STOP the ledger could not record holds every row with the number", () => {
  const LIFTED_STAMP = "2026-12-01T09:00:00.000Z";
  const rows = () => {
    h.clients = [
      { id: "c-lifted", studio_id: "s1", phone: FROM, sms_opted_out_at: LIFTED_STAMP, sms_opt_out_source: "twilio_stop" },
      { id: "c-fresh", studio_id: "s2", phone: "(647) 555-1234", sms_opted_out_at: null },
      { id: "c-other", studio_id: "s1", phone: "+16475559999", sms_opted_out_at: null },
    ];
    h.prospects = [
      { id: "p-lifted", studio_id: "s1", phone: FROM, sms_opted_out_at: LIFTED_STAMP },
      { id: "p-other", studio_id: "s1", phone: "+16475559999", sms_opted_out_at: null },
    ];
  };
  for (const body of ["STOP", "Stop texting me"]) {
    it(`"${body}" after a START, ledger write failing: the already-stamped rows are held too, the alert is raised, and Twilio is asked to retry`, async () => {
      rows();
      h.keywordError = true;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-05T09:59:00.000Z"));
      const res = await say(body, "SMhold1");
      vi.useRealTimers();
      expect(res.status).toBe(500);
      expect(h.holdArgs).toEqual([
        { p_message_sid: "SMhold1", p_held_at: "2026-12-05T09:59:00.000Z", p_client_ids: ["c-fresh", "c-lifted"], p_entry_ids: ["p-lifted"] },
      ]);
      expect(h.stamps).toEqual([{ sms_opted_out_at: "2026-12-05T09:59:00.000Z", sms_opt_out_source: "twilio_stop" }]);
      expect(h.alerts).toEqual([expect.objectContaining({ severity: "warning", event: "twilio_inbound_stop_record_failed", safeDetails: { twilio_message_sid: "SMhold1", held: 3, studio_ids: ["s1", "s2"] } })]);
    });
  }
  const noPhone = (alert: unknown) => {
    const text = JSON.stringify(alert);
    for (const digits of ["6475551234", "5551234", "6475559999"]) expect(text).not.toContain(digits);
  };
  it("the ledger AND the hold both fail: 500, and a critical alert names the MessageSid and studios, never the phone", async () => {
    rows();
    h.keywordError = true;
    h.holdError = true;
    const res = await say("STOP", "SMhold2");
    expect(res.status).toBe(500);
    expect(h.alerts).toEqual([expect.objectContaining({ severity: "critical", event: "twilio_inbound_stop_record_failed", safeDetails: { twilio_message_sid: "SMhold2", held: null, studio_ids: ["s1", "s2"], fallback_stamp_at: h.stamps[0].sms_opted_out_at } })]);
    noPhone(h.alerts);
  });
  it("the ledger write AND the client scan fail: no silent empty list; the entries are held, 500, and the alert is critical", async () => {
    rows();
    h.keywordError = true;
    h.clientsScanFails = true;
    const res = await say("STOP", "SMhold3");
    expect(res.status).toBe(500);
    expect(h.holdArgs).toEqual([expect.objectContaining({ p_message_sid: "SMhold3", p_client_ids: [], p_entry_ids: ["p-lifted"] })]);
    expect(h.alerts).toEqual([
      expect.objectContaining({ severity: "critical", event: "twilio_inbound_stop_record_failed", safeDetails: { twilio_message_sid: "SMhold3", held: 1, studio_ids: ["s1"], client_scan_failed: true, fallback_stamp_at: h.holdArgs[0].p_held_at } }),
    ]);
    noPhone(h.alerts);
  });
  it("the ledger write AND the waitlist scan fail: 500, and the alert is critical", async () => {
    rows();
    h.keywordError = true;
    h.prospectsScanFails = true;
    const res = await say("STOP", "SMhold4");
    expect(res.status).toBe(500);
    expect(h.alerts).toEqual([
      expect.objectContaining({ severity: "critical", safeDetails: { twilio_message_sid: "SMhold4", held: 2, studio_ids: ["s1", "s2"], prospect_scan_failed: true, fallback_stamp_at: h.holdArgs[0].p_held_at } }),
    ]);
    noPhone(h.alerts);
  });
  it("an alert sink that throws does not change the 500", async () => {
    rows();
    h.keywordError = true;
    h.alertThrows = true;
    expect((await say("STOP")).status).toBe(500);
  });
  it("a recorded STOP writes no hold and raises no alert", async () => {
    rows();
    expect((await say("STOP")).status).toBe(200);
    expect(h.holdArgs).toEqual([]);
    expect(h.alerts).toEqual([]);
  });
  it("0410 not applied: no hold is attempted (production's row rule already blocks on any stamp)", async () => {
    rows();
    h.ledgerAbsent = true;
    await say("STOP");
    expect(h.holdArgs).toEqual([]);
  });
});

describe("row stamps follow the ledger STOP", () => {
  const row = () => ({ id: "c1", studio_id: "s1", phone: "(647) 555-1234", sms_opted_out_at: null });
  it("a client row is stamped with the ledger STOP's own time, not the request time", async () => {
    h.clients = [row()];
    const res = await say("STOP");
    expect(res.status).toBe(200);
    expect(h.stamps).toEqual([{ sms_opted_out_at: "2026-12-05T10:00:00.123Z", sms_opt_out_source: "twilio_stop" }]);
  });
  it("a Twilio retry of a STOP that a later START already lifted stamps no client row", async () => {
    h.clients = [row()];
    h.keywordAnswer = "duplicate";
    h.stopState = { occurred_at: "2026-12-05T10:00:00.123+00:00", lifted: true };
    const res = await say("STOP");
    expect(res.status).toBe(200);
    expect(h.stamps).toEqual([]);
  });
  it("a retry of a lifted STOP still finishes the waitlist suppression, at the STOP's own time, and stamps no client row", async () => {
    const prospect = { id: "p1", studio_id: "s1", phone: "(647) 555-1234", sms_opted_out_at: null };
    h.clients = [row()];
    h.prospects = [prospect];
    h.keywordAnswer = "duplicate";
    h.stopState = { occurred_at: "2026-12-05T10:00:00.123+00:00", lifted: true };
    const res = await say("STOP");
    expect(res.status).toBe(200);
    expect(h.stamps).toEqual([]);
    expect(h.suppressArgs).toEqual([{ p_entry_ids: ["p1"], p_opted_at: "2026-12-05T10:00:00.123Z" }]);
  });
  it("a lifted STOP whose waitlist suppression fails answers 500, so Twilio retries it", async () => {
    h.prospects = [{ id: "p1", studio_id: "s1", phone: "(647) 555-1234", sms_opted_out_at: null }];
    h.keywordAnswer = "duplicate";
    h.stopState = { occurred_at: "2026-12-05T10:00:00.123+00:00", lifted: true };
    h.suppressError = true;
    expect((await say("STOP")).status).toBe(500);
  });
});
describe("both accounts honour the same opt-outs and keep their own replies", () => {
  const TODAYS_WORDS = ["STOP", "stop", " Stop ", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"];
  const WIDER = ["STOP!", "Stop.", "OPTOUT", "revoke", "please stop", "Stop texting me", "don't text me", "opt out"];
  const answer = async (body: string) => {
    h.keywordArgs = [];
    h.stamps = [];
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    const res = await say(body);
    return { status: res.status, says: /<Message>/.test(await res.text()), recorded: h.keywordArgs.length, stamped: h.stamps.length };
  };
  it.each(TODAYS_WORDS)("'%s' stops on both accounts, without an answer from Hone", async (body) => {
    for (const newAccount of [false, true]) {
      h.newAccount = newAccount;
      expect(await answer(body)).toEqual({ status: 200, says: false, recorded: 1, stamped: 1 });
    }
  });
  it.each(WIDER)("'%s' stops on both accounts and the shared number stays silent", async (body) => {
    expect(await answer(body)).toMatchObject({ status: 200, recorded: 1, stamped: 1 });
    h.newAccount = false;
    expect(await answer(body)).toEqual({ status: 200, says: false, recorded: 1, stamped: 1 });
  });
  it.each(["unreadable", "different"] as const)("older account, number owner %s: a wider word is not answered, as today, but nothing more is sent to that person", async (owner) => {
    h.newAccount = false;
    h.numberOwner = owner;
    for (const body of WIDER) expect(await answer(body), body).toEqual({ status: 200, says: false, recorded: 1, stamped: 1 });
    h.keywordAnswer = "noop";
    expect(await answer("START")).toEqual({ status: 200, says: false, recorded: 1, stamped: 0 });
    expect(h.keywordArgs).toEqual([{
      p_sender: null, p_phone: FROM, p_kind: "start", p_message_sid: "SM1",
      p_phone_hashes: [{ key_id: "k1", hash: expect.stringMatching(/^[0-9a-f]{64}$/) }],
      p_key_ids: ["k1"], p_active_key_id: "k1",
    }]);
    expect(await answer("thanks")).toMatchObject({ recorded: 0, stamped: 0 });
  });
  it("HELP with a full stop is answered on a new account only", async () => {
    expect((await answer("Help.")).says).toBe(true);
    h.newAccount = false;
    expect((await answer("Help.")).says).toBe(false);
    expect((await answer("help")).says).toBe(true);
  });
});
describe("free-text opt-outs get Hone's own confirmation; keywords do not", () => {
  it.each(["stop texting me", "can you please stop sending me reminders"])("%j on a known sender with no legacy STOP: the 'Reply START' line", async (request) => {
    const xml = await (await say(request)).text();
    expect(xml).toContain(`<Message>${freeTextStopReply("(604) 555-0100")}</Message>`);
    expect(xml).toContain("Reply START to (604) 555-0100 to resubscribe.");
  });
  it("with a legacy (unknown-sender) STOP standing, START could not lift it: the email line, no 'Reply START'", async () => {
    h.keywords = [{ sender: null, last_stop_at: "2026-09-01T00:00:00Z", last_start_at: null }];
    const xml = await (await say("stop texting me")).text();
    expect(xml).toContain(`<Message>${FREE_TEXT_STOP_EMAIL_REPLY}</Message>`);
    expect(xml).not.toContain("Reply START");
  });
  it("on an unusable To (sender unknown): the email line", async () => {
    const res = await POST(
      new Request("https://hone.care/api/twilio/inbound-sms", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "sig" },
        body: new URLSearchParams({ From: FROM, To: "short", Body: "stop texting me", MessageSid: "SM9" }).toString(),
      }) as never,
    );
    expect(await res.text()).toContain(`<Message>${FREE_TEXT_STOP_EMAIL_REPLY}</Message>`);
  });
  it("the keyword STOP keeps the empty response (the carrier confirms it)", async () => {
    expect(await (await say("STOP")).text()).not.toContain("<Message>");
  });
});
describe("STOP from a From the ledger cannot normalize (required test b)", () => {
  it("still stops: the ledger answers nothing_to_stop, the row stamps still run, and the send gate treats that stamp as a STOP", async () => {
    h.keywordAnswer = "nothing_to_stop";
    const res = await POST(
      new Request("https://hone.care/api/twilio/inbound-sms", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "sig" },
        body: new URLSearchParams({ From: "555-0123", To: TO, Body: "STOP", MessageSid: "SM7" }).toString(),
      }) as never,
    );
    expect(res.status).toBe(200);
    expect(h.calls.slice(0, 2)).toEqual(["rpc:record_signed_sms_keyword", "rpc:record_sms_keyword"]);
    expect(h.calls).toContain("from:clients");
  });
  it("a free-text opt-out ('Stop texting me') is a STOP and reaches the ledger", async () => {
    await say("Stop texting me");
    expect(h.keywordArgs).toEqual([expect.objectContaining({ p_sender: TO, p_phone: FROM, p_kind: "stop", p_message_sid: "SM1" })]);
  });
});
describe("START", () => {
  const consentingRow = (studio = "s1", extra: Record<string, unknown> = {}) => ({
    studio_id: studio,
    sms_consent_at: "2026-11-01T00:00:00Z",
    sms_opted_out_at: "2026-12-01T10:00:00Z",
    sms_opt_out_source: "twilio_stop",
    archived_at: null,
    ...extra,
  });
  const lifted = { sender: TO, last_stop_at: "2026-12-01T10:00:00Z", last_start_at: "2026-12-05T10:00:00Z" };
  for (const body of ["START", "unstop", "Start."]) {
    it(`"${body}" writes one ledger START for (To, From) and touches no row (reads only), creates no consent`, async () => {
      h.keywordAnswer = "restored";
      const res = await say(body, "SM2");
      expect(res.status).toBe(200);
      expect(h.keywordArgs).toEqual([expect.objectContaining({ p_sender: TO, p_phone: FROM, p_kind: "start", p_message_sid: "SM2" })]);
      expect(h.calls.filter((c) => c.startsWith("update:") || c.startsWith("insert:"))).toEqual([]);
      expect(h.calls).not.toContain("rpc:record_sms_consent");
    });
  }
  it("restored AND the send verdict reads ok for an agreed purpose: 'Texting is back on'", async () => {
    h.keywordAnswer = "restored";
    h.phoneRows = [consentingRow()];
    h.keywords = [lifted];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    const xml = await (await say("START")).text();
    expect(xml).toContain(`<Message>${START_RESUMED_REPLY}</Message>`);
  });
  it.each([
    ["every STOP is in Hone's list", [], START_RESUMED_REPLY],
    ["one STOP is missing in Hone's list", ["SM1"], START_STILL_BLOCKED_REPLY],
  ] as const)("the reply says what the next text will do when Twilio lists a STOP: %s", async (_name, unrecorded, reply) => {
    h.keywordAnswer = "restored";
    h.phoneRows = [consentingRow()];
    h.keywords = [lifted];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    h.twilioStops = { ok: true, stopSids: ["SM1"], complete: true };
    h.unrecorded = [...unrecorded];
    expect(await (await say("START")).text()).toContain(`<Message>${reply}</Message>`);
  });
  it.each(["wrongStudio", "remindersOff"] as const)("never promises restored reminders for %s", async (failure) => {
    h.keywordAnswer = "restored";
    h.phoneRows = [consentingRow()];
    h.keywords = [lifted];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    h[failure] = true;
    const xml = await (await say("START")).text();
    expect(h.calls).toContain("from:studios");
    if (failure === "wrongStudio") expect(xml).not.toContain("<Message>");
    else expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
    expect(xml).not.toContain(START_RESUMED_REPLY);
  });
  it("a STOP standing on another studio's number does not make START to this number say 'still blocked'", async () => {
    const saved = process.env.TWILIO_FROM_NUMBER;
    delete process.env.TWILIO_FROM_NUMBER;
    delete process.env.TWILIO_MESSAGING_SERVICE_SID;
    try {
      h.keywordAnswer = "restored";
      h.phoneRows = [consentingRow()];
      h.keywords = [lifted, { sender: "+16045550999", last_stop_at: "2026-12-02T00:00:00Z", last_start_at: null }];
      h.purposesByStudio = { s1: ["appointment_reminders"] };
      const xml = await (await say("START")).text();
      expect(xml).toContain(`<Message>${START_RESUMED_REPLY}</Message>`);
    } finally {
      if (saved === undefined) delete process.env.TWILIO_FROM_NUMBER;
      else process.env.TWILIO_FROM_NUMBER = saved;
    }
  });
  it("a START to studio A's number never reads studio B's consent as resumed (B sends from another number)", async () => {
    h.keywordAnswer = "restored";
    h.senders = { s1: TO, s2: "+16045550999" };
    h.phoneRows = [consentingRow("s2")];
    h.keywords = [lifted, { sender: "+16045550999", last_stop_at: "2026-12-01T10:00:00Z", last_start_at: null }];
    h.purposesByStudio = { s2: ["appointment_reminders"] };
    const xml = await (await say("START")).text();
    expect(xml).not.toContain(START_RESUMED_REPLY);
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("a studio with neither an approved sender nor a place on the SMS allowlist is not counted as resumed: the 'can't turn texts back on' line", async () => {
    h.keywordAnswer = "restored";
    h.senders = {};
    h.phoneRows = [consentingRow()];
    h.keywords = [lifted];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    h.notAllowlisted = new Set(["s1"]);
    const xml = await (await say("START")).text();
    expect(xml).not.toContain(START_RESUMED_REPLY);
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("an allowlisted studio with no sender row of its own texts from the shared number, so it is counted as resumed", async () => {
    h.keywordAnswer = "restored";
    h.senders = {};
    h.phoneRows = [consentingRow()];
    h.keywords = [lifted];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    expect(await (await say("START")).text()).toContain(`<Message>${START_RESUMED_REPLY}</Message>`);
  });
  it("a studio off the allowlist that holds its own approved sender is counted as resumed", async () => {
    h.keywordAnswer = "restored";
    h.phoneRows = [consentingRow()];
    h.keywords = [lifted];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    h.notAllowlisted = new Set(["s1"]);
    expect(await (await say("START")).text()).toContain(`<Message>${START_RESUMED_REPLY}</Message>`);
  });
  it("an unreadable approved sender: the read-back fails closed and says nothing", async () => {
    h.keywordAnswer = "restored";
    h.senders = { s1: "fail" };
    h.phoneRows = [consentingRow()];
    h.keywords = [lifted];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    const xml = await (await say("START")).text();
    expect(xml).not.toContain(START_RESUMED_REPLY);
    expect(xml).not.toContain(START_STILL_BLOCKED_REPLY);
  });
  it("restored but a legacy (unknown-sender) STOP still stands: the email line, never 'back on'", async () => {
    h.keywordAnswer = "restored";
    h.phoneRows = [consentingRow()];
    h.keywords = [lifted, { sender: null, last_stop_at: "2026-09-01T00:00:00Z", last_start_at: null }];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    const xml = await (await say("START")).text();
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
    expect(xml).not.toContain(START_RESUMED_REPLY);
  });
  it("restored, but a practitioner-recorded withdrawal at ANOTHER studio blocks every appointment send: the email line, never 'back on'", async () => {
    h.keywordAnswer = "restored";
    h.phoneRows = [consentingRow()];
    h.clients = [{ id: "c-b", studio_id: "s2", phone: FROM, sms_opted_out_at: "2026-11-01T00:00:00Z", sms_opt_out_source: "practitioner" }];
    h.keywords = [lifted];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    const xml = await (await say("START")).text();
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
    expect(xml).not.toContain(START_RESUMED_REPLY);
  });
  it("restored, and the phone-wide suppression read fails: no 'back on' claim", async () => {
    h.keywordAnswer = "restored";
    h.phoneRows = [consentingRow()];
    h.clientsScanFails = true;
    h.keywords = [lifted];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    const xml = await (await say("START")).text();
    expect(xml).not.toContain(START_RESUMED_REPLY);
  });
  it("restored but no previously agreed (worded) purpose anywhere: the email line", async () => {
    h.keywordAnswer = "restored";
    h.phoneRows = [consentingRow()];
    h.keywords = [lifted];
    const xml = await (await say("START")).text();
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("documented: nothing was stopped (noop, nothing standing) -> an EMPTY reply (Twilio's own opt-in reply, if any, is the only one)", async () => {
    h.keywordAnswer = "noop";
    const res = await say("START");
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("<Message>");
  });
  it("noop because only a legacy STOP stands (START cannot lift it): the email line", async () => {
    h.keywordAnswer = "noop";
    h.keywords = [{ sender: null, last_stop_at: "2026-09-01T00:00:00Z", last_start_at: null }];
    const xml = await (await say("START")).text();
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("noop with a row-only stamp (old route) still standing: the email line", async () => {
    h.keywordAnswer = "noop";
    h.phoneRows = [consentingRow()];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    const xml = await (await say("START")).text();
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("a retried START (duplicate) says nothing again", async () => {
    h.keywordAnswer = "duplicate";
    expect(await (await say("START")).text()).not.toContain("<Message>");
  });
  it("a ledger failure answers 200, not 500: a Twilio retry could land after a newer STOP and lift it (fails closed)", async () => {
    h.keywordError = true;
    const res = await say("START");
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("<Message>");
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ severity: "warning", event: "twilio_inbound_start_record_failed", safeDetails: { twilio_message_sid: "SM1" } });
    expect(JSON.stringify(h.alerts[0])).not.toContain(FROM.slice(2));
  });
  it("an alert that throws does not change the answer", async () => {
    h.keywordError = true;
    h.alertThrows = true;
    const res = await say("START");
    expect(res.status).toBe(200);
    expect(h.alerts).toHaveLength(1);
  });
  it("a recorded START raises no alert", async () => {
    h.keywordAnswer = "restored";
    await say("START");
    expect(h.alerts).toEqual([]);
  });
  it("YES is not a START (owner: START and UNSTOP only): nothing is read or written", async () => {
    const res = await say("YES");
    expect(res.status).toBe(200);
    expect(h.calls).toEqual([]);
  });
  it("an invalid signature is refused before any keyword", async () => {
    h.validSignature = false;
    expect((await say("START")).status).toBe(403);
    expect(h.calls).toEqual([]);
  });
});

describe("before the shared number's set day (no day set)", () => {
  const OWN = "+16045550177";
  const sayTo = (To: string, Body: string) =>
    POST(
      new Request("https://hone.care/api/twilio/inbound-sms", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "sig" },
        body: new URLSearchParams({ From: FROM, To, Body, MessageSid: "SM1" }).toString(),
      }) as never,
    );
  const written = () => h.keywordArgs.map((a) => [a.p_kind, a.p_sender, a.p_message_sid]);
  beforeEach(() => void vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", ""));
  afterEach(() => void vi.unstubAllEnvs());
  it.each(["", "short"])("an unknown recipient (%s) gets only a silent START receipt", async (to) => {
    h.keywordAnswer = "noop";
    const response = await sayTo(to, "START");
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("<Message>");
    expect(written()).toEqual([["start", null, "SM1"]]);
    expect(h.stamps).toEqual([]);
  });
  it("a STOP to the shared number is recorded for that number, and the rows are stamped as always", async () => {
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    expect((await sayTo(TO, "STOP")).status).toBe(200);
    expect(written()).toEqual([["stop", TO, "SM1"]]);
    expect(h.stamps).toHaveLength(1);
  });
  it("a STOP to a studio's own number is recorded once, for that number", async () => {
    expect((await sayTo(OWN, "STOP")).status).toBe(200);
    expect(written()).toEqual([["stop", OWN, "SM1"]]);
  });
  it("a START to the shared number that lifts nothing gets no answer, as in production today", async () => {
    h.keywordAnswer = "noop";
    const res = await sayTo(TO, "START");
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("<Message>");
    expect(written()).toEqual([["start", TO, "SM1"]]);
  });
  it.each([true, false])("a START promises resumed texts only with access to shared history (configured %s)", async (configured) => {
    if (!configured) vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    h.keywordAnswer = "restored";
    h.phoneRows = [{ studio_id: "s1", sms_consent_at: "2026-11-01T00:00:00Z", sms_opted_out_at: "2026-12-01T10:00:00Z", sms_opt_out_source: "twilio_stop", archived_at: null }];
    h.keywords = [{ sender: TO, last_stop_at: "2026-12-01T10:00:00Z", last_start_at: "2026-12-05T10:00:00Z" }];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    const xml = await (await sayTo(TO, "START")).text();
    if (configured) expect(xml).toContain(`<Message>${START_RESUMED_REPLY}</Message>`);
    else expect(xml).not.toContain("<Message>");
  });
  it("a START to the shared number that brings nothing back gets no answer: the kept copy of an old STOP still stands", async () => {
    h.keywordAnswer = "restored";
    h.keywords = [{ sender: TO, last_stop_at: "2026-06-01T10:00:00Z", last_start_at: "2026-12-26T10:00:00Z" }, { sender: null, last_stop_at: "2026-06-01T10:00:00Z", last_start_at: null }];
    const res = await sayTo(TO, "START");
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("<Message>");
  });
  it("a START to a studio's own number is still recorded for that number", async () => {
    h.keywordAnswer = "restored";
    expect((await sayTo(OWN, "START")).status).toBe(200);
    expect(written()).toEqual([["start", OWN, "SM1"]]);
  });
  it("a plain request to stop on the shared number is recorded without a reply", async () => {
    h.newAccount = false;
    expect(await (await sayTo(TO, "Stop texting me")).text()).not.toContain("<Message>");
    expect(written()).toEqual([["stop", TO, "SM1"]]);
  });
});

describe("deploy before apply: 0410 not applied yet", () => {
  it("STOP still stamps every matching client and waitlist row and answers 200, exactly as production does today", async () => {
    h.ledgerAbsent = true;
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    h.prospects = [{ id: "p1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    const res = await say("STOP");
    expect(res.status).toBe(200);
    expect(h.stamps).toEqual([expect.objectContaining({ sms_opt_out_source: "twilio_stop" })]);
    expect(h.suppressArgs.map((a) => a.p_entry_ids)).toEqual([["p1"]]);
  });
  it("a free-text opt-out is honoured the same way, with the email line (START cannot lift it yet)", async () => {
    h.ledgerAbsent = true;
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    const res = await say("Stop texting me");
    expect(res.status).toBe(200);
    expect(h.stamps).toHaveLength(1);
    expect(await res.text()).toContain(FREE_TEXT_STOP_EMAIL_REPLY);
  });
  it("START changes nothing and answers 200 with no reply, as production does today", async () => {
    h.ledgerAbsent = true;
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: "2026-12-01T00:00:00Z", sms_opt_out_source: "twilio_stop" }];
    const res = await say("START");
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("<Message>");
    expect(h.stamps).toEqual([]);
    expect(h.alerts).toEqual([]);
    const events = vi.mocked(console.log).mock.calls.map((c) => JSON.parse(String(c[0])).event);
    expect(events.at(-1)).toBe("twilio_inbound_start_not_applied");
  });
  it("control: any other ledger error on STOP still answers 500 after stamping (fails closed, Twilio retries)", async () => {
    h.keywordError = true;
    h.clients = [{ id: "c1", studio_id: "s1", phone: FROM, sms_opted_out_at: null }];
    const res = await say("STOP");
    expect(res.status).toBe(500);
    expect(h.stamps).toHaveLength(1);
  });
});
describe("START reply (owner decision, 7 Dec 2026): it says exactly what the START turned back on", () => {
  const STOP_AT = "2026-12-01T10:00:00Z";
  const lifted = { sender: TO, last_stop_at: STOP_AT, last_start_at: "2026-12-05T10:00:00Z" };
  const AGREED = { sms_consent_at: "2026-12-01T10:00:00Z", sms_opted_out_at: null, mobile_verified_at: null };
  const entry = (extra: Record<string, unknown> = {}) => ({
    id: "e1", studio_id: "s1", phone: "(647) 555-1234", ...AGREED,
    sms_consent_text_version: "waitlist_sms_operational_v2", email_only: false, ...extra,
  });
  const client = {
    studio_id: "s1",
    sms_consent_at: "2026-11-01T00:00:00Z",
    sms_opted_out_at: STOP_AT,
    sms_opt_out_source: "twilio_stop",
    archived_at: null,
  };
  const reply = async () => (await say("START")).text();
  beforeEach(() => {
    h.keywordAnswer = "restored";
    h.keywords = [lifted];
    h.helpStudio = "Glow Studio";
    h.prospects = [{ id: "e1", studio_id: "s1", phone: FROM, sms_opted_out_at: STOP_AT }];
  });
  it("waitlist only, restored: 'Texts from Glow Studio are back on for its waitlist.'", async () => {
    h.waitlistRows = [entry()];
    expect(await reply()).toContain(`<Message>${startWaitlistResumedReply("Glow Studio")}</Message>`);
    expect(startWaitlistResumedReply("Glow Studio")).toBe("Texts from Glow Studio are back on for its waitlist.");
    expect(h.waitlistArgs).toEqual([{ p_sender: TO, p_phone: FROM }]);
  });
  it("appointment only: the appointment line, nothing about a waitlist", async () => {
    h.prospects = [];
    h.phoneRows = [client];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    const xml = await reply();
    expect(xml).toContain(`<Message>${START_RESUMED_REPLY}</Message>`);
    expect(xml).not.toContain("waitlist");
  });
  it("both: one line naming both", async () => {
    h.waitlistRows = [entry()];
    h.phoneRows = [client];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    expect(await reply()).toContain(`<Message>${startBothResumedReply("Glow Studio")}</Message>`);
  });
  it("neither, permanent block: an unknown-number STOP still stands, so nothing is back on", async () => {
    h.waitlistRows = [entry()];
    h.phoneRows = [client];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    h.keywords = [lifted, { sender: null, last_stop_at: "2026-09-01T00:00:00Z", last_start_at: null }];
    const xml = await reply();
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
    expect(xml).not.toContain("back on for");
  });
  it("neither, unknown number: no studio holds this number, so no waitlist is read as back on", async () => {
    h.helpStudio = null;
    h.waitlistRows = [];
    expect(await reply()).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("per number (owner decision, 11 Dec 2026): a later STOP to another studio's number does not block this studio's waitlist texts", async () => {
    h.waitlistRows = [entry()];
    h.keywords = [lifted, { sender: "+16045550999", last_stop_at: "2026-12-06T00:00:00Z", last_start_at: null }];
    expect(await reply()).toContain(`<Message>${startWaitlistResumedReply("Glow Studio")}</Message>`);
  });
  it("email only chosen, no appointment texts: says the waitlist stays by email", async () => {
    h.waitlistRows = [entry({ email_only: true })];
    const xml = await reply();
    expect(xml).toContain(`<Message>${startEmailOnlyKeptReply("Glow Studio")}</Message>`);
    expect(xml).not.toContain("back on");
  });
  it("email only chosen, appointment texts back on: both facts, in one reply", async () => {
    h.waitlistRows = [entry({ email_only: true })];
    h.phoneRows = [client];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    expect(await reply()).toContain(`<Message>${START_RESUMED_REPLY} ${startEmailOnlyKeptReply("Glow Studio")}</Message>`);
  });
  it.each([
    ["consented, mobile not verified", { mobile_verified_at: null }],
    ["consented and verified", { mobile_verified_at: "2026-12-01T10:05:00Z" }],
    ["consented, with an old row opt-out", { sms_opted_out_at: "2026-11-01T10:00:00Z" }],
    ["no consent", { sms_consent_at: null }],
    ["no consent, verified", { sms_consent_at: null, mobile_verified_at: "2026-12-01T10:05:00Z" }],
    ["no consent, row opt-out", { sms_consent_at: null, sms_opted_out_at: "2026-11-01T10:00:00Z" }],
  ])("the START reply says waitlist texts are back on exactly when waitlist delivery would text (%s)", async (_label, facts) => {
    const row = entry(facts);
    h.waitlistRows = [row];
    const deliveryTexts = waitlistSmsEligibilitySkip(row as Parameters<typeof waitlistSmsEligibilitySkip>[0]) === null;
    expect((await reply()).includes(startWaitlistResumedReply("Glow Studio"))).toBe(deliveryTexts);
  });
  it("waitlist delivery decides with the same rule the START reply reads, and nothing else", () => {
    for (const f of ["lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts", "lib/sms/start-reply-waitlist.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain("waitlistSmsEligibilitySkip(");
      expect(src, f).not.toContain("prospectMayReceiveSms");
      expect(src, f).not.toContain("texts_agreed");
    }
  });
  it("a waitlist entry without agreed texts, or another phone's entry, is not counted", async () => {
    h.waitlistRows = [entry({ sms_consent_at: null }), entry({ phone: "+16475559999" })];
    expect(await reply()).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("a legacy timestamp without wording does not qualify as consent", async () => {
    h.waitlistRows = [entry({ sms_consent_text_version: null })];
    expect(await reply()).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
    expect(h.waitlistArgs).toEqual([{ p_sender: TO, p_phone: FROM }]);
    expect(h.calls).not.toContain("rpc:waitlist_sms_texts_agreement_sender");
    expect(h.waitlistDetailQueries).toEqual([]);
  });
  it("START cannot date a staff entry's earlier code agreement after the STOP it just restored", async () => {
    h.waitlistRows = [entry({ sms_consent_text_version: null, agreement_sender: TO, sms_opted_out_at: STOP_AT })];
    const xml = await reply();
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
    expect(xml.match(/<Message>/g)).toHaveLength(1);
    expect(xml).not.toMatch(/\b(?:is|are) back on\b/);
  });
  it("an unknown wording version does not turn a staff record into a personal yes", async () => {
    h.waitlistRows = [entry({ sms_consent_text_version: "waitlist_sms_operational_v99" })];
    expect(await reply()).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("a staff record cannot hide a separate versioned agreement on the same number", async () => {
    h.waitlistRows = [entry({ sms_consent_text_version: null, agreement_sender: TO }), entry({ id: "e2" })];
    expect(await reply()).toContain(`<Message>${startWaitlistResumedReply("Glow Studio")}</Message>`);
  });
  it.each([{ id: null }, { studio_id: "another" }])("does not restore waitlist texts for an unbound entry %j", async (fields) => {
    h.senders.another = "+16045550999";
    h.waitlistRows = [entry(fields)];
    expect(await reply()).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
    expect(h.waitlistArgs).toEqual([{ p_sender: TO, p_phone: FROM }]);
    expect(h.waitlistDetailQueries).toEqual([]);
    expect(h.calls).not.toContain("rpc:waitlist_sms_texts_agreement_sender");
  });
  it("when the waitlist text setting is off, START can restore appointments but not waitlist texts", async () => {
    h.waitlistRows = [entry()];
    h.waitlistTextDisabled = true;
    h.phoneRows = [client];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    const xml = await reply();
    expect(xml).toContain(`<Message>${START_RESUMED_REPLY}</Message>`);
    expect(xml).not.toContain("waitlist");
  });
  it("an agreement for another sender cannot qualify this number's START", async () => {
    h.waitlistRows = [entry({ agreement_sender: "+16045550999" })];
    const xml = await reply();
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
    expect(xml).not.toContain("waitlist");
  });
  it("an agreement naming this number can qualify a different eligible entry for the same phone", async () => {
    h.waitlistRows = [entry({ agreement_sender: "+16045550999" }), entry({ id: "e2", agreement_sender: TO })];
    expect(await reply()).toContain(`<Message>${startWaitlistResumedReply("Glow Studio")}</Message>`);
  });
  it("agreement read failure makes START stay silent", async () => {
    h.waitlistRows = [entry()];
    h.waitlistAgreementError = true;
    expect(await reply()).not.toContain("<Message>");
  });
  it("a paused studio: its waitlist texts are skipped, so the reply never says they are back on", async () => {
    h.waitlistRows = [entry()];
    h.pausedStudios = new Set(["s1"]);
    const xml = await reply();
    expect(xml).not.toContain("are back on");
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("an unverified campaign binding and not listed for the shared number: no sender, so not back on", async () => {
    h.notAllowlisted.add("s1");
    h.waitlistRows = [entry()];
    h.unverifiedStudios = new Set(["s1"]);
    const xml = await reply();
    expect(xml).not.toContain("are back on");
    expect(xml).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("the studio's approved sender is another number: START to this number did not turn its waitlist back on", async () => {
    h.waitlistRows = [entry()];
    h.senders = { s1: "+16045550999" };
    expect(await reply()).toContain(`<Message>${START_STILL_BLOCKED_REPLY}</Message>`);
  });
  it("an unreadable approved sender for the waitlist studio says nothing rather than guess", async () => {
    h.waitlistRows = [entry()];
    h.senders = { s1: "fail" };
    expect(await reply()).not.toContain("<Message>");
  });
  it("an unreadable waitlist read says nothing rather than guess", async () => {
    h.waitlistError = true;
    h.phoneRows = [client];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
    expect(await reply()).not.toContain("<Message>");
  });
});

describe("0738 signed keyword transaction", () => {
  afterEach(() => void vi.unstubAllEnvs());
  const ok = (data: unknown) => ({ data, error: null });
  const rowOnly = { result: "held", held: 3, clients: 1, prospects: 1, assigned: true, audit_failed: false };
  const held = { ...rowOnly, phone_held: true };
  const accepted = { ...rowOnly, result: "recorded", held: 0 };
  const usPhone = "+12125550123";
  const dedicated = "+18005550123";
  const restored = (phone: string, sender: string) => {
    h.signedHistoryPhone = phone;
    h.signedReplies.push(ok({ result: "restored" }));
    h.newAccount = sender !== TO;
    h.senders = h.newAccount ? { s1: sender } : {};
    const stop = "2026-12-01T10:00:00Z";
    h.keywords = [{ sender, last_stop_at: stop, last_start_at: "2026-12-05T10:00:00Z" }];
    h.phoneRows = [{
      studio_id: "s1", sms_consent_at: "2026-11-01T00:00:00Z",
      sms_opted_out_at: stop, sms_opt_out_source: "twilio_stop", archived_at: null,
    }];
    h.purposesByStudio = { s1: ["appointment_reminders"] };
  };
  it.each([
    ["START", ""],
    ["UNSTOP", ""],
    ["START", "2020-01-01"],
    ["UNSTOP", "2020-01-01"],
  ])("records a shared %s from a US phone without replying or creating consent (hold date %s)", async (word, hold) => {
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", hold);
    vi.stubEnv("HONE_SMS_SHARED_SENDER_COUNTRIES", "CA,US");
    restored(usPhone, TO);
    const response = await say(word, "SMscope", usPhone);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("<Message>");
    expect(h.signedArgs).toEqual([expect.objectContaining({
      p_kind: "start", p_sender: TO, p_phone: usPhone, p_owner: "legacy", p_message_sid: "SMscope", p_shared: true,
    })]);
    expect(h.calls).toEqual(["rpc:record_signed_sms_keyword"]);
  });
  it.each([
    ["START", FROM, TO],
    ["UNSTOP", FROM, TO],
    ["START", usPhone, dedicated],
    ["UNSTOP", usPhone, dedicated],
  ])("%s from %s to %s confirms eligible appointment texts", async (word, phone, sender) => {
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", "");
    restored(phone, sender);
    const response = await say(word, "SMscope", phone, sender);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(`<Message>${START_RESUMED_REPLY}</Message>`);
    expect(h.signedArgs).toEqual([expect.objectContaining({
      p_kind: "start", p_sender: sender, p_phone: phone, p_shared: sender === TO,
    })]);
    expect(h.calls).toContain("rpc:sms_client_consent_version");
    expect(h.calls).not.toContain("rpc:record_sms_consent");
  });
  it.each([
    [usPhone, true],
    ["+442079460001", false],
  ] as const)("a dedicated START only announces supported waitlist destinations (%s)", async (phone, supported) => {
    restored(phone, dedicated);
    h.phoneRows = [];
    h.helpStudio = "Synthetic Studio";
    h.waitlistRows = [{
      id: "e1", studio_id: "s1", phone, sms_consent_at: "2026-11-01T00:00:00Z",
      sms_opted_out_at: null, sms_consent_text_version: "waitlist_sms_operational_v2",
    }];
    const response = await say("START", "SMscope", phone, dedicated);
    expect(response.status).toBe(200);
    const xml = await response.text();
    if (supported) expect(xml).toContain(startWaitlistResumedReply("Synthetic Studio"));
    else expect(xml).not.toContain("<Message>");
    expect(h.waitlistArgs).toEqual(supported ? [{ p_sender: dedicated, p_phone: phone }] : []);
    expect(h.calls.includes("rpc:sms_help_studio_for_number")).toBe(supported);
  });
  it("keeps a Canadian shared restart silent when an older unknown STOP still stands", async () => {
    vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", "");
    restored(FROM, TO);
    h.keywords.push({ sender: null, last_stop_at: "2026-09-01T10:00:00Z", last_start_at: null });
    const response = await say("UNSTOP");
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("<Message>");
    expect(h.calls).toContain("rpc:sms_send_permission_facts");
    expect(h.calls).not.toContain("rpc:record_sms_consent");
  });
  const noSeparateWrites = () => {
    expect(h.keywordArgs).toEqual([]);
    expect(h.holdArgs).toEqual([]);
    expect(h.suppressArgs).toEqual([]);
    expect(h.stamps).toEqual([]);
    expect(h.calls).not.toContain("from:clients");
  };
  it("only calls the signed writer after verifying the signature", async () => {
    h.validSignature = false;
    expect((await say("STOP")).status).toBe(403);
    expect(h.signedArgs).toEqual([]);
    expect(h.calls).toEqual([]);
  });
  it("saves the signed provider stop exactly once and never interprets it as consent", async () => {
    h.signedReplies.push(ok(accepted));
    const reply = await say("ARRÊT", "SMprovider", FROM, TO, "STOP");
    expect(reply.status).toBe(200);
    expect(await reply.text()).not.toContain("<Message>");
    expect(h.calls).toEqual(["rpc:record_signed_sms_keyword"]);
    expect(h.signedArgs).toEqual([expect.objectContaining({ p_kind: "stop", p_message_sid: "SMprovider", p_sender: TO })]);
    noSeparateWrites();
  });
  it("rejects an unsigned provider classification before doing any work", async () => {
    h.validSignature = false;
    expect((await say("LEAVE", "SMprovider", FROM, TO, "STOP")).status).toBe(403);
    expect(h.calls).toEqual([]);
    noSeparateWrites();
  });
  it("uses the account the signature verified and keeps the raw request out of the response", async () => {
    vi.stubEnv("TWILIO_FROM_NUMBER", "+14165550188");
    h.signedReplies.push(ok(accepted));
    const reply = await say("REVOKE");
    expect(reply.status).toBe(200);
    expect(h.calls).toEqual(["rpc:record_signed_sms_keyword"]);
    expect(h.signedArgs[0]).toMatchObject({
      p_owner: "hone", p_account_sid: "AC" + "5".repeat(32), p_sender: TO, p_phone: FROM,
      p_message_sid: "SM1", p_kind: "stop", p_shared: false,
      p_phone_hashes: [{ key_id: "k1", hash: expect.stringMatching(/^[a-f0-9]{64}$/) }],
      p_key_ids: ["k1"], p_active_key_id: "k1",
    });
    expect(await reply.text()).not.toContain(FROM);
    noSeparateWrites();
  });
  it("a shared signed STOP commits once, even if an audit insert fails", async () => {
    h.newAccount = false;
    h.signedReplies.push(ok({ ...accepted, audit_failed: true }), ok({ result: "duplicate" }));
    expect((await say("STOP")).status).toBe(200);
    expect((await say("STOP")).status).toBe(200);
    expect(h.signedArgs).toHaveLength(2);
    expect(h.signedArgs[0]).toMatchObject({ p_owner: "legacy", p_account_sid: null, p_shared: true });
    expect(h.signedArgs[1]).toEqual(h.signedArgs[0]);
    expect(h.calls).not.toContain("rpc:sms_stop_event_state");
    noSeparateWrites();
  });
  it("a failed ledger write returns 500 after a complete hold and retries the same SID", async () => {
    h.signedReplies.push(ok(held), ok(accepted));
    expect((await say("Stop texting me")).status).toBe(500);
    expect(h.alerts).toContainEqual(expect.objectContaining({
      severity: "warning", event: "twilio_inbound_stop_record_failed", safeDetails: { twilio_message_sid: "SM1", held: 3 },
    }));
    expect(h.calls).not.toContain("rpc:note_unchecked_twilio_inbound");
    expect((await say("STOP")).status).toBe(200);
    expect(h.signedArgs[1]).toEqual(h.signedArgs[0]);
    noSeparateWrites();
  });
  it.each([rowOnly, { ...rowOnly, phone_held: false }, { ...rowOnly, phone_held: "true" },
    { ...held, held: 0, phone_held: false, clients: 0, prospects: 0 },
    { ...held, held: 0, clients: 0, prospects: 0 }, { ...held, held: 1 }])(
    "escalates an unverified, empty or inconsistent phone hold for commercial recovery (%#)", async result => {
      h.signedReplies.push(ok(result));
      const response = await say("Stop texting me");
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ ok: false });
      expect(h.calls).toEqual(["rpc:record_signed_sms_keyword", "rpc:note_unchecked_twilio_inbound"]);
      expect(h.alerts).toEqual([expect.objectContaining({
        severity: "critical", event: "twilio_inbound_stop_record_failed",
        safeDetails: { twilio_message_sid: "SM1", held: result.held },
      })]);
      noSeparateWrites();
    },
  );
  it.each(["SID", "keyring", "invalid keyring"])("cannot confirm a phone hold without a usable %s even on a stale positive response", async missing => {
    if (missing === "keyring") {
      vi.stubEnv("SMS_PHONE_HASH_KEYS", undefined);
      vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", undefined);
    } else if (missing === "invalid keyring") {
      vi.stubEnv("SMS_PHONE_HASH_KEYS", "{}");
    }
    h.signedReplies.push(ok(held));
    const message = missing === "SID" ? null : "SM1";
    expect((await say("STOP", message)).status).toBe(500);
    expect(h.signedArgs[0]).toMatchObject(missing === "SID" ? { p_message_sid: null } : { p_phone_hashes: null });
    expect(h.calls).toEqual(["rpc:record_signed_sms_keyword", "rpc:note_unchecked_twilio_inbound"]);
    expect(h.alerts).toEqual([expect.objectContaining({
      severity: "critical", safeDetails: { twilio_message_sid: message, held: 3 },
    })]);
    noSeparateWrites();
  });
  it("raises a critical alert for an unlinked shared STOP without requesting another account's recovery", async () => {
    h.newAccount = false;
    h.signedReplies.push(ok({ ...rowOnly, phone_held: false }));
    expect((await say("REVOKE")).status).toBe(500);
    expect(h.calls).toEqual(["rpc:record_signed_sms_keyword"]);
    expect(h.alerts).toEqual([expect.objectContaining({ severity: "critical" })]);
    expect(JSON.stringify(h.alerts)).not.toContain(FROM);
    noSeparateWrites();
  });
  it("escalates an unlinked emergency hold despite an unavailable alert sink", async () => {
    h.alertThrows = true;
    h.signedReplies.push("disconnect", ok({ ...rowOnly, phone_held: false }));
    expect((await say("STOP")).status).toBe(500);
    expect(h.signedArgs.map(a => a.p_kind)).toEqual(["stop", "hold"]);
    expect(h.calls).toEqual(["rpc:record_signed_sms_keyword", "rpc:record_signed_sms_keyword", "rpc:note_unchecked_twilio_inbound"]);
    expect(h.alerts).toEqual([expect.objectContaining({ severity: "critical" })]);
    noSeparateWrites();
  });
  for (const [index, result] of ([ok(held), ok({ result: "duplicate" }), ok(null), "disconnect"] as const).entries()) {
    it("a lost STOP response permits only an emergency hold, still reports failure " + index, async () => {
      h.signedReplies.push("disconnect", result);
      expect((await say("STOP")).status).toBe(500);
      expect(h.signedArgs).toHaveLength(2);
      expect(h.signedArgs[1]).toEqual({ ...h.signedArgs[0], p_kind: "hold" });
      expect(h.alerts).toEqual([expect.objectContaining({ severity: index === 0 ? "warning" : "critical" })]);
      noSeparateWrites();
    });
  }
  it.each([null, {}, { result: "refused" }, { result: "recorded" }, { ...accepted, held: 1 }, { result: "restored" }])(
    "unexpected or stale STOP proof cannot become success (%#)", async (answer) => {
      h.signedReplies.push(ok(answer));
      expect((await say("STOP")).status).toBe(500);
      expect(h.signedArgs).toHaveLength(1);
      expect(h.calls).toContain("rpc:note_unchecked_twilio_inbound");
      expect(h.alerts).toContainEqual(expect.objectContaining({ severity: "critical" }));
      noSeparateWrites();
    },
  );
  it("a schema signature error cannot fall through to the older receipt writer", async () => {
    h.signedReplies.push({ data: null, error: {
      code: "PGRST202", message: "Could not find the function public.record_signed_sms_keyword(p_owner)",
      hint: "Perhaps you meant to call the function public.record_signed_sms_keyword(p_kind)",
    } }, ok(held));
    expect((await say("STOP")).status).toBe(500);
    expect(h.signedArgs.map((a) => a.p_kind)).toEqual(["stop", "hold"]);
    noSeparateWrites();
  });
  it("a lost assignment turns START into a silent receipt with no reads", async () => {
    h.signedReplies.push(ok({ result: "ignored" }));
    const response = await say("START");
    expect(await response.text()).not.toContain("<Message>");
    expect(h.signedArgs[0]).toMatchObject({ p_kind: "start", p_sender: TO });
    expect(h.calls).toEqual(["rpc:record_signed_sms_keyword"]);
    noSeparateWrites();
  });
  it("even on a failed receipt a crossed START retry has no sender", async () => {
    h.numberOwner = "different";
    h.signedReplies.push("disconnect", ok({ result: "ignored" }));
    expect(await (await say("UNSTOP")).text()).not.toContain("<Message>");
    expect(h.signedArgs.map((a) => a.p_sender)).toEqual([null, null]);
    noSeparateWrites();
  });
  it("no positive proof of success when a START response is lost", async () => {
    h.signedReplies.push("disconnect", ok({ result: "ignored" }));
    expect(await (await say("START")).text()).not.toContain("<Message>");
    expect(h.signedArgs.map((a) => a.p_sender)).toEqual([TO, null]);
    expect(h.alerts).toContainEqual(expect.objectContaining({ event: "twilio_inbound_start_record_failed" }));
    noSeparateWrites();
  });
});
