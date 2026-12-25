import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { claimRowV2 } from "../../fixtures/reminder-claim-v2";
import { HONE_OPEN_ENV, US_STUDIO_ACCOUNT } from "../../fixtures/twilio-accounts";

// One in-memory stand-in for the database, shared by the send path and the status callback, so a 30034 reported on the
// callback is what the next send reads. It mirrors 0449: a block is keyed by (studio, sender, canonical destination) and is
// written only for a ledger row that already records 30034 as undelivered or failed, for the sender and destination the
// send path noted on that row before the provider call.
type Row = { studio: string; status: string; code: number | null; noted?: { sender: string; to: string } };
const db: {
  ledger: Map<string, Row>;
  blocks: Set<string>;
  nextRow: number;
  rpcs: string[];
  missing: boolean;
  blockReadError: boolean;
  blockWriteError: boolean;
  blockWriteHangs: boolean;
  claimCurrent: boolean;
} = {
  ledger: new Map(),
  blocks: new Set(),
  nextRow: 0,
  rpcs: [],
  missing: false,
  blockReadError: false,
  blockWriteError: false,
  blockWriteHangs: false,
  claimCurrent: true,
};

const canon = (to: unknown) => (typeof to === "string" ? `+${to.replace(/\D/g, "").replace(/^(?=\d{10}$)/, "1")}` : "");
// Constraint: waitlist texts honour the studio's quiet hours; pin the clock to noon in Toronto so the US-number and carrier-block outcomes are judged, not the time of day.
const pinNoonToronto = () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T17:00:00Z"));
};
const MISSING = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };

function fakeAdmin(): SupabaseClient {
  return {
    rpc(fn: string, args: Record<string, unknown>) {
      db.rpcs.push(fn);
      switch (fn) {
        case "claim_appointment_reminder_v2":
          return Promise.resolve({ data: [claimRowV2({ result: "claimed", starts_at: "2026-12-20T17:00:00.000Z" })], error: null });
        case "appointment_reminder_claim_is_current":
          return Promise.resolve({ data: db.claimCurrent, error: null });
        case "claim_sms_send":
          return Promise.resolve({ data: true, error: null });
        case "begin_appointment_sms_message": {
          const id = `00000000-0000-4000-8000-${String(++db.nextRow).padStart(12, "0")}`;
          db.ledger.set(id, { studio: String(args.p_studio_id), status: "claimed", code: null });
          return Promise.resolve({ data: id, error: null });
        }
        case "settle_sms_message":
          return Promise.resolve({ data: "settled", error: null });
        case "record_sms_delivery_status": {
          const row = db.ledger.get(String(args.p_message_id));
          if (!row) return Promise.resolve({ data: [{ result: "unknown_message" }], error: null });
          const result = row.status === "undelivered" ? "stale" : "updated";
          row.status = String(args.p_status);
          row.code = (args.p_provider_error_code as number | null) ?? row.code;
          return Promise.resolve({ data: [{ result, studio_id: row.studio, purpose: "appointment_reminder_24h", status: row.status, appointment_id: null }], error: null });
        }
        case "note_sms_send_destination": {
          if (db.missing) return Promise.resolve(MISSING);
          const row = db.ledger.get(String(args.p_message_id));
          if (row && !row.noted) row.noted = { sender: String(args.p_sender_key), to: String(args.p_destination) };
          return Promise.resolve({ data: Boolean(row), error: null });
        }
        case "record_sms_destination_block": {
          if (db.missing) return Promise.resolve(MISSING);
          if (db.blockWriteHangs) return new Promise(() => {});
          if (db.blockWriteError) return Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } });
          if (args.p_destination !== undefined || args.p_sender_key !== undefined) {
            throw new Error("the callback must pass only the ledger row");
          }
          const row = db.ledger.get(String(args.p_message_id));
          if (!row) return Promise.resolve({ data: "unknown_message", error: null });
          if (row.code !== 30034 || !["undelivered", "failed"].includes(row.status)) {
            return Promise.resolve({ data: "not_blocking", error: null });
          }
          if (!row.noted) return Promise.resolve({ data: "no_destination", error: null });
          db.blocks.add(`${row.studio}|${row.noted.sender}|${canon(row.noted.to)}`);
          return Promise.resolve({ data: "blocked", error: null });
        }
        case "sms_send_permission_facts":
          return Promise.resolve({
            data: { phone: args.p_phone, purposes: ["appointment_confirmations", "appointment_reminders"], unworded_consent: false, keywords: [] },
            error: null,
          });
        case "studio_sms_pause_state":
          return Promise.resolve({ data: { paused: false }, error: null });
        case "sms_destination_blocked":
          if (db.missing) return Promise.resolve(MISSING);
          if (db.blockReadError) return Promise.resolve({ data: null, error: { code: "57014", message: "timeout" } });
          return Promise.resolve({
            data: db.blocks.has(`${String(args.p_studio_id)}|${String(args.p_sender_key)}|${canon(args.p_destination)}`),
            error: null,
          });
        default:
          return Promise.resolve({ data: null, error: null });
      }
    },
  } as unknown as SupabaseClient;
}

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeAdmin() }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
// The combined build resolves each studio's sender (0458); here a stand-in resolves the studio to whatever number the
// test sets on TWILIO_FROM_NUMBER (with the Messaging Service, if any), or a test pins the resolution outright.
const senderResolution = vi.hoisted(() => ({
  pinned: null as null | Record<string, unknown>,
  resolved: [] as string[],
  onResolve: (() => undefined) as () => void,
}));
vi.mock("@/lib/sms/studio-sender", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sms/studio-sender")>();
  return {
    ...actual,
    resolveStudioSmsSender: async (_admin: unknown, studioId: string) => {
      senderResolution.resolved.push(studioId);
      senderResolution.onResolve();
      if (senderResolution.pinned) return senderResolution.pinned;
      const from = process.env.TWILIO_FROM_NUMBER ?? "";
      if (!/^\+1[0-9]{10}$/.test(from)) return { ok: false, reason: "no_active_sender" };
      return { ok: true, source: "shared", account: { owner: "legacy" }, messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID?.trim() || null, senderE164: from };
    },
    smsDestinationScope: () => new Set(["CA", "US"]),
  };
});
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({
  lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }),
}));

