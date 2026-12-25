import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
import { twoAccountTwilio } from "@/tests/lib/sms/helpers/two-account-twilio";
import { CA_ACCOUNT_ENV, CA_ACCOUNT_SID, CA_AUTH_TOKEN, US_ACCOUNT_ENV, US_ACCOUNT_SID, US_AUTH_TOKEN, US_OPEN_ENV } from "../../fixtures/us-twilio-account";
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
vi.unmock("@/lib/sms/studio-pause");
const alerts = vi.hoisted(() => [] as Array<{ event: string; severity: string }>);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: { event: string; severity: string }) => void alerts.push(a), claimOpsAlertOnce: async (a: { event: string; severity: string }) => (alerts.push(a), "claimed") }));
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { providerError, PROVIDER_REQUEST_TIMEOUT_MS } from "@/lib/sms/provider/types";
import { syncCampaignBindings } from "@/lib/sms/campaign-binding-sync";
import { startCustomerProfile } from "@/lib/sms/customer-profile";
import { ownNumberPath } from "@/lib/sms/own-number-countries";
import { send24hReminderSmsToClient, send2hReminderSmsToClient, sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { startTollFreeVerification, verificationStartMessage } from "@/lib/sms/toll-free-verification";
import { twilioCustomerProfileProvider, twilioProvisioningProvider, twilioTollfreeInquiryStarter } from "@/lib/sms/provider/twilio-provider";
import { redactOpsAlertDetails, redactOpsAlertMessage } from "@/lib/ops/redact";
import { redactString } from "@/lib/observability/sentry-scrub";
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";
import {
  accountForNumber,
  alertIfSameAccount,
  numberIsOnOtherAccount,
  registrationCredentials,
  sendingCredentials,
  statusReadsOpen,
  twilioCredentials,
  usAccountProblem,
} from "@/lib/sms/twilio-account";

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
    if (fn === "studio_sms_shared_number_state") return ok({ state: "not_requested" });
    if (fn === "waitlist_prospect_suppression_candidates") return chain(fn);
    if (claimedOnce && ["claim_sms_send", "claim_reminder_sms_send", "claim_waitlist_invitation_sms"].includes(fn)) {
      const claim = `${fn}:${String(args.p_sms_type ?? args.p_invitation_id)}`;
      if (claimedOnce.has(claim)) return ok(fn === "claim_sms_send" ? false : [{ result: fn === "claim_reminder_sms_send" ? "not_claimed" : "already_claimed" }]);
      claimedOnce.add(claim);
    }
    if (fn === "claim_reminder_sms_send") return ok([{ result: "claimed", starts_at: "2026-10-09T17:00:00.000Z" }]);
    if (fn === "begin_appointment_sms_message") return ok(ROW);
    if (fn === "claim_waitlist_invitation_sms") {
      return ok([{ result: "claimed", message_id: ROW, phone: PHONE, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, mobile_verified_at: null, expires_at: "2026-10-09T17:00:00.000Z" }]);
    }
    return Promise.resolve(permissionRpc(fn, args) ?? { data: true, error: null });
  },
} as unknown as SupabaseClient;

