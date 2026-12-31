import { claimRowV2 } from "../../fixtures/reminder-claim-v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
vi.unmock("@/lib/sms/studio-allowlist");
const settles: Array<{ messageId: string; outcome: Record<string, unknown> }> = [];
vi.mock("@/lib/sms/delivery-ledger", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/delivery-ledger")>();
  const target = {
    phone: "+16045550199",
    smsConsentAt: "2026-09-01T00:00:00Z",
    smsOptedOutAt: null,
    mobileVerifiedAt: "2026-09-01T00:05:00Z",
  };
  return {
    ...real,
    claimWaitlistInvitationSms: () =>
      Promise.resolve({ result: "claimed", messageId: "row-inv", target: { ...target, expiresAt: "2026-10-09T17:00:00.000Z" } }),
    settleSmsMessage: (_a: unknown, messageId: string, outcome: Record<string, unknown>) => {
      settles.push({ messageId, outcome });
      return Promise.resolve();
    },
    smsStatusCallbackUrl: () => null,
  };
});
vi.mock("@/lib/sms/consent-ledger-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/consent-ledger-store")>()),
  noteProviderOptOut: () => Promise.resolve(),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
import { SMS_STUDIO_ALLOWLIST_ENV } from "@/lib/sms/studio-allowlist";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { send24hReminderSmsToClient } from "@/lib/sms/send-appointment";
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";

const LISTED = "11111111-1111-4111-8111-111111111111";
const UNLISTED = "22222222-2222-4222-8222-222222222222";
const SHARED_FROM = "+16045550100";
const STUDIO_ROW = { messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: "+16045550111" };
const SID = `SM${"ab".repeat(16)}`;

type SenderRead = { data: unknown; error: unknown };
let senderRead: SenderRead;
let pauseRead: SenderRead;
let legacyRead: SenderRead;
let fallbackRead: SenderRead;
let ledgerKeywords: unknown[] = [];
const rpcs: string[] = [];
const posts: URLSearchParams[] = [];