const { POST } = await import("@/app/api/twilio/message-status/route");
const { send24hReminderSmsToClient, send2hReminderSmsToClient, sendBookingConfirmationSmsToClient } = await import(
  "@/lib/sms/send-appointment"
);
const { sendWaitlistInvitationSms } = await import("@/lib/waitlist/delivery/sms");
const { sendWaitlistJoinAckSms } = await import("@/lib/waitlist/delivery/join-ack-sms");
const { isSmsDestinationBlocked, noteSmsSendDestination } = await import("@/lib/sms/destination-block");

const TOKEN = "test-auth-token";
const BASE = "https://hone.care";
const STUDIO = "4f0a1b2c-3d4e-4f50-8a6b-7c8d9e0f1a2b";
const SENDER = "+12025550111";
const OTHER_US_SENDER = "+13125550222";
const CA_SENDER = "+14165550111";
const US_TO = "+12125550123";
const CA_TO = "+16045550199";
const pastConsent = () => db.rpcs.filter((r) => r !== "sms_send_permission_facts" && r !== "(sender resolved)");
const WINDOW = { startIso: "2026-12-20T16:00:00.000Z", endIso: "2026-12-20T18:00:00.000Z" };

const studio = {
  id: STUDIO,
  name: "Test Studio",
  send_confirmation_sms: true,
  send_24h_sms_reminders: true,
  send_2h_sms_reminders: true,
};
const reminder = (phone: string) => ({
  admin: fakeAdmin(),
  appointmentId: "appt-1",
  window: WINDOW,
  timezone: "America/Toronto",
  studio,
  client: { phone, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
  manageUrlFor: () => null,
  intakeUrl: null,
});

let providerCalls: string[] = [];
let providerFroms: Array<string | null> = [];
let rpcsAtProviderCall: string[][] = [];
let sid = 0;
let logs: string[] = [];

function lastRow(): string {
  return [...db.ledger.keys()].at(-1) as string;
}

function sign(url: string, params: Record<string, string>): string {
  let payload = url;
  for (const key of Object.keys(params).sort()) payload += key + params[key];
  return crypto.createHmac("sha1", TOKEN).update(payload).digest("base64");
}

async function statusCallback(row: string, to: string, status: string, errorCode?: string, from = SENDER) {
  const params: Record<string, string> = {
    MessageSid: `SM${"a1".repeat(16)}`,
    MessageStatus: status,
    From: from,
    To: to,
    ...(errorCode ? { ErrorCode: errorCode } : {}),
  };
  const url = `${BASE}/api/twilio/message-status?m=${row}`;
  return POST(
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sign(url, params) },
      body: new URLSearchParams(params).toString(),
    }),
  );
}