let twilio: ReturnType<typeof twoAccountTwilio>;
const setEnv = (values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
};
beforeEach(() => {
  alerts.length = 0;
  claimedOnce = null;
  paused = null;
  own = { [AMERICAN]: [{ messaging_service_sid: SERVICE, phone_number: TOLL_FREE }] };
  countries = { [CANADIAN]: "CA", [AMERICAN]: "US" };
  twilio = twoAccountTwilio({ ca: [SHARED], us: [TOLL_FREE] });
  vi.stubGlobal("fetch", twilio.fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  setEnv({ ...CA_ACCOUNT_ENV, TWILIO_FROM_NUMBER: SHARED, TWILIO_MESSAGING_SERVICE_SID: "", HONE_SMS_STUDIO_ALLOWLIST: CANADIAN, VERCEL_ENV: "production", SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }), SMS_PHONE_HASH_ACTIVE_KEY: "k1" });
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
  const reminder = { admin, appointmentId: ROW, window, timezone: "America/Toronto", studio: studio(studioId), client, manageUrlFor: () => null, phoneSuppression };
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
    ["US account present, all closed", US_ACCOUNT_ENV],
    ["US token missing", { TWILIO_US_ACCOUNT_SID: US_ACCOUNT_SID }],
    ["US account malformed", { TWILIO_US_ACCOUNT_SID: "nonsense", TWILIO_US_AUTH_TOKEN: "x", TWILIO_US_SENDING_ENABLED: "yes please" }],
    ["US registration on", { ...US_ACCOUNT_ENV, TWILIO_US_REGISTRATION_ENABLED: "true" }],
    ["US sending on", { ...US_ACCOUNT_ENV, TWILIO_US_SENDING_ENABLED: "true" }],
    ["US all on", US_OPEN_ENV],
    ["the Canadian account named as the US one", { ...US_OPEN_ENV, TWILIO_US_ACCOUNT_SID: CA_ACCOUNT_SID }],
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
    expect(sent.map(({ account, from, to, service }) => ({ account, from, to, service }))).toEqual(Array(4).fill({ account: "ca", from: SHARED, to: PHONE, service: null }));
  });
  it.each(SETTINGS)("%s: the same texts, words, sender and count", async (_name, settings) => {
    const before = await today();
    setEnv(settings);
    expect(await today()).toEqual(before);
    expect(twilio.refused).toEqual([]);
  });
  it.each(["error", "timeout", "suspended"] as const)("the US account is down (%s): the same texts, and the US account is never asked", async (how) => {
    const before = await today();
    setEnv(US_OPEN_ENV);
    twilio.goDown("us", how);
    expect(await today()).toEqual(before);
    expect(twilio.calls).not.toContain("us");
  });
});

describe("a US studio with its own toll-free number", () => {
  const NOTHING = [
    { ok: false, skipped: true, reason: "no_approved_sender" },
    { ok: false, skipped: true, reason: "no_approved_sender" },
    { ok: false, skipped: true, reason: "no_approved_sender" },
    { state: "skipped", reason: "no_approved_sender" },
  ];
  it.each([
    ["no US account", {}],
    ["sending off", { ...US_ACCOUNT_ENV, TWILIO_US_REGISTRATION_ENABLED: "true" }],
    ["sending set to something other than true", { ...US_ACCOUNT_ENV, TWILIO_US_SENDING_ENABLED: "TRUE" }],
  ])("%s: nothing is sent, no account is asked, and no alarm says a listed studio went silent", async (_name, settings) => {
    setEnv(settings);
    expect(await everyText(AMERICAN)).toEqual(NOTHING);
    expect(twilio.calls).toEqual([]);
    expect(alerts).toEqual([]);
  });
  it.each([true, false])("sending on (registration on: %s): every text leaves from its own number on the US account", async (registration) => {
    setEnv({ ...US_ACCOUNT_ENV, TWILIO_US_SENDING_ENABLED: "true", TWILIO_US_REGISTRATION_ENABLED: String(registration) });
    await everyText(AMERICAN);
    expect(twilio.sent.map(({ account, from, service }) => ({ account, from, service }))).toEqual(Array(4).fill({ account: "us", from: TOLL_FREE, service: SERVICE }));
    expect(twilio.refused).toEqual([]);
  });
  it.each(["error", "timeout", "suspended"] as const)("the US account is down (%s): the Canadian account is never tried instead", async (how) => {
    setEnv(US_OPEN_ENV);
    twilio.goDown("us", how);
    await everyText(AMERICAN);
    expect(twilio.sent).toEqual([]);
    expect(new Set(twilio.calls)).toEqual(new Set(["us"]));
  });
  it("a US studio that Hone paused because it closed sends nothing, and the Canadian studio texts as before", async () => {
    setEnv(US_OPEN_ENV);
    paused = AMERICAN;
    expect(await everyText(AMERICAN)).toEqual(NOTHING);
    expect(twilio.calls).toEqual([]);
    await everyText(CANADIAN);
    expect(twilio.sent.map((t) => t.account)).toEqual(Array(4).fill("ca"));
  });
  it.each([["US", AMERICAN, "us"], ["Canadian", CANADIAN, "ca"]] as const)("a %s job that runs again sends no text twice", async (_name, id, account) => {
    setEnv(US_OPEN_ENV);
    claimedOnce = new Set();
    await everyText(id);
    await everyText(id);
    expect(twilio.sent).toHaveLength(4);
    expect(new Set(twilio.calls)).toEqual(new Set([account]));
  });
  it.each(["missing", "broken"] as const)("a country that is %s sends nothing", async (country) => {
    setEnv(US_OPEN_ENV);
    countries[AMERICAN] = country;
    await everyText(AMERICAN);
    expect(twilio.calls).toEqual([]);
  });
  it("a number from the other country sends nothing and tells Hone", async () => {
    setEnv(US_OPEN_ENV);
    countries[AMERICAN] = "CA";
    expect(await resolveStudioSmsSender(admin, AMERICAN)).toEqual({ ok: false, reason: "read_failed" });
    await everyText(AMERICAN);
    expect(twilio.calls).toEqual([]);
    expect(alerts).toEqual([
      expect.objectContaining({ event: "sms_sender_country_mismatch", severity: "critical" }),
      expect.objectContaining({ event: "sms_send_failed", severity: "warning", safeDetails: { sms_type: "confirmation", reason: "sender_read_failed" } }),
    ]);
  });
});

