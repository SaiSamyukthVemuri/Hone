import { claimRowV2 } from "../../fixtures/reminder-claim-v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
// The real allowlist and payment-country reads run here: the active Canadian studio and the US studio differ only in what the database says.
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
vi.mock("@/lib/sms/delivery-ledger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/delivery-ledger")>()),
  settleSmsMessage: () => Promise.resolve(),
  smsStatusCallbackUrl: () => null,
}));
vi.mock("@/lib/sms/consent-ledger-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/consent-ledger-store")>()),
  noteProviderOptOut: () => Promise.resolve(),
}));
const alerts = vi.hoisted(() => [] as { event: string }[]);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: (a: { event: string }) => Promise.resolve(void alerts.push(a)) }));
import { SMS_STUDIO_ALLOWLIST_ENV } from "@/lib/sms/studio-allowlist";
import { SMS_SHARED_SENDER_COUNTRIES_ENV } from "@/lib/sms/shared-sender-countries";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import {
  send24hReminderSmsToClient,
  send2hReminderSmsToClient,
  sendBookingConfirmationSmsToClient,
} from "@/lib/sms/send-appointment";

// Synthetic ids only. ACTIVE_CA is the Canadian studio texting today, SECOND_CA the second Canadian studio, US_STUDIO a US studio.
const ACTIVE_CA = "a1111111-1111-4111-8111-111111111111";
const SECOND_CA = "b2222222-2222-4222-8222-222222222222";
const US_STUDIO = "c3333333-3333-4333-8333-333333333333";
const SHARED_FROM = "+16045550100";
const OTHER_NUMBER = "+16045550188";
const SID = `SM${"ab".repeat(16)}`;

type Read = { data: unknown; error: unknown };
const CA: Read = { data: { payment_country: "CA", payment_currency: "cad" }, error: null };
const US: Read = { data: { payment_country: "US", payment_currency: "usd" }, error: null };
const NO_ROW: Read = { data: null, error: null };
const BROKEN: Read = { data: null, error: { code: "08006", message: "connection refused" } };
const absent = (fn: string, args: string): Read => ({
  data: null,
  error: { code: "PGRST202", message: `Could not find the function public.${fn}${args} in the schema cache`, hint: null },
});

let jurisdictions: Record<string, Read>;
let pauseRead: Read;
let fallbackRead: Read;
let legacyRead: Read;
const posts: URLSearchParams[] = [];
const claims: string[] = [];
const handoffs: Array<Record<string, unknown>> = [];
let rejectHandoff = false;