const ENV_KEYS = [
  "VERCEL_ENV",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_FROM_NUMBER",
  "TWILIO_MESSAGING_SERVICE_SID",
  "TWILIO_WEBHOOK_BASE_URL",
] as const;
const saved: Partial<Record<string, string | undefined>> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.VERCEL_ENV;
  delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = TOKEN;
  process.env.TWILIO_FROM_NUMBER = SENDER;
  process.env.TWILIO_WEBHOOK_BASE_URL = BASE;
  db.ledger.clear();
  db.blocks.clear();
  db.rpcs = [];
  db.missing = false;
  db.blockReadError = false;
  db.blockWriteError = false;
  db.blockWriteHangs = false;
  senderResolution.pinned = null;
  senderResolution.resolved = [];
  senderResolution.onResolve = () => void db.rpcs.push("(sender resolved)");
  db.claimCurrent = true;
  providerCalls = [];
  providerFroms = [];
  rpcsAtProviderCall = [];
  logs = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logs.push(a.join(" ")));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const form = new URLSearchParams(String(init.body));
      const to = form.get("To") ?? "";
      providerCalls.push(to);
      providerFroms.push(form.get("From"));
      rpcsAtProviderCall.push([...db.rpcs]);
      return new Response(JSON.stringify({ sid: `SM${String(++sid).padStart(32, "0")}`, status: "queued" }), { status: 201 });
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function blockUsDestination(): Promise<void> {
  const first = await send24hReminderSmsToClient(reminder(US_TO));
  expect(first.ok).toBe(true);
  expect(providerCalls).toEqual([US_TO]);
  const res = await statusCallback(lastRow(), US_TO, "undelivered", "30034");
  expect(res.status).toBe(200);
  providerCalls = [];
  providerFroms = [];
}

