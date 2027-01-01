import { claimRowV2 } from "../../fixtures/reminder-claim-v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
import { madeUpTwilio } from "@/tests/lib/sms/helpers/made-up-twilio";
import { HONE_ENV, HONE_OPEN_ENV, LEGACY, LEGACY_ENV, LEGACY_SID, LEGACY_TOKEN, PARENT_SID, PARENT_TOKEN, US_STUDIO_ACCOUNT, US_SUB_SID, US_SUB_TOKEN } from "../../fixtures/twilio-accounts";
import { accountCredentials, registrationCredentials, sendingCredentials } from "@/lib/sms/account-credentials";
vi.unmock("@/lib/sms/studio-allowlist");
vi.mock("@/lib/sms/sender-account-read", async (load) => {
  const { US_STUDIO_ACCOUNT: account } = await import("@/tests/fixtures/twilio-accounts");
  const stored = { state: "stored", studioId: null, account, country: "US", stopped: false };
  return { ...(await load<object>()), readStoredSenderAccount: vi.fn(async () => stored) };
});
vi.unmock("@/lib/sms/studio-country");
vi.unmock("@/lib/sms/studio-pause");
const alerts = vi.hoisted(() => [] as Array<{ event: string; severity: string }>);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: { event: string; severity: string }) => void alerts.push(a), claimOpsAlertOnce: async (a: { event: string; severity: string }) => (alerts.push(a), "claimed") }));
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { providerError, PROVIDER_REQUEST_TIMEOUT_MS } from "@/lib/sms/provider/types";
import { readStoredSenderAccount } from "@/lib/sms/sender-account-read";
import type { TwilioAccount } from "@/lib/sms/twilio-account";
import { syncCampaignBindings } from "@/lib/sms/campaign-binding-sync";
import { startCustomerProfile } from "@/lib/sms/customer-profile";
import { OWN_NUMBER_WAYS, ownNumberPath } from "@/lib/sms/own-number-countries";
import { send24hReminderSmsToClient, send2hReminderSmsToClient, sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { startTollFreeVerification, verificationStartMessage } from "@/lib/sms/toll-free-verification";
import { twilioCustomerProfileProvider, twilioProvisioningProvider, twilioTollfreeInquiryStarter } from "@/lib/sms/provider/twilio-provider";
import { redactOpsAlertDetails, redactOpsAlertMessage } from "@/lib/ops/redact";
import { redactString } from "@/lib/observability/sentry-scrub";
import { subaccountKey } from "@/lib/sms/subaccount-key";
import { sendSmsSafely } from "@/lib/sms/twilio";
import { sendWaitlistJoinAckSms } from "@/lib/waitlist/delivery/join-ack-sms";
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";
import { alertIfSameAccount, honeAccountProblem, legacyCredentials, sendingOpen, statusReadsOpen } from "@/lib/sms/twilio-account";

const CANADIAN = "11111111-1111-4111-8111-111111111111";
const AMERICAN = "22222222-2222-4222-8222-222222222222";
const SHARED = "+16045550100";
const TOLL_FREE = "+18445550123";
const SERVICE = `MG${"7".repeat(32)}`;
const PHONE = "+16045550199";
const ROW = "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10";

type Row = { messaging_service_sid: string; phone_number: string };
let own: Record<string, Row[]>;
let claimedOnce: Set<string> | null;
let paused: string | null;
let relatedAccounts: unknown;
let missingNote: boolean;
let justRecorded: boolean;
let saveDuringLookup: boolean;
let changeOnLookup: (() => unknown) | null;
let recordedResume: boolean;
let countries: Record<string, "CA" | "US" | "missing" | "broken">;
const jurisdiction = (country: "CA" | "US" | "missing" | "broken") =>
  country === "broken"
    ? { data: null, error: { code: "08006" } }
    : { data: country === "missing" ? null : { payment_country: country, payment_currency: country === "US" ? "usd" : "cad" }, error: null };

function chain(table: string): Record<string, unknown> {
  let id = "";
  const b: Record<string, unknown> = {};
  for (const m of ["select", "update", "insert", "is", "in", "lt", "gte", "lte", "not", "gt", "or", "order", "limit", "abortSignal"]) b[m] = () => b;
  b.eq = (_column: string, value: string) => ((id = value), b);
  const one = () => Promise.resolve(table === "studio_payment_jurisdictions" ? jurisdiction(countries[id] ?? "missing") : { data: null, error: null });
  b.maybeSingle = one;
  b.single = one;
  b.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve);
  return b;
}
const admin = {
  from: chain,
  rpc: (fn: string, args: Record<string, unknown> = {}) => {
    const ok = (data: unknown) => Promise.resolve({ data, error: null });
    if (fn === "resolve_approved_studio_sms_sender") return ok(args.p_studio_id === paused ? [] : own[String(args.p_studio_id)] ?? []);
    if (fn === "studio_sms_pause_state") return ok({ paused: args.p_studio_id === paused });
    if (fn === "sms_legacy_stop_sender") return ok({ sender: null });
    if (fn === "studio_sms_shared_fallback_refused") return ok(false);
    if (fn === "shared_texting_state") return ok([{ state: "off", by_itself: true }]);
    if (fn === "waitlist_prospect_suppression_candidates") return chain(fn);
    if (claimedOnce && ["claim_sms_send", "claim_appointment_reminder_v2", "claim_waitlist_invitation_sms"].includes(fn)) {
      const claim = `${fn}:${String(args.p_kind ?? args.p_sms_type ?? args.p_invitation_id)}`;
      if (claimedOnce.has(claim)) return ok(fn === "claim_sms_send" ? false : [{ result: fn === "claim_appointment_reminder_v2" ? "not_claimed" : "already_claimed" }]);
      claimedOnce.add(claim);
    }
    if (fn === "appointment_reminder_claim_is_current" || fn === "begin_appointment_reminder_handoff") return Promise.resolve({ data: true, error: null });
    if (fn === "record_appointment_reminder_v2") return Promise.resolve({ data: "recorded", error: null });
    if (fn === "claim_appointment_reminder_v2") return ok([claimRowV2({ result: "claimed", starts_at: "2026-10-09T17:00:00.000Z" })]);
    if (fn === "begin_appointment_sms_message") return ok(ROW);
    if (fn === "claim_waitlist_invitation_sms" || fn === "claim_waitlist_join_ack_sms") {
      return ok([{ result: "claimed", message_id: ROW, phone: PHONE, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, mobile_verified_at: null, expires_at: "2026-10-09T17:00:00.000Z" }]);
    }
    if (fn === "note_sms_send_destination") return ok(!missingNote);
    if (fn === "unrecorded_twilio_messages") {
      if (saveDuringLookup) justRecorded = true;
      return ok(recordedResume || justRecorded ? [] : args.p_message_sids);
    }
    if (fn === "sms_send_permission_facts") {
      if (changeOnLookup && twilio.calls.includes("legacy")) relatedAccounts = changeOnLookup();
      const facts = permissionRpc(fn, args)!;
      const keywords = recordedResume ? [{ sender: TOLL_FREE, last_stop_at: "2026-10-01T00:00:00Z", last_start_at: "2026-10-02T00:00:00Z", stop_stands: false }] : [];
      if (justRecorded) return ok({ ...(facts.data as object), shared_stop_accounts: relatedAccounts,
        keywords: [{ sender: TOLL_FREE, last_stop_at: "2026-10-01T00:00:00Z", last_start_at: null, stop_stands: true }] });
      return ok({ ...(facts.data as object), keywords, shared_stop_accounts: relatedAccounts });
    }
    return Promise.resolve(permissionRpc(fn, args) ?? { data: fn !== "sms_destination_blocked", error: null });
  },
} as unknown as SupabaseClient;