describe("the account module", () => {
  it("names what is wrong with the US account, and no US value ever closes the Canadian one", () => {
    const cases = [
      [{}, "not_set"],
      [{ TWILIO_US_ACCOUNT_SID: US_ACCOUNT_SID }, "malformed"],
      [{ ...US_ACCOUNT_ENV, TWILIO_US_AUTH_TOKEN: "short" }, "malformed"],
      [{ ...US_ACCOUNT_ENV, TWILIO_US_ACCOUNT_SID: CA_ACCOUNT_SID }, "same_as_canadian"],
      [US_ACCOUNT_ENV, null],
    ] as const;
    for (const [us, problem] of cases) {
      const env = { ...CA_ACCOUNT_ENV, ...us };
      expect(usAccountProblem(env)).toBe(problem);
      expect(twilioCredentials("us", env)).toEqual(problem === null ? { accountSid: US_ACCOUNT_SID, authToken: US_AUTH_TOKEN } : null);
      expect(twilioCredentials("ca", env)).toEqual({ accountSid: CA_ACCOUNT_SID, authToken: CA_AUTH_TOKEN });
    }
  });
  it("registration and sending open separately; the check of Twilio's answers needs neither", () => {
    const env = { ...CA_ACCOUNT_ENV, ...US_ACCOUNT_ENV };
    expect([registrationCredentials("us", env), sendingCredentials("us", env), statusReadsOpen("us", env)]).toEqual([null, null, true]);
    expect(registrationCredentials("us", { ...env, TWILIO_US_REGISTRATION_ENABLED: "true" })).not.toBeNull();
    expect(sendingCredentials("us", { ...env, TWILIO_US_REGISTRATION_ENABLED: "true" })).toBeNull();
    expect(registrationCredentials("us", { ...env, TWILIO_US_SENDING_ENABLED: "true" })).toBeNull();
  });
  it("the old switch opens nothing: a number is never bought on the Canadian account by it", () => {
    const env = { ...CA_ACCOUNT_ENV, HONE_SMS_PROVISIONING_LIVE: "true" };
    expect(registrationCredentials("ca", env)).toBeNull();
    expect(ownNumberPath("CA", env)).toBeNull();
    expect(ownNumberPath("CA", { ...env, HONE_SMS_CANADIAN_OWN_NUMBERS: "true" })).toBe("dedicated");
    expect(ownNumberPath("US", {})).toBe("toll_free");
  });
  it("a number belongs to one account; without a US account nothing is on the other one", () => {
    const env = { ...CA_ACCOUNT_ENV, ...US_ACCOUNT_ENV, TWILIO_FROM_NUMBER: SHARED };
    expect([SHARED, "+16045550111", TOLL_FREE, "+12125550123", "+447700900123"].map((n) => accountForNumber(n, env))).toEqual(["ca", "ca", "us", "us", null]);
    expect(accountForNumber(TOLL_FREE, { ...env, TWILIO_FROM_NUMBER: TOLL_FREE })).toBe("ca");
    expect([numberIsOnOtherAccount(TOLL_FREE, "ca", env), numberIsOnOtherAccount(TOLL_FREE, "us", env), numberIsOnOtherAccount(SHARED, "us", env)]).toEqual([true, false, true]);
    expect(numberIsOnOtherAccount(TOLL_FREE, "ca", CA_ACCOUNT_ENV)).toBe(false);
  });
  it("one alert when both accounts are the same, naming no account", async () => {
    const env = { ...CA_ACCOUNT_ENV, ...US_ACCOUNT_ENV, TWILIO_US_ACCOUNT_SID: CA_ACCOUNT_SID };
    await alertIfSameAccount(env);
    await alertIfSameAccount(env);
    expect(alerts.filter((a) => a.event === "sms_us_account_same_as_canadian").length).toBeLessThanOrEqual(1);
    expect(JSON.stringify([alerts, vi.mocked(console.error).mock.calls])).not.toContain(CA_ACCOUNT_SID);
  });
  it("the shared redaction hides the new values in alerts and error reports", () => {
    const values = [US_ACCOUNT_SID, US_AUTH_TOKEN, `BU${"c".repeat(32)}`, "texting@hone.test"];
    const alert = JSON.stringify(redactOpsAlertDetails({ TWILIO_US_ACCOUNT_SID: values[0], TWILIO_US_AUTH_TOKEN: values[1], profile: values[2], mail: values[3] })) + redactOpsAlertMessage(values.join(" and "));
    for (const value of values) expect(alert).not.toContain(value);
    expect(redactString(`POST https://api.twilio.com/2010-04-01/Accounts/${values[0]}/Messages.json for ${values[2]}`)).not.toMatch(/AC2{32}|BUc{32}/);
  });
});