describe("no text to a US number while the sender is Canadian", () => {
  it("a Canadian from-number never texts a US number: skipped before the claim, with zero provider calls", async () => {
    process.env.TWILIO_FROM_NUMBER = CA_SENDER;
    const res = await send24hReminderSmsToClient(reminder(US_TO));
    expect(res).toEqual({ ok: false, skipped: true, reason: "destination_blocked" });
    expect(providerCalls).toEqual([]);
    expect(pastConsent()).toEqual([]);
  });

  it("a Messaging Service is never assumed Canadian or US: the number it resolves with decides", async () => {
    senderResolution.pinned = { ok: true, source: "shared", account: { owner: "legacy" }, messagingServiceSid: `MG${"b".repeat(32)}`, senderE164: CA_SENDER };
    const res = await send2hReminderSmsToClient(reminder("(212) 555-0123"));
    expect(res).toEqual({ ok: false, skipped: true, reason: "destination_blocked" });
    expect(providerCalls).toEqual([]);
    expect(pastConsent()).toEqual([]);
  });

  it("a booking confirmation to a US number claims nothing and calls no provider", async () => {
    process.env.TWILIO_FROM_NUMBER = CA_SENDER;
    const res = await sendBookingConfirmationSmsToClient({
      admin: fakeAdmin(),
      appointmentId: "appt-2",
      startsAt: new Date("2026-12-21T17:00:00.000Z"),
      timezone: "America/Toronto",
      studio,
      client: { phone: US_TO, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: null,
      manageUrl: null,
    });
    expect(res).toEqual({ ok: false, skipped: true, reason: "destination_blocked" });
    expect(pastConsent()).toEqual([]);
    expect(providerCalls).toEqual([]);
  });

  it.each([
    ["invitation", "claim_waitlist_invitation_sms"],
    ["join acknowledgement", "claim_waitlist_join_ack_sms"],
  ])("a waitlist %s to a US number is settled skipped with zero provider calls and no block read", async (_label, claimFn) => {
    pinNoonToronto();
    process.env.TWILIO_FROM_NUMBER = CA_SENDER;
    const settles: Array<Record<string, unknown>> = [];
    const base = fakeAdmin();
    const admin = {
      rpc(fn: string, args: Record<string, unknown>) {
        if (fn === claimFn) {
          return Promise.resolve({
            data: [{
              result: "claimed",
              message_id: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d11",
              phone: US_TO,
              sms_consent_at: "2026-09-01T00:00:00Z",
              sms_opted_out_at: null,
              mobile_verified_at: "2026-09-01T00:05:00Z",
              expires_at: "2026-12-21T17:00:00.000Z",
            }],
            error: null,
          });
        }
        if (fn === "settle_sms_message") settles.push(args);
        return base.rpc(fn, args);
      },
    } as unknown as SupabaseClient;
    const phoneSuppression = async () => ({ ok: true as const, suppressed: false });
    const textChoice = async () => ({ ok: true as const, emailOnly: false });
    const out =
      claimFn === "claim_waitlist_invitation_sms"
        ? await sendWaitlistInvitationSms({
            admin,
            studio: { id: STUDIO, name: "Test Studio", timezone: "America/Toronto" },
            invitationId: "inv-us",
            invitationUrl: "https://hone.care/invitation/x",
            phoneSuppression,
            textChoice,
          })
        : await sendWaitlistJoinAckSms({ admin, studio: { id: STUDIO, name: "Test Studio" }, entryId: "entry-us", phoneSuppression, textChoice });
    expect(out).toEqual({ state: "skipped", reason: "destination_blocked" });
    expect(settles).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "destination_blocked" })]);
    expect(db.rpcs).not.toContain("sms_destination_blocked");
    expect(providerCalls).toEqual([]);
  });

  it.each([
    ["a Canadian from-number", { TWILIO_FROM_NUMBER: CA_SENDER }],
    ["a US from-number", { TWILIO_FROM_NUMBER: SENDER }],
    ["a from-number outside both countries", { TWILIO_FROM_NUMBER: "+15550001111" }],
  ])("a Canadian number still gets its text from %s", async (_label, env) => {
    Object.assign(process.env, env);
    const res = await send24hReminderSmsToClient(reminder(CA_TO));
    expect(res.ok).toBe(true);
    expect(providerCalls).toEqual([CA_TO]);
  });

  it("a US from-number still texts a US number", async () => {
    process.env.TWILIO_FROM_NUMBER = SENDER;
    const res = await send24hReminderSmsToClient(reminder(US_TO));
    expect(res.ok).toBe(true);
    expect(providerCalls).toEqual([US_TO]);
  });
});