function chain(): Record<string, unknown> {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "update", "insert", "eq", "is", "in", "lt", "gte", "lte", "order", "limit", "abortSignal"]) b[m] = () => b;
  b.maybeSingle = () => Promise.resolve({ data: null, error: null });
  b.single = () => Promise.resolve({ data: null, error: null });
  b.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve);
  return b;
}
const admin = {
  from: () => chain(),
  rpc: (fn: string, args?: Record<string, unknown>) => {
    rpcs.push(fn);
    if (fn === "resolve_approved_studio_sms_sender") return Promise.resolve(senderRead);
    if (fn === "studio_sms_pause_state") return Promise.resolve(pauseRead);
    if (fn === "sms_legacy_stop_sender") return Promise.resolve(legacyRead);
    if (fn === "shared_texting_state") return Promise.resolve({ data: [{ state: "off", by_itself: true }], error: null });
    if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve(fallbackRead);
    const permission = permissionRpc(fn, args);
    if (permission && fn === "sms_send_permission_facts") {
      return Promise.resolve({ ...permission, data: { ...(permission.data as object), keywords: ledgerKeywords } });
    }
    if (permission) return Promise.resolve(permission);
    if (fn === "appointment_reminder_claim_is_current" || fn === "begin_appointment_reminder_handoff") return Promise.resolve({ data: true, error: null });
    if (fn === "record_appointment_reminder_v2") return Promise.resolve({ data: "recorded", error: null });
    if (fn === "claim_appointment_reminder_v2") return Promise.resolve({ data: [claimRowV2({ result: "claimed", starts_at: "2026-10-09T17:00:00.000Z" })], error: null });
    if (fn === "begin_appointment_sms_message") return Promise.resolve({ data: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10", error: null });
    return Promise.resolve({ data: null, error: null });
  },
} as unknown as SupabaseClient;

const ENV_KEYS = [SMS_STUDIO_ALLOWLIST_ENV, "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_MESSAGING_SERVICE_SID", "VERCEL_ENV"];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
beforeEach(() => {
  settles.length = 0;
  rpcs.length = 0;
  posts.length = 0;
  senderRead = { data: [], error: null };
  pauseRead = { data: { paused: false }, error: null };
  legacyRead = { data: { sender: null }, error: null };
  fallbackRead = { data: false, error: null };
  ledgerKeywords = [];
  for (const k of ENV_KEYS) delete process.env[k];
  process.env[SMS_STUDIO_ALLOWLIST_ENV] = LISTED;
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "synthetic-token";
  process.env.TWILIO_FROM_NUMBER = SHARED_FROM;
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    posts.push(new URLSearchParams(init.body));
    return Promise.resolve(new Response(JSON.stringify({ sid: SID }), { status: 201 }));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const studio = (id: string) => ({
  id,
  name: "Synthetic Studio",
  timezone: "America/Vancouver",
  send_confirmation_sms: true,
  send_24h_sms_reminders: true,
  send_2h_sms_reminders: true,
});
function reminder(studioId: string) {
  return send24hReminderSmsToClient({
    admin,
    appointmentId: "00000000-0000-4000-8000-000000000001",
    clientId: "00000000-0000-4000-8000-000000000003",
    window: { startIso: "2026-10-09T00:00:00.000Z", endIso: "2026-10-10T00:00:00.000Z" },
    timezone: "America/Vancouver",
    studio: studio(studioId) as never,
    client: { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null },
    manageUrlFor: () => null,
    phoneSuppression: () => Promise.resolve({ ok: true, suppressed: false }),
  });
}
function invitation(studioId: string) {
  return sendWaitlistInvitationSms({
    admin,
    studio: { id: studioId, name: "Synthetic Studio", timezone: "America/Vancouver" },
    invitationId: "inv-1",
    invitationUrl: "https://example.test/invitation/x",
    sleep: () => Promise.resolve(),
    phoneSuppression: () => Promise.resolve({ ok: true as const, suppressed: false }),
    nowMs: Date.parse("2026-10-08T19:00:00.000Z"),
  });
}
const sentFrom = () => posts.map((p) => ({ from: p.get("From"), service: p.get("MessagingServiceSid") }));

describe("a studio whose own number has a keyword row never falls back to the shared number (STOP is per number)", () => {
  it("own number never used (no keyword row): a listed studio keeps the shared sender while its approval is pending", async () => {
    process.env[SMS_STUDIO_ALLOWLIST_ENV] = LISTED;
    expect(await resolveStudioSmsSender(admin, LISTED)).toMatchObject({ ok: true, source: "shared", account: LEGACY, senderE164: SHARED_FROM });
  });
  it("own number has a keyword row (it sent, a STOP was carried to it or sent to it): no shared fallback in either allowlist mode, and nothing is posted", async () => {
    fallbackRead = { data: true, error: null };
    for (const list of [undefined, LISTED]) {
      if (list === undefined) delete process.env[SMS_STUDIO_ALLOWLIST_ENV];
      else process.env[SMS_STUDIO_ALLOWLIST_ENV] = list;
      expect(await resolveStudioSmsSender(admin, LISTED), String(list)).toEqual({ ok: false, reason: "no_active_sender" });
    }
    expect(await reminder(LISTED)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(posts).toEqual([]);
  });
  it("an unreadable answer fails closed; only the named function missing reads as not applied (allow)", async () => {
    for (const read of [{ data: null, error: { code: "08006", message: "connection" } }, { data: "x", error: null }]) {
      fallbackRead = read;
      expect(await resolveStudioSmsSender(admin, LISTED), JSON.stringify(read)).toEqual({ ok: false, reason: "read_failed" });
    }
    fallbackRead = { data: null, error: { code: "PGRST202", message: "Could not find the function public.studio_sms_shared_fallback_refused(p_studio_id) in the schema cache", hint: null } };
    expect(await resolveStudioSmsSender(admin, LISTED)).toMatchObject({ ok: true, source: "shared" });
  });
});

describe("(a) an allowlisted studio with no sender row keeps texting from the shared sender", () => {
  it("the resolver answers with the shared From number and no Messaging Service", async () => {
    expect(await resolveStudioSmsSender(admin, LISTED)).toEqual({
      ok: true,
      source: "shared", account: LEGACY,
      messagingServiceSid: null,
      senderE164: SHARED_FROM,
    });
  });
  it("a reminder is posted From the shared number, with no MessagingServiceSid", async () => {
    expect(await reminder(LISTED)).toMatchObject({ ok: true });
    expect(sentFrom()).toEqual([{ from: SHARED_FROM, service: null }]);
  });
  it("a waitlist invitation is posted From the shared number", async () => {
    expect((await invitation(LISTED)).state).toBe("accepted");
    expect(sentFrom()).toEqual([{ from: SHARED_FROM, service: null }]);
  });
});

describe("(b) a studio neither allowlisted nor holding an approved sender skips, and nothing reaches the provider", () => {
  it("the reminder skips as no_approved_sender before any claim, so no attempt is spent", async () => {
    expect(await reminder(UNLISTED)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(posts).toEqual([]);
    expect(rpcs).not.toContain("claim_appointment_reminder_v2");
    expect(rpcs).not.toContain("begin_appointment_sms_message");
  });
  it("the waitlist invitation is settled skipped with no_approved_sender", async () => {
    expect(await invitation(UNLISTED)).toEqual({ state: "skipped", reason: "no_approved_sender" });
    expect(settles.map((s) => s.outcome)).toEqual([{ outcome: "skipped", skipReason: "no_approved_sender" }]);
    expect(posts).toEqual([]);
  });
  it("an allowlisted studio still skips when the shared sender is not a usable number", async () => {
    for (const from of [undefined, "", "not-a-number"]) {
      if (from === undefined) delete process.env.TWILIO_FROM_NUMBER;
      else process.env.TWILIO_FROM_NUMBER = from;
      expect(await reminder(LISTED), String(from)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    }
    expect(posts).toEqual([]);
  });
  it("an allowlisted studio the operator paused does not fall back to the shared sender", async () => {
    pauseRead = { data: { paused: true }, error: null };
    expect(await reminder(LISTED)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(await invitation(LISTED)).toEqual({ state: "skipped", reason: "no_approved_sender" });
    expect(posts).toEqual([]);
  });
  it("an allowlisted studio whose pause state cannot be read does not fall back either", async () => {
    pauseRead = { data: null, error: { message: "connection refused" } };
    expect(await reminder(LISTED)).toEqual({ ok: false, skipped: true, reason: "sender_read_failed" });
    expect(posts).toEqual([]);
  });
  it("pre-stack STOPs named to the shared number: the same number keeps sending; another number, or an unreadable name, sends nothing", async () => {
    legacyRead = { data: { sender: SHARED_FROM }, error: null };
    expect(await reminder(LISTED)).toMatchObject({ ok: true });
    expect(sentFrom()).toEqual([{ from: SHARED_FROM, service: null }]);
    posts.length = 0;
    legacyRead = { data: { sender: "+16045550199" }, error: null };
    expect(await reminder(LISTED)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    legacyRead = { data: null, error: { message: "connection refused" } };
    expect(await reminder(LISTED)).toEqual({ ok: false, skipped: true, reason: "sender_read_failed" });
    expect(posts).toEqual([]);
  });
  it("HON-93 (12 Dec): an UNSET or empty allowlist gives nobody the shared sender (fails closed); production must set it before this deploy", async () => {
    for (const value of [undefined, ""]) {
      if (value === undefined) delete process.env[SMS_STUDIO_ALLOWLIST_ENV];
      else process.env[SMS_STUDIO_ALLOWLIST_ENV] = value;
      for (const studio of [LISTED, UNLISTED]) {
        expect(await resolveStudioSmsSender(admin, studio), `${String(value)} ${studio}`).toEqual({ ok: false, reason: "no_active_sender" });
      }
    }
  });
  it("a SET but malformed allowlist gives nobody the shared sender (fails closed) and logs it", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const value of [`${LISTED},`, "*"]) {
      process.env[SMS_STUDIO_ALLOWLIST_ENV] = value;
      expect(await resolveStudioSmsSender(admin, LISTED), value).toEqual({ ok: false, reason: "no_active_sender" });
    }
    expect(errors.mock.calls.map((c) => JSON.parse(String(c[0])).event)).toContain("sms_studio_allowlist_malformed");
  });

});

describe("(c) an approved sender wins over the shared sender", () => {
  beforeEach(() => {
    senderRead = { data: [STUDIO_ROW], error: null };
  });
  it("an allowlisted studio with an approved row sends from its own number and Messaging Service", async () => {
    expect(await reminder(LISTED)).toMatchObject({ ok: true });
    expect((await invitation(LISTED)).state).toBe("accepted");
    expect(sentFrom()).toEqual([
      { from: STUDIO_ROW.phone_number, service: STUDIO_ROW.messaging_service_sid },
      { from: STUDIO_ROW.phone_number, service: STUDIO_ROW.messaging_service_sid },
    ]);
  });
  it("a studio that is not allowlisted texts once it has an approved sender", async () => {
    expect(await reminder(UNLISTED)).toMatchObject({ ok: true });
    expect((await invitation(UNLISTED)).state).toBe("accepted");
    expect(sentFrom()).toEqual([
      { from: STUDIO_ROW.phone_number, service: STUDIO_ROW.messaging_service_sid },
      { from: STUDIO_ROW.phone_number, service: STUDIO_ROW.messaging_service_sid },
    ]);
  });
});

describe("(e) a Messaging Service keeps the exact shared sender throughout consent and delivery", () => {
  const ENV_SERVICE = `MG${"e".repeat(32)}`;
  beforeEach(() => {
    process.env.TWILIO_MESSAGING_SERVICE_SID = ENV_SERVICE;
  });
  it("posts the configured From alongside the service so the provider cannot select another number", async () => {
    expect(await resolveStudioSmsSender(admin, LISTED)).toEqual({ ok: true, source: "shared", account: LEGACY, messagingServiceSid: ENV_SERVICE, senderE164: SHARED_FROM });
    expect(await reminder(LISTED)).toMatchObject({ ok: true });
    expect(await invitation(LISTED)).toMatchObject({ state: "accepted" });
    expect(sentFrom()).toEqual([
      { from: SHARED_FROM, service: ENV_SERVICE },
      { from: SHARED_FROM, service: ENV_SERVICE },
    ]);
  });
  it("refuses an unidentified From with a service instead of letting the provider choose", async () => {
    delete process.env.TWILIO_FROM_NUMBER;
    expect(await resolveStudioSmsSender(admin, LISTED)).toEqual({ ok: false, reason: "no_active_sender" });
    expect(await reminder(LISTED)).toMatchObject({ ok: false });
    expect(await invitation(LISTED)).toMatchObject({ state: "skipped" });
    expect(posts).toHaveLength(0);
  });
  it("blocks both delivery paths if a configured From disagrees with the historical STOP scope", async () => {
    legacyRead = { data: { sender: "+16045550199" }, error: null };
    expect(await resolveStudioSmsSender(admin, LISTED)).toEqual({ ok: false, reason: "no_active_sender" });
    expect(await reminder(LISTED)).toMatchObject({ ok: false });
    expect(await invitation(LISTED)).toMatchObject({ state: "skipped" });
    expect(posts).toHaveLength(0);
  });
  it("a studio with an approved row still sends from its own row, never from the env Messaging Service", async () => {
    senderRead = { data: [STUDIO_ROW], error: null };
    expect(await reminder(LISTED)).toMatchObject({ ok: true });
    expect(sentFrom()).toEqual([{ from: STUDIO_ROW.phone_number, service: STUDIO_ROW.messaging_service_sid }]);
  });
});

describe("(d) a sender read that fails or is ambiguous never falls back to the shared sender", () => {
  for (const [label, read] of [
    ["read error", { data: null, error: { message: "connection refused" } }],
    ["two approved rows", { data: [STUDIO_ROW, { ...STUDIO_ROW, phone_number: "+16045550122" }], error: null }],
  ] as const) {
    it(label, async () => {
      senderRead = read;
      expect(await reminder(LISTED)).toEqual({ ok: false, skipped: true, reason: "sender_read_failed" });
      expect(await invitation(LISTED)).toEqual({ state: "skipped", reason: "sender_read_failed" });
      expect(posts).toEqual([]);
    });
  }
});

describe("owner decision, 11 Dec 2026 (decision 1): an own approved number texts without the shared-number allowlist, within consent and the studio's switches", () => {
  beforeEach(() => {
    senderRead = { data: [STUDIO_ROW], error: null };
  });
  const remind = (studioId: string, over: { studio?: Record<string, unknown>; client?: Record<string, unknown> } = {}) =>
    send24hReminderSmsToClient({
      admin,
      appointmentId: "00000000-0000-4000-8000-000000000001",
      clientId: "00000000-0000-4000-8000-000000000003",
      window: { startIso: "2026-10-09T00:00:00.000Z", endIso: "2026-10-10T00:00:00.000Z" },
      timezone: "America/Vancouver",
      studio: { ...studio(studioId), ...over.studio } as never,
      client: { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null, ...over.client } as never,
      manageUrlFor: () => null,
      phoneSuppression: () => Promise.resolve({ ok: true, suppressed: false }),
    });
  it("not on the allowlist, own approved number, texting switched on, client consented: sends from its own number", async () => {
    expect(await remind(UNLISTED)).toMatchObject({ ok: true });
    expect(sentFrom()).toEqual([{ from: STUDIO_ROW.phone_number, service: STUDIO_ROW.messaging_service_sid }]);
  });
  it("the studio's texting switch off: skipped, nothing posted", async () => {
    expect(await remind(UNLISTED, { studio: { send_24h_sms_reminders: false } })).toEqual({ ok: false, skipped: true, reason: "studio_toggle_off" });
    expect(posts).toEqual([]);
  });
  it("no client consent: skipped, nothing posted", async () => {
    expect(await remind(UNLISTED, { client: { sms_consent_at: null } })).toEqual({ ok: false, skipped: true, reason: "client_no_consent" });
    expect(posts).toEqual([]);
  });
  it("owner decision, 11 Dec 2026: a STOP carried to the new number blocks it until a START to it, and that START never overrides a studio withdrawal", async () => {
    const carried = { sender: STUDIO_ROW.phone_number, last_stop_at: "2026-09-02T00:00:00Z", last_start_at: null };
    ledgerKeywords = [carried];
    expect(await remind(UNLISTED)).toEqual({ ok: false, skipped: true, reason: "stopped" });
    ledgerKeywords = [{ ...carried, last_start_at: "2026-09-03T00:00:00Z" }];
    expect(await remind(UNLISTED)).toMatchObject({ ok: true });
    posts.length = 0;
    expect(
      await remind(UNLISTED, { client: { sms_opted_out_at: "2026-09-04T00:00:00Z", sms_opt_out_source: "practitioner" } }),
    ).toEqual({ ok: false, skipped: true, reason: "client_opted_out" });
    expect(posts).toEqual([]);
  });
  it("a studio-recorded withdrawal on the client row: skipped, nothing posted", async () => {
    expect(
      await remind(UNLISTED, { client: { sms_opted_out_at: "2026-09-02T00:00:00Z", sms_opt_out_source: "practitioner" } }),
    ).toEqual({ ok: false, skipped: true, reason: "client_opted_out" });
    expect(posts).toEqual([]);
  });
  it("paused (the approved-sender command returns no row) and not allowlisted: no sender, nothing posted", async () => {
    senderRead = { data: [], error: null };
    expect(await remind(UNLISTED)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(posts).toEqual([]);
  });
  it("the live shared-number studio keeps texting: allowlisted with no row of its own sends from the shared number", async () => {
    senderRead = { data: [], error: null };
    expect(await remind(LISTED)).toMatchObject({ ok: true });
    expect(sentFrom()).toEqual([{ from: SHARED_FROM, service: null }]);
  });
});

describe("HON-93: two listed Canadian studios on the shared number; STOP and START are per number (0427)", () => {
  const SECOND = UNLISTED;
  beforeEach(() => {
    process.env[SMS_STUDIO_ALLOWLIST_ENV] = `${LISTED},${SECOND}`;
  });
  it("a STOP to the shared number blocks both studios' texts to that phone; a later START to it restores both", async () => {
    const stop = { sender: SHARED_FROM, last_stop_at: "2026-09-02T00:00:00Z", last_start_at: null };
    ledgerKeywords = [stop];
    expect(await reminder(LISTED)).toEqual({ ok: false, skipped: true, reason: "stopped" });
    expect(await reminder(SECOND)).toEqual({ ok: false, skipped: true, reason: "stopped" });
    expect(posts).toEqual([]);
    ledgerKeywords = [{ ...stop, last_start_at: "2026-09-03T00:00:00Z" }];
    expect(await reminder(LISTED)).toMatchObject({ ok: true });
    expect(await reminder(SECOND)).toMatchObject({ ok: true });
    expect(sentFrom()).toEqual([{ from: SHARED_FROM, service: null }, { from: SHARED_FROM, service: null }]);
  });
  it("a STOP to another number does not block the shared number", async () => {
    ledgerKeywords = [{ sender: STUDIO_ROW.phone_number, last_stop_at: "2026-09-02T00:00:00Z", last_start_at: null }];
    expect(await reminder(LISTED)).toMatchObject({ ok: true });
    expect(await reminder(SECOND)).toMatchObject({ ok: true });
  });
});