let twilio: ReturnType<typeof madeUpTwilio>;
const setEnv = (values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
};
beforeEach(() => {
  alerts.length = 0;
  claimedOnce = null;
  paused = null;
  relatedAccounts = [];
  recordedResume = false;
  missingNote = false;
  justRecorded = false;
  saveDuringLookup = false;
  changeOnLookup = null;
  own = { [AMERICAN]: [{ messaging_service_sid: SERVICE, phone_number: TOLL_FREE }] };
  countries = { [CANADIAN]: "CA", [AMERICAN]: "US" };
  twilio = madeUpTwilio({ legacy: [SHARED], us: [TOLL_FREE] });
  vi.stubGlobal("fetch", twilio.fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  setEnv({ ...LEGACY_ENV, TWILIO_FROM_NUMBER: SHARED, TWILIO_MESSAGING_SERVICE_SID: "", HONE_SMS_STUDIO_ALLOWLIST: CANADIAN, VERCEL_ENV: "production", SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }), SMS_PHONE_HASH_ACTIVE_KEY: "k1" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const studio = (id: string) => ({ id, name: "Maple Studio", timezone: "America/Toronto", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true }) as never;
const client = { phone: PHONE, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null };
const phoneSuppression = () => Promise.resolve({ ok: true as const, suppressed: false });
async function everyText(studioId: string) {
  const window = { startIso: "2026-10-09T00:00:00.000Z", endIso: "2026-10-10T00:00:00.000Z" };
  const reminder = { admin, appointmentId: ROW, clientId: "00000000-0000-4000-8000-000000000003", window, timezone: "America/Toronto", studio: studio(studioId), client, manageUrlFor: () => null, phoneSuppression };
  return [
    await sendBookingConfirmationSmsToClient({ admin, appointmentId: ROW, startsAt: new Date("2026-10-09T17:00:00Z"), timezone: "America/Toronto", studio: studio(studioId), client, intakeUrl: null, manageUrl: null, phoneSuppression } as never),
    await send24hReminderSmsToClient(reminder),
    await send2hReminderSmsToClient(reminder),
    await sendWaitlistInvitationSms({
      admin, studio: { id: studioId, name: "Maple Studio", timezone: "America/Toronto" }, invitationId: "inv-1", invitationUrl: "https://example.test/i/x",
      sleep: () => Promise.resolve(), phoneSuppression, nowMs: Date.parse("2026-10-08T19:00:00.000Z"),
    }),
  ];
}

describe("the studio that texts today from the shared Canadian number, whatever the US settings are", () => {
  const SETTINGS: Array<[string, Record<string, string>]> = [
    ["commercial account present, all closed", HONE_ENV],
    ["its token missing", { TWILIO_HONE_ACCOUNT_SID: PARENT_SID }],
    ["its id malformed", { TWILIO_HONE_ACCOUNT_SID: "nonsense", TWILIO_HONE_AUTH_TOKEN: "x", TWILIO_HONE_SENDING_ENABLED: "yes please" }],
    ["registration on", { ...HONE_ENV, TWILIO_HONE_REGISTRATION_ENABLED: "true" }],
    ["sending on", { ...HONE_ENV, TWILIO_HONE_SENDING_ENABLED: "true" }],
    ["all on", HONE_OPEN_ENV],
    ["the older account named as the commercial one", { ...HONE_OPEN_ENV, TWILIO_HONE_ACCOUNT_SID: LEGACY_SID }],
  ];
  async function today() {
    const results = await everyText(CANADIAN);
    const sent = [...twilio.sent];
    twilio.sent.length = 0;
    return { results, sent };
  }
  it("sends four texts, once each, from the shared number on the Canadian account", async () => {
    const { sent, results } = await today();
    expect(results).toEqual([...Array(3).fill(expect.objectContaining({ ok: true })), { state: "accepted" }]);
    expect(sent.map(({ account, from, to, service }) => ({ account, from, to, service }))).toEqual(Array(4).fill({ account: "legacy", from: SHARED, to: PHONE, service: null }));
  });
  it.each(SETTINGS)("%s: the same texts, words, sender and count", async (_name, settings) => {
    const before = await today();
    setEnv(settings);
    expect(await today()).toEqual(before);
    expect(twilio.refused).toEqual([]);
  });
  it.each(["error", "timeout", "suspended"] as const)("the US account is down (%s): the same texts, and the US account is never asked", async (how) => {
    const before = await today();
    setEnv(HONE_OPEN_ENV);
    twilio.goDown("us", how);
    expect(await today()).toEqual(before);
    expect(twilio.calls).not.toContain("us");
  });
});

describe("a STOP that Twilio has and Hone's list does not", () => {
  const confirm = (id: string) =>
    sendBookingConfirmationSmsToClient({ admin, appointmentId: ROW, startsAt: new Date("2026-10-09T17:00:00Z"), timezone: "America/Toronto", studio: studio(id), client, intakeUrl: null, manageUrl: null } as never);
  const stopIn = (account: "legacy" | "us") => twilio.inbox.push({ account, sid: "SM1", from: PHONE, to: account === "us" ? TOLL_FREE : SHARED, body: "STOP", at: "2026-10-01T00:00:00Z" });
  const HELD = { ok: false, skipped: true, reason: "phone_opted_out" };
  beforeEach(() => setEnv(HONE_OPEN_ENV));
  it("control: without one, each studio's text leaves from its own account", async () => {
    await confirm(CANADIAN);
    await confirm(AMERICAN);
    expect(twilio.sent.map((t) => t.account)).toEqual(["legacy", "us"]);
    expect(twilio.refused).toEqual([]);
  });
  it("in the US studio's account: holds that studio, not the Canadian one", async () => {
    stopIn("us");
    expect(await confirm(AMERICAN)).toEqual(HELD);
    await confirm(CANADIAN);
    expect(twilio.sent.map((t) => t.account)).toEqual(["legacy"]);
  });
  describe("a recipient who also used a studio number during the shared hold", () => {
    beforeEach(() => {
      setEnv({ HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "" });
      relatedAccounts = [US_SUB_SID];
    });
    const five = async (id: string = CANADIAN) => {
      const session = { id, name: "Maple Studio", timezone: "America/Toronto" };
      const reminder = {
        admin, appointmentId: ROW, timezone: session.timezone, studio: studio(id), client,
        clientId: "00000000-0000-4000-8000-000000000003",
        window: { startIso: "2026-10-09T00:00:00.000Z", endIso: "2026-10-10T00:00:00.000Z" },
        manageUrlFor: () => null,
      };
      await confirm(id);
      await send24hReminderSmsToClient(reminder);
      await send2hReminderSmsToClient(reminder);
      await sendWaitlistInvitationSms({
        admin, studio: session, invitationId: "inv-1", invitationUrl: "https://example.test/i/x",
        sleep: () => Promise.resolve(), nowMs: Date.parse("2026-10-08T19:00:00.000Z"),
      });
      await sendWaitlistJoinAckSms({ admin, studio: session, entryId: "e1" });
    };
    it.each(["STOP", "REVOKE", "please stop", "OPTOUT"])("holds all five Canadian paths on an unrecorded %s to the other account", async (body) => {
      stopIn("us");
      twilio.inbox[0]!.body = body;
      await five();
      expect(twilio.sent).toEqual([]);
      expect(twilio.calls).toContain("us");
    });
    it.each(["error", "timeout", "suspended"] as const)("fails closed if a related account is unreadable (%s)", async (how) => {
      twilio.goDown("us", how);
      expect(await confirm(CANADIAN)).toEqual({ ok: false, skipped: true, reason: "suppression_check_failed" });
      expect(twilio.sent).toEqual([]);
    });
    it.each([
      { shape: "absent", ids: undefined }, { shape: "unknown", ids: null }, { shape: "malformed", ids: [""] },
      { shape: "invalid element", ids: [US_SUB_SID, 4] }, { shape: "too many", ids: Array(9).fill(US_SUB_SID) },
    ])("holds without consulting other accounts on $shape history", async ({ ids }) => {
      relatedAccounts = ids;
      await five();
      expect(twilio.sent).toEqual([]);
      expect(twilio.calls).not.toContain("us");
    });
    it("honours a STOP saved between the facts read and the provider history comparison", async () => {
      stopIn("us");
      saveDuringLookup = true;
      expect(await confirm(CANADIAN)).toEqual(HELD);
      expect(justRecorded).toBe(true);
      expect(twilio.sent).toEqual([]);
    });
    it("requires a durable recipient link for a dedicated send while the shared number is in use", async () => {
      missingNote = true;
      relatedAccounts = [];
      await five(AMERICAN);
      expect(twilio.sent).toEqual([]);
      await five();
      expect(twilio.sent.map((t) => t.account)).toEqual(Array(5).fill("legacy"));
    });
    it.each([
      { studioId: AMERICAN, account: "us", expected: "Reply STOP to opt out or HELP for help." },
      { studioId: CANADIAN, account: "legacy", expected: "Do not reply here except STOP to opt out." },
    ])("the $account sender gives its own reply instructions on all three appointment paths", async ({ studioId, account, expected }) => {
      await five(studioId);
      expect(twilio.sent.map((t) => t.account)).toEqual(Array(5).fill(account));
      const bodies = twilio.sent.slice(0, 3).map((text) => text.body);
      expect(bodies[0]).toContain("confirmed for ");
      expect(bodies[1]).toContain("Reminder from ");
      expect(bodies[2]).toContain("Today's appointment");
      for (const body of bodies) expect(body?.endsWith(expected)).toBe(true);
    });
    it("sends all five from the dedicated number with durable links and permission", async () => {
      await five(AMERICAN);
      expect(twilio.sent.map((t) => [t.account, t.from, t.to])).toEqual(Array(5).fill(["us", TOLL_FREE, PHONE]));
    });
    it.each([
      { shape: "new", next: [US_SUB_SID] }, { shape: "uncertain", next: null },
    ])("holds if a $shape account appears during an otherwise clean check", async ({ next }) => {
      relatedAccounts = [];
      changeOnLookup = () => next;
      expect(await confirm(CANADIAN)).toEqual({ ok: false, skipped: true, reason: "suppression_check_failed" });
      expect(twilio.sent).toEqual([]);
      expect(twilio.calls).not.toContain("us");
    });
    it("holds if account coverage changes during a recorded stop comparison", async () => {
      relatedAccounts = [];
      changeOnLookup = () => [US_SUB_SID];
      recordedResume = true;
      stopIn("legacy");
      expect(await confirm(CANADIAN)).toEqual({ ok: false, skipped: true, reason: "suppression_check_failed" });
      expect(twilio.sent).toEqual([]);
    });
    it("delivers only from Canada after a recorded STOP and START when independently eligible", async () => {
      stopIn("us");
      recordedResume = true;
      await five();
      expect(twilio.sent.map((t) => [t.account, t.from, t.to])).toEqual(Array(5).fill(["legacy", SHARED, PHONE]));
      expect(twilio.calls).toContain("us");
    });
    it("never asks an unrelated US account about a Canadian recipient, even when it is down", async () => {
      relatedAccounts = [];
      twilio.goDown("us", "error");
      await five();
      expect(twilio.sent.map((t) => [t.account, t.from, t.to])).toEqual(Array(5).fill(["legacy", SHARED, PHONE]));
      expect(twilio.calls).not.toContain("us");
    });
    it("does not keep consulting the other account once the transition ends", async () => {
      setEnv({ HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "2026-01-01" });
      stopIn("us");
      await confirm(CANADIAN);
      expect(twilio.sent.map((t) => t.account)).toEqual(["legacy"]);
      expect(twilio.calls).not.toContain("us");
    });
  });
  it("on the shared number: holds both while the shared number reaches everyone, only its own account after that day", async () => {
    setEnv({ HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "" });
    stopIn("legacy");
    expect(await confirm(CANADIAN)).toEqual(HELD);
    expect(await confirm(AMERICAN)).toEqual(HELD);
    setEnv({ HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "2026-01-01" });
    expect(await confirm(CANADIAN)).toEqual(HELD);
    await confirm(AMERICAN);
    expect(twilio.sent.map((t) => t.account)).toEqual(["us"]);
  });
  it.each([["error", "us", AMERICAN], ["suspended", "us", AMERICAN], ["timeout", "legacy", CANADIAN]] as const)("an account whose list cannot be read (%s, %s) sends nothing", async (how, account, id) => {
    twilio.goDown(account, how);
    expect(await confirm(id)).toEqual({ ok: false, skipped: true, reason: "suppression_check_failed" });
    expect(twilio.sent).toEqual([]);
  });
  it.each(["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"])("missing %s holds US texts until the shared hold ends", async (name) => {
    setEnv({ [name]: "", HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "" });
    expect(await confirm(AMERICAN)).toEqual({ ok: false, skipped: true, reason: "suppression_check_failed" });
    expect(twilio.sent).toEqual([]);
    setEnv({ HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "2026-01-01" });
    await confirm(AMERICAN);
    expect(twilio.sent.map((t) => t.account)).toEqual(["us"]);
  });
  it.each(["please stop", "REVOKE", "Stop!", "OPTOUT"])("while both accounts are read, an unsaved %s in either history holds the send", async (body) => {
    setEnv({ HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "" });
    const reply = { sid: "SM1", from: PHONE, body, at: "2026-10-01T00:00:00Z" };
    twilio.inbox.push({ ...reply, account: "legacy", to: SHARED });
    expect(await confirm(AMERICAN)).toEqual(HELD);
    twilio.inbox.splice(0, 1, { ...reply, sid: "SM2", account: "us", to: TOLL_FREE });
    expect(await confirm(AMERICAN)).toEqual(HELD);
    expect(twilio.sent).toEqual([]);
  });
  it("a legacy message to a number owned by another account still holds a wider opt-out", async () => {
    twilio.inbox.push({ account: "legacy", sid: "SM1", from: PHONE, to: TOLL_FREE, body: "REVOKE", at: "2026-10-01T00:00:00Z" });
    expect(await confirm(CANADIAN)).toEqual(HELD);
    expect(twilio.sent).toEqual([]);
  });
  it("the older account cannot be read: a US studio sends nothing while the shared number reaches everyone, and sends after that day", async () => {
    setEnv({ HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "" });
    twilio.goDown("legacy", "error");
    expect(await confirm(AMERICAN)).toEqual({ ok: false, skipped: true, reason: "suppression_check_failed" });
    expect(twilio.sent).toEqual([]);
    setEnv({ HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "2026-01-01" });
    await confirm(AMERICAN);
    expect(twilio.sent.map((t) => t.account)).toEqual(["us"]);
  });
});

describe("a US studio with its own toll-free number", () => {
  it.each(["STOP", "permission error", "pause"] as const)("holds a confirmation when %s arrives after it was claimed", async (event) => {
    setEnv(HONE_OPEN_ENV);
    let reads = 0;
    const finalSuppression = async () => {
      if (++reads === 1) return { ok: true as const, suppressed: false };
      if (event === "pause") paused = AMERICAN;
      return event === "permission error" ? { ok: false as const } : { ok: true as const, suppressed: event === "STOP" };
    };
    expect(await sendBookingConfirmationSmsToClient({
      admin, appointmentId: ROW, startsAt: new Date("2026-10-09T17:00:00Z"),
      timezone: "America/Toronto", studio: studio(AMERICAN), client, intakeUrl: null, manageUrl: null, phoneSuppression: finalSuppression,
    })).toEqual({ ok: false, skipped: true, reason: event === "pause" ? "no_approved_sender"
      : event === "STOP" ? "phone_opted_out" : "suppression_check_failed" });
    expect(reads).toBe(2);
    expect(twilio.sent).toEqual([]);
  });
  const NOTHING = [
    { ok: false, skipped: true, reason: "no_approved_sender" },
    { ok: false, skipped: true, reason: "no_approved_sender" },
    { ok: false, skipped: true, reason: "no_approved_sender" },
    { state: "skipped", reason: "no_approved_sender" },
  ];
  it.each([
    ["no US account", {}],
    ["sending off", { ...HONE_ENV, TWILIO_HONE_REGISTRATION_ENABLED: "true" }],
    ...["", "false", "TRUE", "1", "yes", " true"].map((value): [string, Record<string, string>] => [`sending set to "${value}"`, { ...HONE_ENV, TWILIO_HONE_REGISTRATION_ENABLED: "true", TWILIO_HONE_SENDING_ENABLED: value }]),
  ])("%s: nothing is sent, no account is asked, and no alarm says a listed studio went silent", async (_name, settings) => {
    setEnv(settings);
    expect(await everyText(AMERICAN)).toEqual(NOTHING);
    expect(twilio.calls).toEqual([]);
    expect(alerts).toEqual([]);
  });
  it("the switch opens later: opening sends nothing by itself, and an invitation that was skipped is not sent late", async () => {
    setEnv({ ...HONE_ENV, TWILIO_HONE_REGISTRATION_ENABLED: "true", TWILIO_HONE_SENDING_ENABLED: "false" });
    claimedOnce = new Set();
    expect(await everyText(AMERICAN)).toEqual(NOTHING);
    expect([...claimedOnce], "a visit's texts are not even begun; the invitation is settled as skipped").toEqual(["claim_waitlist_invitation_sms:inv-1"]);
    setEnv({ TWILIO_HONE_SENDING_ENABLED: "true" });
    expect(twilio.sent).toEqual([]);
    await everyText(AMERICAN);
    expect(twilio.sent.map((t) => t.account), "only the confirmation and the two reminders that are due now").toEqual(Array(3).fill("us"));
  });
  it.each([true, false])("sending on (registration on: %s): every text leaves from its own number on the US account", async (registration) => {
    setEnv({ ...HONE_ENV, TWILIO_HONE_SENDING_ENABLED: "true", TWILIO_HONE_REGISTRATION_ENABLED: String(registration) });
    await everyText(AMERICAN);
    expect(twilio.sent.map(({ account, from, service }) => ({ account, from, service }))).toEqual(Array(4).fill({ account: "us", from: TOLL_FREE, service: SERVICE }));
    expect(twilio.refused).toEqual([]);
  });
  it.each(["error", "timeout", "suspended"] as const)("the US account is down (%s): the Canadian account is never tried instead", async (how) => {
    setEnv(HONE_OPEN_ENV);
    twilio.goDown("us", how);
    await everyText(AMERICAN);
    expect(twilio.sent).toEqual([]);
    expect(new Set(twilio.calls)).toEqual(new Set(["us"]));
  });
  it("a US studio that Hone paused because it closed sends nothing, and the Canadian studio texts as before", async () => {
    setEnv(HONE_OPEN_ENV);
    paused = AMERICAN;
    expect(await everyText(AMERICAN)).toEqual(NOTHING);
    expect(twilio.calls).toEqual([]);
    await everyText(CANADIAN);
    expect(twilio.sent.map((t) => t.account)).toEqual(Array(4).fill("legacy"));
  });
  it.each([["US", AMERICAN, "us"], ["Canadian", CANADIAN, "legacy"]] as const)("a %s job that runs again sends no text twice", async (_name, id, account) => {
    setEnv(HONE_OPEN_ENV);
    claimedOnce = new Set();
    await everyText(id);
    await everyText(id);
    expect(twilio.sent).toHaveLength(4);
    expect(new Set(twilio.calls)).toEqual(new Set([account]));
  });
  it.each(["CA", "missing", "broken"] as const)("the country (%s) never picks the account of a number of its own", async (country) => {
    setEnv(HONE_OPEN_ENV);
    countries[AMERICAN] = country;
    await everyText(AMERICAN);
    expect(new Set(twilio.calls)).toEqual(new Set(["us"]));
  });
});

describe("the account module", () => {
  it("names what is wrong with the commercial account, and none of its values ever closes the older one", async () => {
    const cases = [
      [{}, "not_set"],
      [{ TWILIO_HONE_ACCOUNT_SID: PARENT_SID }, "malformed"],
      [{ ...HONE_ENV, TWILIO_HONE_AUTH_TOKEN: "short" }, "malformed"],
      [{ ...HONE_ENV, TWILIO_HONE_ACCOUNT_SID: LEGACY_SID }, "same_as_legacy"],
      [HONE_ENV, null],
    ] as const;
    for (const [hone, problem] of cases) {
      vi.unstubAllEnvs();
      setEnv({ ...LEGACY_ENV, TWILIO_HONE_ACCOUNT_SID: "", TWILIO_HONE_AUTH_TOKEN: "", ...hone });
      expect(honeAccountProblem()).toBe(problem);
      expect(await accountCredentials(US_STUDIO_ACCOUNT)).toEqual(problem === null ? { ok: true, accountSid: US_SUB_SID, authToken: US_SUB_TOKEN } : { ok: false, reason: "not_configured" });
      expect(await accountCredentials(LEGACY)).toEqual({ ok: true, accountSid: LEGACY_SID, authToken: LEGACY_TOKEN });
      expect(legacyCredentials()).toEqual({ accountSid: LEGACY_SID, authToken: LEGACY_TOKEN });
    }
  });
  it("registration and sending open separately; the check of Twilio's answers needs neither", async () => {
    const open = async () => [await registrationCredentials(US_STUDIO_ACCOUNT), await sendingCredentials(US_STUDIO_ACCOUNT)].map((c) => c.ok);
    setEnv(HONE_ENV);
    expect(await open()).toEqual([false, false]);
    expect(statusReadsOpen(US_STUDIO_ACCOUNT)).toBe(true);
    setEnv({ TWILIO_HONE_REGISTRATION_ENABLED: "true" });
    expect(await open()).toEqual([true, false]);
    setEnv({ TWILIO_HONE_REGISTRATION_ENABLED: "", TWILIO_HONE_SENDING_ENABLED: "true" });
    expect(await open()).toEqual([false, true]);
  });
  it("nothing opens buying or filing in the older account, whatever old or new name is set", async () => {
    setEnv({ ...HONE_OPEN_ENV, HONE_SMS_PROVISIONING_LIVE: "true", HONE_SMS_CANADIAN_OWN_NUMBERS: "true", TWILIO_US_REGISTRATION_ENABLED: "true" });
    expect(await registrationCredentials(LEGACY)).toEqual({ ok: false, reason: "not_configured" });
    expect(sendingOpen(LEGACY)).toBe(true);
  });
  it("the parent's own key is never a studio's", async () => {
    setEnv(HONE_OPEN_ENV);
    expect(JSON.stringify([await accountCredentials(US_STUDIO_ACCOUNT), await sendingCredentials(US_STUDIO_ACCOUNT)])).not.toContain(PARENT_TOKEN);
    expect(await accountCredentials({ owner: "hone", accountSid: PARENT_SID })).toEqual({ ok: false, reason: "not_configured" });
  });
  it("only a US studio gets a toll-free number; the Canadian local way stays closed", () => {
    expect(["US", "CA", "GB", null].map(ownNumberPath)).toEqual(["toll_free", null, null, null]);
    expect(OWN_NUMBER_WAYS.ca_local).toMatchObject({ open: false, registration: "canada_10dlc" });
  });
  it("one alert when both accounts are the same, naming no account", async () => {
    const env = { ...LEGACY_ENV, ...HONE_ENV, TWILIO_HONE_ACCOUNT_SID: LEGACY_SID };
    await alertIfSameAccount(env);
    await alertIfSameAccount(env);
    expect(alerts.filter((a) => a.event === "sms_hone_account_same_as_legacy").length).toBeLessThanOrEqual(1);
    expect(JSON.stringify([alerts, vi.mocked(console.error).mock.calls])).not.toContain(LEGACY_SID);
  });
  it("the shared redaction hides the new values in alerts and error reports", () => {
    const values = [PARENT_SID, PARENT_TOKEN, `BU${"c".repeat(32)}`, "texting@hone.test"];
    const alert = JSON.stringify(redactOpsAlertDetails({ TWILIO_HONE_ACCOUNT_SID: values[0], TWILIO_HONE_AUTH_TOKEN: values[1], profile: values[2], mail: values[3] })) + redactOpsAlertMessage(values.join(" and "));
    for (const value of values) expect(alert).not.toContain(value);
    expect(redactString(`POST https://api.twilio.com/2010-04-01/Accounts/${values[0]}/Messages.json for ${values[2]}`)).not.toMatch(/AC2{32}|BUc{32}/);
  });
});

describe("a studio's key cannot be read for a moment", () => {
  const unread = () => vi.mocked(subaccountKey).mockResolvedValueOnce({ ok: false, reason: "unavailable" });
  it("the text is refused as one to try again, nothing leaves, and the next try sends it once", async () => {
    setEnv(HONE_OPEN_ENV);
    const send = () => sendSmsSafely({ account: US_STUDIO_ACCOUNT, to: "+12125550142", body: "hello", messagingServiceSid: SERVICE, from: TOLL_FREE, destinations: new Set(["CA", "US"] as const) });
    unread();
    expect(await send()).toEqual({ ok: false, error: "twilio_key_not_read", retryable: true, attempt: "refused" });
    expect(twilio.sent).toEqual([]);
    expect(await send()).toMatchObject({ ok: true });
    expect(twilio.sent).toHaveLength(1);
  });
  it("a number, a form or a status asks to be tried again, and is not called unconfigured", async () => {
    setEnv(HONE_OPEN_ENV);
    unread();
    expect(await twilioProvisioningProvider(US_STUDIO_ACCOUNT).purchaseNumber({ phoneNumber: TOLL_FREE, attemptToken: "a", smsWebhookUrl: "https://example.test/in" } as never)).toMatchObject({ ok: false, code: "provider_unavailable", retryable: true });
    expect(twilio.calls).toEqual([]);
  });
});

describe("registration on the US account", () => {
  const PRIMARY = `BU${"a".repeat(32)}`;
  const FORM = { TWILIO_HONE_PRIMARY_PROFILE_SID: PRIMARY, TWILIO_HONE_NOTIFICATION_EMAIL: "texting@hone.test" };
  const actor = { role: "owner", studioId: AMERICAN };
  const sender = { status: "awaiting_verification", phone_number: TOLL_FREE };
  it("with registration off, nothing is searched for, bought or opened on either account", async () => {
    setEnv({ ...HONE_ENV, TWILIO_HONE_SENDING_ENABLED: "true" });
    const provider = twilioProvisioningProvider(US_STUDIO_ACCOUNT);
    const answers = [
      await provider.purchaseNumber({ phoneNumber: TOLL_FREE, attemptToken: "a", smsWebhookUrl: "https://example.test/in" } as never),
      await twilioProvisioningProvider(LEGACY).purchaseNumber({ phoneNumber: TOLL_FREE, attemptToken: "a", smsWebhookUrl: "https://example.test/in" } as never),
      await twilioTollfreeInquiryStarter(US_STUDIO_ACCOUNT).startTollfreeInquiry({ phoneNumber: TOLL_FREE, notificationEmail: "n@hone.test", businessType: "business" }),
      await twilioCustomerProfileProvider(US_STUDIO_ACCOUNT).startCustomerProfileInquiry({ primaryProfileSid: PRIMARY, notificationEmail: "n@hone.test", resumeCustomerId: null }),
    ];
    for (const answer of answers) expect(answer).toMatchObject({ ok: false, code: "provider_not_configured" });
    expect(twilio.calls).toEqual([]);
  });
  it("Hone's own primary profile is never named as a studio's, and Twilio is not asked", async () => {
    setEnv({ ...HONE_OPEN_ENV, ...FORM });
    expect(await startTollFreeVerification({ actor, sender, starter: twilioTollfreeInquiryStarter(US_STUDIO_ACCOUNT), env: process.env, businessType: "business", approvedCustomerProfileSid: PRIMARY })).toEqual({ ok: false, reason: "not_configured" });
    const store = { read: async () => ({ customerId: "x", customerProfileSid: PRIMARY, status: "draft" }), record: vi.fn() };
    expect(await startCustomerProfile({ plan: async () => "ok", actor, sender, store: store as never, provider: twilioCustomerProfileProvider(US_STUDIO_ACCOUNT), env: process.env })).toEqual({ ok: false, reason: "not_configured" });
    expect(twilio.calls).toEqual([]);
  });
  it("Twilio's limit on form sessions (HTTP 500) is one request and the words to try again", async () => {
    setEnv({ ...HONE_OPEN_ENV, ...FORM });
    const limit = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", limit);
    const out = await startTollFreeVerification({ actor, sender, starter: twilioTollfreeInquiryStarter(US_STUDIO_ACCOUNT), env: process.env, businessType: "business" });
    expect(out).toEqual({ ok: false, reason: "unavailable" });
    expect(limit).toHaveBeenCalledTimes(1);
    expect(verificationStartMessage("unavailable")).toMatch(/again/);
  });
});

describe("one job run over all studios", () => {
  const ids = { new1: "00000000-0000-4000-8000-000000000001", older: "00000000-0000-4000-8000-000000000002", new2: "00000000-0000-4000-8000-000000000003", new3: "00000000-0000-4000-8000-000000000004" };
  const PHONES: Record<string, string> = { [ids.new1]: "+12125550101", [ids.older]: "+16045550111", [ids.new2]: "+12125550102", [ids.new3]: "+12125550103" };
  const healthy = () => new FakeSmsProvisioningProvider({ campaigns: { [SERVICE]: { campaignSid: `QE${"b".repeat(32)}`, status: "PENDING" } } });
  function database(queue: string[]) {
    vi.mocked(readStoredSenderAccount).mockImplementation(async (_admin, key) => {
      const studioId = "studioId" in key ? key.studioId : null;
      return { state: "stored", studioId, account: studioId === ids.older ? LEGACY : US_STUDIO_ACCOUNT, country: null, stopped: false };
    });
    return {
      from: chain,
      rpc: (fn: string, a: Record<string, unknown> = {}) => {
        const ok = (data: unknown) => Promise.resolve({ data, error: null });
        if (fn === "studio_sms_campaign_sweep_batch") return ok(queue.splice(0, 1).map((studio_id) => ({ studio_id })));
        const id = String(a.p_studio_id);
        if (fn === "get_live_studio_sms_sender_registration_state") return ok({ senders: [{ id: `s-${id}`, status: "active", phone_number: PHONES[id], messaging_service_sid: SERVICE }], registrations: [], campaign_bindings: [] });
        return ok([{ result: "recorded" }]);
      },
    } as unknown as SupabaseClient;
  }
  function run(wait: number) {
    let now = 0;
    const asked: string[] = [];
    const well = healthy();
    const readerFor = (account: TwilioAccount) => ({
      readTollfreeVerification: well.readTollfreeVerification.bind(well),
      readCampaignStatus: async (input: { messagingServiceSid: string }) => {
        asked.push(account.owner);
        if (account.owner === "legacy") return well.readCampaignStatus(input);
        now += wait;
        return providerError("provider_timeout", true);
      },
    });
    return { asked, out: syncCampaignBindings({ admin: database([ids.new1, ids.older, ids.new2, ids.new3]), readerFor, now: () => now }) };
  }
  it("a commercial account that does not answer is asked once; the older account's studio after it is still checked", async () => {
    const { asked, out } = run(3 * PROVIDER_REQUEST_TIMEOUT_MS);
    expect(await out).toMatchObject({ checked: 4, recorded: 1, failed: 1, skipped: 2, stopped_early: false });
    expect(asked).toEqual(["hone", "legacy"]);
  });
  it("an answer that fails at once stops nobody, so one studio's trouble never hides the next", async () => {
    const { asked, out } = run(10);
    expect(await out).toMatchObject({ checked: 4, recorded: 1, failed: 3, skipped: 0 });
    expect(asked).toEqual(["hone", "legacy", "hone", "hone"]);
  });
  it("with the commercial account closed, its studios are skipped and the older account's one is checked", async () => {
    const well = healthy();
    expect(await syncCampaignBindings({ admin: database([ids.new1, ids.older]), readerFor: (account) => (account.owner === "legacy" ? well : null) })).toMatchObject({ checked: 2, recorded: 1, skipped: 1, failed: 0 });
  });
});