describe("a 30034 on the status callback stops every later text to that destination from that sender", () => {
  it("after a 30034, a second reminder makes zero provider calls and records the skip reason", async () => {
    await blockUsDestination();
    const second = await send2hReminderSmsToClient(reminder(US_TO));
    expect(second).toEqual({ ok: false, skipped: true, reason: "destination_blocked" });
    expect(providerCalls).toEqual([]);
    expect(db.rpcs.slice(-1)).toEqual(["sms_destination_blocked"]);
  });

  it("the block is checked before the claim: a blocked confirmation claims nothing and calls no provider", async () => {
    await blockUsDestination();
    db.rpcs = [];
    const res = await sendBookingConfirmationSmsToClient({
      admin: fakeAdmin(),
      appointmentId: "appt-2",
      startsAt: new Date("2026-12-21T17:00:00.000Z"),
      timezone: "America/Toronto",
      studio,
      client: { phone: US_TO, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: null,
      manageUrl: null,
    });
    expect(res).toEqual({ ok: false, skipped: true, reason: "destination_blocked" });
    expect(pastConsent()).toEqual(["sms_destination_blocked"]);
    expect(providerCalls).toEqual([]);
  });

  it("the same number written another way is the same destination", async () => {
    await blockUsDestination();
    const second = await send2hReminderSmsToClient(reminder("(212) 555-0123"));
    expect(second).toMatchObject({ skipped: true, reason: "destination_blocked" });
    expect(providerCalls).toEqual([]);
  });

  it("a Canadian destination of the same studio and sender still sends", async () => {
    await blockUsDestination();
    const ca = await send2hReminderSmsToClient(reminder(CA_TO));
    expect(ca.ok).toBe(true);
    expect(providerCalls).toEqual([CA_TO]);
  });

  it("the block belongs to the sender: the same destination from another sender sends", async () => {
    await blockUsDestination();
    process.env.TWILIO_FROM_NUMBER = OTHER_US_SENDER;
    const other = await send2hReminderSmsToClient(reminder(US_TO));
    expect(other.ok).toBe(true);
    expect(providerCalls).toEqual([US_TO]);
  });

  it("a blocked destination is never reported as opted out", async () => {
    await blockUsDestination();
    const second = await send2hReminderSmsToClient(reminder(US_TO));
    expect(second).not.toMatchObject({ reason: "phone_opted_out" });
    expect(db.rpcs.some((fn) => /opt|consent/.test(fn))).toBe(false);
  });

  it("only 30034 blocks: another undelivered code leaves the destination sendable", async () => {
    await send24hReminderSmsToClient(reminder(US_TO));
    await statusCallback(lastRow(), US_TO, "undelivered", "30003");
    providerCalls = [];
    const second = await send2hReminderSmsToClient(reminder(US_TO));
    expect(second.ok).toBe(true);
    expect(providerCalls).toEqual([US_TO]);
    expect(db.rpcs).not.toContain("record_sms_destination_block");
  });

  it("a delivered callback writes no block", async () => {
    await send24hReminderSmsToClient(reminder(CA_TO));
    await statusCallback(lastRow(), CA_TO, "delivered");
    expect(db.rpcs).not.toContain("record_sms_destination_block");
    expect(db.blocks.size).toBe(0);
  });

  it("a retried 30034 callback (stale) still writes the block", async () => {
    await send24hReminderSmsToClient(reminder(US_TO));
    db.blockWriteError = true;
    await statusCallback(lastRow(), US_TO, "undelivered", "30034");
    expect(db.blocks.size).toBe(0);
    db.blockWriteError = false;
    const retry = await statusCallback(lastRow(), US_TO, "undelivered", "30034");
    expect(retry.status).toBe(200);
    expect(db.blocks.size).toBe(1);
  });

  it("the sender and destination are noted on the ledger row before the provider is called", async () => {
    await send24hReminderSmsToClient(reminder(US_TO));
    expect(rpcsAtProviderCall).toHaveLength(1);
    expect(rpcsAtProviderCall[0].slice(-5)).toEqual(["begin_appointment_sms_message", "note_sms_send_destination", "sms_send_permission_facts", "studio_sms_pause_state", "appointment_reminder_claim_is_current"]);
    expect(db.ledger.get(lastRow())?.noted).toEqual({ sender: SENDER, to: US_TO });
  });

  it("the reminder order: sender, consent, carrier block, reminder claim, ledger and note, consent again, claim currency, then the provider", async () => {
    await send24hReminderSmsToClient(reminder(CA_TO));
    expect(rpcsAtProviderCall).toEqual([
      [
        "(sender resolved)",
        "sms_send_permission_facts",
        "sms_destination_blocked",
        "claim_appointment_reminder_v2",
        "begin_appointment_sms_message",
        "note_sms_send_destination",
        "sms_send_permission_facts",
        "studio_sms_pause_state",
        "appointment_reminder_claim_is_current",
      ],
    ]);
  });

  it("a reminder whose claim was superseded (moved or canceled) after the claim never reaches the provider", async () => {
    db.claimCurrent = false;
    expect(await send24hReminderSmsToClient(reminder(CA_TO))).toEqual({ ok: false, skipped: true, reason: "reminder_superseded" });
    expect(providerCalls).toEqual([]);
    expect(db.rpcs).toContain("appointment_reminder_claim_is_current");
  });

  it("a studio with no sender is refused before consent, the block or any claim is read", async () => {
    senderResolution.pinned = { ok: false, reason: "no_active_sender" };
    expect(await send24hReminderSmsToClient(reminder(CA_TO))).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(db.rpcs).toEqual(["(sender resolved)"]);
  });

  it("the number that was texted is blocked, even when the callback names another number and the sender has changed", async () => {
    const OTHER = "+12125550188";
    await send24hReminderSmsToClient(reminder(US_TO));
    process.env.TWILIO_FROM_NUMBER = OTHER_US_SENDER;
    await statusCallback(lastRow(), OTHER, "undelivered", "30034", OTHER_US_SENDER);
    process.env.TWILIO_FROM_NUMBER = SENDER;
    providerCalls = [];
    const old = await send2hReminderSmsToClient(reminder(US_TO));
    expect(old).toMatchObject({ skipped: true, reason: "destination_blocked" });
    const fresh = await send2hReminderSmsToClient(reminder(OTHER));
    expect(fresh.ok).toBe(true);
    expect(providerCalls).toEqual([OTHER]);
  });

  it("a ledger row with no send note writes no block", async () => {
    db.ledger.set("00000000-0000-4000-8000-0000000000aa", { studio: STUDIO, status: "claimed", code: null });
    const res = await statusCallback("00000000-0000-4000-8000-0000000000aa", US_TO, "undelivered", "30034");
    expect(res.status).toBe(200);
    expect(db.blocks.size).toBe(0);
    expect(logs.join("\n")).toMatch(/"result":"no_destination"/);
  });

  it("a hung block write is cut off after about a second and the callback still answers 200", async () => {
    await send24hReminderSmsToClient(reminder(US_TO));
    db.blockWriteHangs = true;
    const started = Date.now();
    const res = await statusCallback(lastRow(), US_TO, "undelivered", "30034");
    const took = Date.now() - started;
    expect(res.status).toBe(200);
    expect(took).toBeGreaterThanOrEqual(900);
    expect(took).toBeLessThan(3_000);
    expect(logs.join("\n")).toMatch(/sms_destination_block_record_failed[^\n]*"shape":"timeout"/);
  });

  it("a waitlist invitation to a blocked destination is settled skipped with zero provider calls", async () => {
    pinNoonToronto();
    await blockUsDestination();
    const settles: Array<Record<string, unknown>> = [];
    const base = fakeAdmin();
    const admin = {
      rpc(fn: string, args: Record<string, unknown>) {
        if (fn === "claim_waitlist_invitation_sms") {
          return Promise.resolve({
            data: [{
              result: "claimed",
              message_id: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10",
              phone: US_TO,
              sms_consent_at: "2026-09-01T00:00:00Z",
              sms_opted_out_at: null,
              mobile_verified_at: "2026-09-01T00:05:00Z",
              expires_at: "2026-12-21T17:00:00.000Z",
            }],
            error: null,
          });
        }
        if (fn === "settle_sms_message") settles.push(args);
        return base.rpc(fn, args);
      },
    } as unknown as SupabaseClient;
    const out = await sendWaitlistInvitationSms({
      admin,
      studio: { id: STUDIO, name: "Test Studio", timezone: "America/Toronto" },
      invitationId: "inv-1",
      invitationUrl: "https://hone.care/invitation/x",
      phoneSuppression: async () => ({ ok: true, suppressed: false }),
      textChoice: async () => ({ ok: true, emailOnly: false }),
    });
    expect(out).toEqual({ state: "skipped", reason: "destination_blocked" });
    expect(settles).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "destination_blocked" })]);
    expect(providerCalls).toEqual([]);
  });
});