function from(table: string) {
  let studioId = "";
  const b: Record<string, unknown> = {};
  for (const m of ["select", "update", "insert", "is", "in", "lt", "gte", "lte", "order", "limit", "abortSignal"]) b[m] = () => b;
  b.eq = (column: string, value: string) => {
    if (column === "studio_id") studioId = value;
    return b;
  };
  b.maybeSingle = () =>
    Promise.resolve(table === "studio_payment_jurisdictions" ? (jurisdictions[studioId] ?? NO_ROW) : { data: null, error: null });
  b.single = () => Promise.resolve({ data: null, error: null });
  b.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve);
  return b;
}
const admin = {
  from,
  rpc: (fn: string, args?: Record<string, unknown>) => {
    if (fn === "resolve_approved_studio_sms_sender") return Promise.resolve({ data: [], error: null });
    if (fn === "studio_sms_pause_state") return Promise.resolve(pauseRead);
    if (fn === "shared_texting_state") return Promise.resolve({ data: [{ state: "off", by_itself: true }], error: null });
    if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve(fallbackRead);
    if (fn === "sms_legacy_stop_sender") return Promise.resolve(legacyRead);
    const permission = permissionRpc(fn, args);
    if (permission) return Promise.resolve(permission);
    if (fn.startsWith("claim_")) claims.push(fn);
    if (fn === "appointment_reminder_claim_is_current") return Promise.resolve({ data: true, error: null });
    if (fn === "begin_appointment_reminder_handoff") {
      handoffs.push(args ?? {});
      return Promise.resolve({ data: !rejectHandoff, error: null });
    }
    if (fn === "record_appointment_reminder_v2") return Promise.resolve({ data: "recorded", error: null });
    if (fn === "claim_appointment_reminder_v2") return Promise.resolve({ data: [claimRowV2({ result: "claimed", starts_at: "2026-10-09T17:00:00.000Z" })], error: null });
    if (fn === "claim_sms_send") return Promise.resolve({ data: true, error: null });
    if (fn === "begin_appointment_sms_message") return Promise.resolve({ data: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10", error: null });
    return Promise.resolve({ data: null, error: null });
  },
} as unknown as SupabaseClient;

const ENV_KEYS = [
  SMS_STUDIO_ALLOWLIST_ENV,
  SMS_SHARED_SENDER_COUNTRIES_ENV,
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_FROM_NUMBER",
  "TWILIO_MESSAGING_SERVICE_SID",
  "VERCEL_ENV",
];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
let errors: ReturnType<typeof vi.spyOn>;

// the active Canadian studio's production shape: listed with SECOND_CA, countries unset, paid in Canada, E.164 shared From,
// readable unpaused pause state, no fallback refusal, no legacy STOP sender.
beforeEach(() => {
  posts.length = claims.length = alerts.length = handoffs.length = 0;
  rejectHandoff = false;
  client.phone = "604-555-0199";
  jurisdictions = { [ACTIVE_CA]: CA, [SECOND_CA]: CA, [US_STUDIO]: US };
  pauseRead = { data: { paused: false }, error: null };
  fallbackRead = { data: false, error: null };
  legacyRead = { data: { sender: null }, error: null };
  for (const k of ENV_KEYS) delete process.env[k];
  process.env[SMS_STUDIO_ALLOWLIST_ENV] = `${ACTIVE_CA},${SECOND_CA}`;
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "synthetic-token";
  process.env.TWILIO_FROM_NUMBER = SHARED_FROM;
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    posts.push(new URLSearchParams(init.body));
    return Promise.resolve(new Response(JSON.stringify({ sid: SID }), { status: 201 }));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
const client = { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null };
const reminderInput = (studioId: string) => ({
  admin,
  appointmentId: "00000000-0000-4000-8000-000000000001",
  clientId: "00000000-0000-4000-8000-000000000003",
  window: { startIso: "2026-10-09T00:00:00.000Z", endIso: "2026-10-10T00:00:00.000Z" },
  timezone: "America/Vancouver",
  studio: studio(studioId) as never,
  client,
  manageUrlFor: () => null,
  phoneSuppression: () => Promise.resolve({ ok: true as const, suppressed: false }),
});
const sends = {
  "24h reminder": (id: string) => send24hReminderSmsToClient(reminderInput(id)),
  "2h reminder": (id: string) => send2hReminderSmsToClient(reminderInput(id)),
  "booking confirmation": (id: string) =>
    sendBookingConfirmationSmsToClient({
      admin,
      appointmentId: "00000000-0000-4000-8000-000000000001",
      startsAt: new Date("2026-10-09T17:00:00.000Z"),
      timezone: "America/Vancouver",
      studio: studio(id) as never,
      client,
      intakeUrl: null,
      manageUrl: null,
      phoneSuppression: () => Promise.resolve({ ok: true as const, suppressed: false }),
    }),
};
const postedFrom = () => posts.map((p) => ({ from: p.get("From"), to: p.get("To"), service: p.get("MessagingServiceSid") }));
const loggedEvents = () => errors.mock.calls.map((c: unknown[]) => { try { return JSON.parse(String(c[0])) as Record<string, unknown>; } catch { return {}; } });

describe("A. the active Canadian studio's production shape keeps texting from the shared number after the rollout", () => {
  it.each(Object.entries(sends))("the %s is POSTed to Twilio From the shared number", async (_name, send) => {
    expect(await send(ACTIVE_CA)).toMatchObject({ ok: true });
    expect(postedFrom()).toEqual([{ from: SHARED_FROM, to: "+16045550199", service: null }]);
  });

  it("before 0427 is applied (its pause, fallback and legacy-STOP functions are missing) every send still POSTs From the shared number", async () => {
    pauseRead = absent("studio_sms_pause_state", "(p_studio_id)");
    fallbackRead = absent("studio_sms_shared_fallback_refused", "(p_studio_id)");
    legacyRead = absent("sms_legacy_stop_sender", " without parameters");
    for (const send of Object.values(sends)) expect(await send(ACTIVE_CA)).toMatchObject({ ok: true });
    expect(postedFrom().map((p) => p.from)).toEqual([SHARED_FROM, SHARED_FROM, SHARED_FROM]);
  });
});

type Gate = { gate: string; change: () => void; reason: "no_approved_sender" | "sender_read_failed" };
const GATES: Gate[] = [
  { gate: "1 allowlist unset", change: () => delete process.env[SMS_STUDIO_ALLOWLIST_ENV], reason: "no_approved_sender" },
  { gate: "1 allowlist empty", change: () => (process.env[SMS_STUDIO_ALLOWLIST_ENV] = ""), reason: "no_approved_sender" },
  { gate: "1 allowlist malformed (trailing comma)", change: () => (process.env[SMS_STUDIO_ALLOWLIST_ENV] = `${ACTIVE_CA},${SECOND_CA},`), reason: "no_approved_sender" },
  { gate: "1 allowlist omits the active Canadian studio", change: () => (process.env[SMS_STUDIO_ALLOWLIST_ENV] = SECOND_CA), reason: "no_approved_sender" },
  { gate: "1 allowlist is the runbook's no-studio value", change: () => (process.env[SMS_STUDIO_ALLOWLIST_ENV] = "00000000-0000-0000-0000-000000000000"), reason: "no_approved_sender" },
  { gate: "2 countries set to US only", change: () => (process.env[SMS_SHARED_SENDER_COUNTRIES_ENV] = "US"), reason: "no_approved_sender" },
  { gate: "2 countries malformed", change: () => (process.env[SMS_SHARED_SENDER_COUNTRIES_ENV] = "CA,MX"), reason: "no_approved_sender" },
  { gate: "3 payment jurisdiction row missing", change: () => (jurisdictions[ACTIVE_CA] = NO_ROW), reason: "no_approved_sender" },
  { gate: "3 payment country recorded as US", change: () => (jurisdictions[ACTIVE_CA] = US), reason: "no_approved_sender" },
  { gate: "3 payment jurisdiction unreadable", change: () => (jurisdictions[ACTIVE_CA] = BROKEN), reason: "sender_read_failed" },
  { gate: "4 TWILIO_FROM_NUMBER unset", change: () => delete process.env.TWILIO_FROM_NUMBER, reason: "no_approved_sender" },
  { gate: "4 TWILIO_FROM_NUMBER not a phone number", change: () => (process.env.TWILIO_FROM_NUMBER = "not-a-number"), reason: "no_approved_sender" },
  // Gate 4 is literal E.164 (+1 NANP for the shared Canadian number). The dashed form below used to be normalized and SENT; it now refuses.
  { gate: "4 TWILIO_FROM_NUMBER dashed local form 604-555-0100", change: () => (process.env.TWILIO_FROM_NUMBER = "604-555-0100"), reason: "no_approved_sender" },
  { gate: "4 TWILIO_FROM_NUMBER without the plus", change: () => (process.env.TWILIO_FROM_NUMBER = "16045550100"), reason: "no_approved_sender" },
  { gate: "4 TWILIO_FROM_NUMBER with spaces", change: () => (process.env.TWILIO_FROM_NUMBER = "+1 604 555 0100"), reason: "no_approved_sender" },
  { gate: "4 TWILIO_FROM_NUMBER with surrounding whitespace", change: () => (process.env.TWILIO_FROM_NUMBER = " +16045550100 "), reason: "no_approved_sender" },
  { gate: "4 TWILIO_FROM_NUMBER an E.164 number outside +1", change: () => (process.env.TWILIO_FROM_NUMBER = "+447700900123"), reason: "no_approved_sender" },
  { gate: "5 the active Canadian studio paused", change: () => (pauseRead = { data: { paused: true }, error: null }), reason: "no_approved_sender" },
  { gate: "5 pause state unreadable", change: () => (pauseRead = BROKEN), reason: "sender_read_failed" },
  { gate: "6 shared fallback refused", change: () => (fallbackRead = { data: true, error: null }), reason: "no_approved_sender" },
  { gate: "6 fallback answer unreadable", change: () => (fallbackRead = BROKEN), reason: "sender_read_failed" },
  { gate: "7 legacy STOP sender names another number", change: () => (legacyRead = { data: { sender: OTHER_NUMBER }, error: null }), reason: "no_approved_sender" },
  { gate: "7 legacy STOP sender unreadable", change: () => (legacyRead = BROKEN), reason: "sender_read_failed" },
];

describe("B. each single change that would silence the active Canadian studio (the rollout must make none of them)", () => {
  it.each(GATES)("gate $gate: refused ($reason) and nothing is POSTed", async ({ change, reason }) => {
    change();
    for (const send of Object.values(sends)) expect(await send(ACTIVE_CA)).toEqual({ ok: false, skipped: true, reason });
    expect(posts).toEqual([]);
  });

  it("control: with no change the active Canadian studio is admitted, so every row above is refused by its own change", async () => {
    expect(await resolveStudioSmsSender(admin, ACTIVE_CA)).toEqual({ ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164: SHARED_FROM });
  });
});

describe("C. the US studio (a US studio) is never routed through the shared Canadian number", () => {
  const configs: Array<[string, string | undefined]> = [
    ["countries unset", undefined],
    ["countries CA,US", "CA,US"],
  ];
  it.each(configs)("listed with the active Canadian studio and SECOND_CA, %s: refused as not Canadian, and nothing is POSTed", async (_name, countries) => {
    process.env[SMS_STUDIO_ALLOWLIST_ENV] = `${ACTIVE_CA},${SECOND_CA},${US_STUDIO}`;
    if (countries !== undefined) process.env[SMS_SHARED_SENDER_COUNTRIES_ENV] = countries;
    expect(await resolveStudioSmsSender(admin, US_STUDIO)).toEqual({ ok: false, reason: "no_active_sender" });
    expect(loggedEvents()).toContainEqual(expect.objectContaining({ event: "sms_shared_sender_not_canadian_studio", country: "US" }));
    for (const send of Object.values(sends)) expect(await send(US_STUDIO)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(posts).toEqual([]);
    expect(await sends["24h reminder"](ACTIVE_CA)).toMatchObject({ ok: true });
    expect(postedFrom().map((p) => p.from)).toEqual([SHARED_FROM]);
  });
});

describe("D. a client of the active Canadian studio whose phone the shared number never texts", () => {
  it.each(Object.entries(sends))("the %s is skipped before the claim: nothing POSTed, no attempt spent, no failure alert", async (_name, send) => {
    client.phone = "206-555-0199";
    expect(await send(ACTIVE_CA)).toEqual({ ok: false, skipped: true, reason: "outside_sender_scope" });
    await new Promise((done) => setTimeout(done, 0));
    expect({ posts, claims, alerts }).toEqual({ posts: [], claims: [], alerts: [] });
    client.phone = "604-555-0199";
    expect(await send(ACTIVE_CA)).toMatchObject({ ok: true });
    expect(claims).toHaveLength(1);
  });
});

describe("the shared sender uses one timed reminder handoff per interval", () => {
  it.each(["24h", "2h"] as const)("checks the %s slot and discloses no recipient in its claim", async (interval) => {
    const send = interval === "24h" ? sends["24h reminder"] : sends["2h reminder"];
    expect(await send(ACTIVE_CA)).toMatchObject({ ok: true });
    expect(claims).toEqual(["claim_appointment_reminder_v2"]);
    expect(handoffs).toEqual([expect.objectContaining({
      p_studio_id: ACTIVE_CA, p_channel: "sms", p_kind: "reminder_" + interval, p_generation: 1,
      p_client_id: "00000000-0000-4000-8000-000000000003", p_destination_digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    })]);
    expect(JSON.stringify(handoffs)).not.toContain("6045550199");
    expect(posts).toHaveLength(1);
  });
  it("does not fall back to a legacy send when the reminder changed during setup", async () => {
    rejectHandoff = true;
    expect(await sends["24h reminder"](ACTIVE_CA)).toMatchObject({ skipped: true, reason: "reminder_superseded" });
    expect(handoffs).toHaveLength(1);
    expect(posts).toEqual([]);
  });
});