describe("registration on the US account", () => {
  const PRIMARY = `BU${"a".repeat(32)}`;
  const FORM = { TWILIO_US_PRIMARY_PROFILE_SID: PRIMARY, TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL: "texting@hone.test" };
  const actor = { role: "owner", studioId: AMERICAN };
  const sender = { status: "awaiting_verification", phone_number: TOLL_FREE };
  it("with registration off, nothing is searched for, bought or opened on either account", async () => {
    setEnv({ ...US_ACCOUNT_ENV, TWILIO_US_SENDING_ENABLED: "true" });
    const provider = twilioProvisioningProvider("us");
    const answers = [
      await provider.purchaseNumber({ phoneNumber: TOLL_FREE, attemptToken: "a", smsWebhookUrl: "https://example.test/in" } as never),
      await twilioProvisioningProvider("ca").purchaseNumber({ phoneNumber: TOLL_FREE, attemptToken: "a", smsWebhookUrl: "https://example.test/in" } as never),
      await twilioTollfreeInquiryStarter("us").startTollfreeInquiry({ phoneNumber: TOLL_FREE, notificationEmail: "n@hone.test", businessType: "business" }),
      await twilioCustomerProfileProvider("us").startCustomerProfileInquiry({ primaryProfileSid: PRIMARY, notificationEmail: "n@hone.test", resumeCustomerId: null }),
    ];
    for (const answer of answers) expect(answer).toMatchObject({ ok: false, code: "provider_not_configured" });
    expect(twilio.calls).toEqual([]);
  });
  it("Hone's own primary profile is never named as a studio's, and Twilio is not asked", async () => {
    setEnv({ ...US_OPEN_ENV, ...FORM });
    expect(await startTollFreeVerification({ actor, sender, starter: twilioTollfreeInquiryStarter("us"), env: process.env, businessType: "business", approvedCustomerProfileSid: PRIMARY })).toEqual({ ok: false, reason: "not_configured" });
    const store = { read: async () => ({ customerId: "x", customerProfileSid: PRIMARY, status: "draft" }), record: vi.fn() };
    expect(await startCustomerProfile({ actor, sender, store: store as never, provider: twilioCustomerProfileProvider("us"), env: process.env })).toEqual({ ok: false, reason: "not_configured" });
    expect(twilio.calls).toEqual([]);
  });
  it("Twilio's limit on form sessions (HTTP 500) is one request and the words to try again", async () => {
    setEnv({ ...US_OPEN_ENV, ...FORM });
    const limit = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", limit);
    const out = await startTollFreeVerification({ actor, sender, starter: twilioTollfreeInquiryStarter("us"), env: process.env, businessType: "business" });
    expect(out).toEqual({ ok: false, reason: "unavailable" });
    expect(limit).toHaveBeenCalledTimes(1);
    expect(verificationStartMessage("unavailable")).toMatch(/again/);
  });
});