describe("before 0449 is applied, everything behaves as today", () => {
  it("a missing block command: the reminder sends, the 30034 callback is acknowledged, nothing is logged as failed", async () => {
    db.missing = true;
    const first = await send24hReminderSmsToClient(reminder(US_TO));
    expect(first.ok).toBe(true);
    const res = await statusCallback(lastRow(), US_TO, "undelivered", "30034");
    expect(res.status).toBe(200);
    const second = await send2hReminderSmsToClient(reminder(US_TO));
    expect(second.ok).toBe(true);
    expect(providerCalls).toEqual([US_TO, US_TO]);
    expect(logs.join("\n")).not.toMatch(/sms_(destination_block_(check|record)|send_destination_note)_failed/);
  });

  it("a failing block read sends anyway (cost control, not consent) and logs the failure", async () => {
    await blockUsDestination();
    db.blockReadError = true;
    const second = await send2hReminderSmsToClient(reminder(US_TO));
    expect(second.ok).toBe(true);
    expect(providerCalls).toEqual([US_TO]);
    expect(logs.join("\n")).toMatch(/sms_destination_block_check_failed/);
  });

  it("a failing block write never fails the callback", async () => {
    await send24hReminderSmsToClient(reminder(US_TO));
    db.blockWriteError = true;
    const res = await statusCallback(lastRow(), US_TO, "undelivered", "30034");
    expect(res.status).toBe(200);
  });
});

describe("the actual sending number decides eligibility, the block and the send note", () => {
  const TOLL_FREE = "+18445550100";
  const MG = `MG${"c".repeat(32)}`;
  const calls: Array<{ fn: string; key: unknown }> = [];
  const recordingAdmin = {
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, key: args.p_sender_key });
      return Promise.resolve({ data: false, error: null });
    },
  } as unknown as SupabaseClient;
  beforeEach(() => {
    calls.length = 0;
  });

  it("a Messaging Service sending from a Canadian number does not text a US number", async () => {
    const sender = { messagingServiceSid: MG, senderE164: CA_SENDER };
    expect(await isSmsDestinationBlocked(recordingAdmin, { studioId: STUDIO, to: US_TO, sender })).toBe(true);
    expect(calls).toEqual([]);
  });

  it("a Messaging Service sending from a US toll-free number texts a US number, keyed by that number", async () => {
    const sender = { messagingServiceSid: MG, senderE164: TOLL_FREE };
    expect(await isSmsDestinationBlocked(recordingAdmin, { studioId: STUDIO, to: US_TO, sender })).toBe(false);
    await noteSmsSendDestination(recordingAdmin, { messageId: "00000000-0000-4000-8000-0000000000bb", to: US_TO, sender });
    expect(calls).toEqual([
      { fn: "sms_destination_blocked", key: TOLL_FREE },
      { fn: "note_sms_send_destination", key: TOLL_FREE },
    ]);
  });

  it("the sender given for the send is judged, not the platform number", async () => {
    vi.stubEnv("TWILIO_FROM_NUMBER", CA_SENDER);
    expect(await isSmsDestinationBlocked(recordingAdmin, { studioId: STUDIO, to: US_TO, sender: { messagingServiceSid: null, senderE164: SENDER } })).toBe(false);
    vi.stubEnv("TWILIO_FROM_NUMBER", SENDER);
    expect(await isSmsDestinationBlocked(recordingAdmin, { studioId: STUDIO, to: US_TO, sender: { messagingServiceSid: null, senderE164: CA_SENDER } })).toBe(true);
    vi.unstubAllEnvs();
    expect(calls.map((c) => c.key)).toEqual([SENDER]);
  });

  it("a sender with no known number is refused, never checked or noted under a guess", async () => {
    const sender = { messagingServiceSid: MG, senderE164: null };
    expect(await isSmsDestinationBlocked(recordingAdmin, { studioId: STUDIO, to: CA_TO, sender })).toBe(true);
    await noteSmsSendDestination(recordingAdmin, { messageId: "00000000-0000-4000-8000-0000000000bc", to: CA_TO, sender });
    expect(calls).toEqual([]);
  });

  it.each([
    ["no approved sender", "no_active_sender", "no_approved_sender"],
    ["a sender read that failed", "read_failed", "sender_read_failed"],
  ])("with %s, nothing is read, claimed or sent, and the reason is recorded", async (_l, refusal, reason) => {
    senderResolution.pinned = { ok: false, reason: refusal };
    expect(await send24hReminderSmsToClient(reminder(CA_TO))).toEqual({ ok: false, skipped: true, reason });
    expect(db.rpcs).toEqual(["(sender resolved)"]);
    expect(providerCalls).toEqual([]);
  });

  it("a US studio's own toll-free number in its Messaging Service texts a US client, keyed and noted by that number", async () => {
    const TOLL_FREE = "+18335550111";
    for (const [key, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(key, value);
    senderResolution.pinned = { ok: true, source: "studio", account: US_STUDIO_ACCOUNT, messagingServiceSid: MG, senderE164: TOLL_FREE };
    expect((await send24hReminderSmsToClient(reminder(US_TO))).ok).toBe(true);
    expect(providerFroms).toEqual([TOLL_FREE]);
    expect([...db.ledger.values()].map((r) => r.noted?.sender)).toEqual([TOLL_FREE]);
  });

  it("a waitlist invitation whose studio has no approved sender is settled skipped with that reason, unchecked", async () => {
    senderResolution.pinned = { ok: false, reason: "no_active_sender" };
    const settles: Array<Record<string, unknown>> = [];
    const base = fakeAdmin();
    const admin = {
      rpc(fn: string, args: Record<string, unknown>) {
        if (fn === "claim_waitlist_invitation_sms") {
          return Promise.resolve({
            data: [{ result: "claimed", message_id: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d12", phone: CA_TO, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, mobile_verified_at: "2026-09-01T00:05:00Z", expires_at: "2026-12-21T17:00:00.000Z" }],
            error: null,
          });
        }
        if (fn === "settle_sms_message") settles.push(args);
        return base.rpc(fn, args);
      },
    } as unknown as SupabaseClient;
    const out = await sendWaitlistInvitationSms({
      admin,
      studio: { id: STUDIO, name: "Test Studio", timezone: "America/Toronto" },
      invitationId: "inv-mg",
      invitationUrl: "https://hone.care/invitation/x",
      phoneSuppression: async () => ({ ok: true, suppressed: false }),
      textChoice: async () => ({ ok: true, emailOnly: false }),
    });
    expect(out).toEqual({ state: "skipped", reason: "no_approved_sender" });
    expect(settles).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "no_approved_sender" })]);
    expect(db.rpcs).not.toContain("sms_destination_blocked");
    expect(providerCalls).toEqual([]);
  });

  it("a sender change: blocks stay with the number that was blocked, and come back if the studio returns to it", async () => {
    await blockUsDestination();
    process.env.TWILIO_FROM_NUMBER = OTHER_US_SENDER;
    expect((await send2hReminderSmsToClient(reminder(US_TO))).ok).toBe(true);
    expect(providerFroms).toEqual([OTHER_US_SENDER]);
    process.env.TWILIO_FROM_NUMBER = SENDER;
    expect(await send2hReminderSmsToClient({ ...reminder(US_TO), appointmentId: "appt-3" })).toEqual({ ok: false, skipped: true, reason: "destination_blocked" });
    expect(providerCalls).toEqual([US_TO]);
  });

  it("cross-studio isolation: one studio's block never stops another studio's text", async () => {
    await blockUsDestination();
    const OTHER_STUDIO = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const other = await send2hReminderSmsToClient({ ...reminder(US_TO), studio: { ...studio, id: OTHER_STUDIO } });
    expect(other.ok).toBe(true);
    expect(providerCalls).toEqual([US_TO]);
  });
});