describe("one job run over both countries", () => {
  const ids = { us1: "00000000-0000-4000-8000-000000000001", ca: "00000000-0000-4000-8000-000000000002", us2: "00000000-0000-4000-8000-000000000003", us3: "00000000-0000-4000-8000-000000000004" };
  const PHONES: Record<string, string> = { [ids.us1]: "+12125550101", [ids.ca]: "+16045550111", [ids.us2]: "+12125550102", [ids.us3]: "+12125550103" };
  function run(wait: number) {
    const queue = [ids.us1, ids.ca, ids.us2, ids.us3];
    let now = 0;
    const asked: string[] = [];
    Object.assign(countries, { [ids.us1]: "US", [ids.ca]: "CA", [ids.us2]: "US", [ids.us3]: "US" });
    const db = {
      from: chain,
      rpc: (fn: string, a: Record<string, unknown> = {}) => {
        const ok = (data: unknown) => Promise.resolve({ data, error: null });
        if (fn === "studio_sms_campaign_sweep_batch") return ok(queue.splice(0, 1).map((studio_id) => ({ studio_id })));
        const id = String(a.p_studio_id);
        if (fn === "get_live_studio_sms_sender_registration_state") return ok({ senders: [{ id: `s-${id}`, status: "active", phone_number: PHONES[id], messaging_service_sid: SERVICE }], registrations: [], campaign_bindings: [] });
        return ok([{ result: "recorded" }]);
      },
    } as unknown as SupabaseClient;
    const healthy = new FakeSmsProvisioningProvider({ campaigns: { [SERVICE]: { campaignSid: `QE${"b".repeat(32)}`, status: "PENDING" } } });
    const readerFor = (account: "ca" | "us") => ({
      readTollfreeVerification: healthy.readTollfreeVerification.bind(healthy),
      readCampaignStatus: async (input: { messagingServiceSid: string }) => {
        asked.push(account);
        if (account === "ca") return healthy.readCampaignStatus(input);
        now += wait;
        return providerError("provider_timeout", true);
      },
    });
    return { asked, out: syncCampaignBindings({ admin: db, readerFor, now: () => now }) };
  }
  it("a US account that does not answer is asked once; the Canadian studio after it is still checked", async () => {
    const { asked, out } = run(3 * PROVIDER_REQUEST_TIMEOUT_MS);
    expect(await out).toMatchObject({ checked: 4, recorded: 1, failed: 1, skipped: 2, stopped_early: false });
    expect(asked).toEqual(["us", "ca"]);
  });
  it("a US answer that fails at once stops nobody, so one studio's trouble never hides the next", async () => {
    const { asked, out } = run(10);
    expect(await out).toMatchObject({ checked: 4, recorded: 1, failed: 3, skipped: 0 });
    expect(asked).toEqual(["us", "ca", "us", "us"]);
  });
  it("with the US account closed, US studios are skipped and the Canadian one is checked", async () => {
    const queue = [ids.us1, ids.ca];
    Object.assign(countries, { [ids.us1]: "US", [ids.ca]: "CA" });
    const db = { from: chain, rpc: async (fn: string, a: Record<string, unknown> = {}) => ({ error: null, data: fn === "studio_sms_campaign_sweep_batch" ? queue.splice(0, 1).map((studio_id) => ({ studio_id })) : fn === "get_live_studio_sms_sender_registration_state" ? { senders: [{ id: "s", status: "active", phone_number: PHONES[String(a.p_studio_id)], messaging_service_sid: SERVICE }], registrations: [], campaign_bindings: [] } : [{ result: "recorded" }] }) } as unknown as SupabaseClient;
    const reader = new FakeSmsProvisioningProvider({ campaigns: { [SERVICE]: { campaignSid: `QE${"b".repeat(32)}`, status: "PENDING" } } });
    expect(await syncCampaignBindings({ admin: db, readerFor: (account) => (account === "ca" ? reader : null) })).toMatchObject({ checked: 2, recorded: 1, skipped: 1, failed: 0 });
  });
});