describe("the Canadian shared-number studios keep texting (synthetic copies of their configuration)", () => {
  const SHARED_CA = "+16045550100";
  const confirm = (s: typeof studio, phone: string) =>
    sendBookingConfirmationSmsToClient({
      admin: fakeAdmin(),
      appointmentId: "appt-c",
      startsAt: new Date("2026-12-21T17:00:00.000Z"),
      timezone: "America/Vancouver",
      studio: s,
      client: { phone, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: null,
      manageUrl: null,
    });
  beforeEach(() => {
    process.env.TWILIO_FROM_NUMBER = SHARED_CA;
    delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  });

  it("the texting studio (confirmation and 24h on, 2h off): Canadian clients are texted from the shared number", async () => {
    const texting = { ...studio, send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: false };
    expect((await confirm(texting, CA_TO)).ok).toBe(true);
    expect((await send24hReminderSmsToClient({ ...reminder(CA_TO), studio: texting })).ok).toBe(true);
    expect(await send2hReminderSmsToClient({ ...reminder(CA_TO), studio: texting })).toMatchObject({ ok: false, skipped: true });
    expect(providerCalls).toEqual([CA_TO, CA_TO]);
    expect(providerFroms).toEqual([SHARED_CA, SHARED_CA]);
  });

  it("the texting studio: a US client is refused before any claim, never texted from the shared number", async () => {
    const texting = { ...studio, send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: false };
    expect(await confirm(texting, US_TO)).toEqual({ ok: false, skipped: true, reason: "destination_blocked" });
    expect(pastConsent()).toEqual([]);
    expect(providerCalls).toEqual([]);
  });

  it("the studio with every switch off sends nothing", async () => {
    const off = { ...studio, send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false };
    expect(await confirm(off, CA_TO)).toMatchObject({ ok: false, skipped: true });
    expect(await send24hReminderSmsToClient({ ...reminder(CA_TO), studio: off })).toMatchObject({ ok: false, skipped: true });
    expect(await send2hReminderSmsToClient({ ...reminder(CA_TO), studio: off })).toMatchObject({ ok: false, skipped: true });
    expect(providerCalls).toEqual([]);
  });
});
