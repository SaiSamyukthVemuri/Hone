import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { HONE_OPEN_ENV, US_STUDIO_ACCOUNT } from "../../fixtures/twilio-accounts";
import type { TollfreeVerificationReading } from "@/lib/sms/provider/types";
import { verificationForSender, senderApproval } from "@/lib/sms/sender-status";
import { checkOwnerTestVerification, startOwnerTestVerification } from "@/lib/sms/test-phone-verification";
import { pickerConsentFor } from "@/lib/sms/sender-picker-copy";
import type { TextingFacts } from "@/lib/sms/texting-overview";
import { startTollFreeVerification } from "@/lib/sms/toll-free-verification";
import { noticesTable, type Notice } from "./helpers/notices-table";
import { InMemoryProvisioningStore, type Row } from "./helpers/in-memory-provisioning-store";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";
import { withNoProviderStop } from "@/tests/lib/sms/helpers/twilio-stop-read";

vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: async () => "US" }));
const notices: Notice[] = [];
vi.mock("@/lib/notifications/practitioner-notifications", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  recordPractitionerNotificationAndWait: async (n: Notice) => void (notices.some((x) => x.dedupeKey === n.dedupeKey) || notices.push(n)),
}));
const { pickerConnect, pickerSearch, pickerSelect, pickerWebhookUrls } = await import("@/lib/sms/sender-picker");
const { syncStudioCampaignBinding } = await import("@/lib/sms/campaign-binding-sync");
const { sendBookingConfirmationSmsToClient } = await import("@/lib/sms/send-appointment");
const { resolveStudioSmsSender } = await import("@/lib/sms/studio-sender");
const { textingOverview } = await import("@/lib/sms/texting-overview");
const { textingSetupView } = await import("@/lib/sms/texting-setup-view");
const { openTollFreeForm } = await import("@/lib/sms/toll-free-form");

// A US studio, owned by OWNER. CANADIAN is the only studio on the shared-sender allowlist, as production is set before the stack deploys.
const STUDIO = "11111111-1111-4111-8111-111111111111";
const CANADIAN = "33333333-3333-4333-8333-333333333333";
const OWNER = "44444444-4444-4444-8444-444444444444";
const OWNER_PHONE = "+12125559999";
const CLIENT_PHONE = "+12125550188";
const ENV = {
  TWILIO_WEBHOOK_BASE_URL: "https://twin.example.test",
  HONE_SMS_PROVISIONING_FAKE: "allow",
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k1",
};
const APPROVING_VERIFY = { start: async () => "started" as const, check: async () => "approved" as const };
const IDENTITY = { displayName: "Maple Studio", helpContact: "help@maple.example", confirmed: true };
const CONSENT = { testText: true, clientsOptIn: true };
const LAST_DAY = new Date(Date.now() + 6 * 86_400_000).toISOString();
const reading = (status: string | null, errorCodes: number[] = [], editAllowed = false): TollfreeVerificationReading => ({
  verificationSid: `HH${"c".repeat(32)}`,
  status,
  editAllowed,
  editExpiration: editAllowed ? LAST_DAY : null,
  errorCodes,
  numberOwned: true,
});

type Registration = { sender_id: string; phone_number: string; kind: string; status: string; missing_information: string | null; provider_reference: string | null; updated_at: string };

let store: InMemoryProvisioningStore;
let verifications: InMemoryTestVerificationStore;
let provider: FakeSmsProvisioningProvider;
let consents: InMemoryOwnerConsentRecorder;
let registration: Registration | null;
let clock: number;
let activations: number;
let launchDecision: "legacy" | "paid" | "sponsored" | "sponsor_revoked" | "paused" | "unreadable";
let lockedLaunchHold: boolean;
let lostActivation: boolean;
let failedSenderRead: boolean;
let noticesError: { code: string } | null = null;

function liveState() {
  const row = store.live(STUDIO);
  return {
    senders: row
      ? [{ id: row.id, studio_id: STUDIO, status: row.status, phone_number: row.phoneNumber, messaging_service_sid: row.messagingServiceSid }]
      : [],
    registrations: registration ? [{ ...registration, studio_id: STUDIO }] : [],
    campaign_bindings: [],
  };
}

// 0217's writer, 0458's resolver and 0463's activation, over the in-memory sender rows.
const admin = {
  rpc(fn: string, args: Record<string, unknown> = {}) {
    if (fn === "client_sms_scope" && args.p_studio_id === STUDIO) {
      if (launchDecision === "sponsored") return Promise.resolve({ data: { confirmations: true, reminder_24h: false, reminder_2h: false }, error: null });
      if (launchDecision === "unreadable") return Promise.resolve({ data: null, error: { code: "08006" } });
      const data = launchDecision === "legacy" || launchDecision === "paid" ? "ordinary" : "closed";
      return Promise.resolve({ data, error: null });
    }
    if (fn === "us_texting_entitlement") {
      if (args.p_studio_id !== STUDIO || args.p_owner_user_id !== null || !["send", "status"].includes(String(args.p_stage))) {
        throw new Error("unexpected studio or caller for a background check");
      }
      return Promise.resolve(launchDecision === "unreadable" ? { data: null, error: { code: "08006" } } : { data: launchDecision, error: null });
    }
    if (fn === "get_live_studio_sms_sender_registration_state") return Promise.resolve({ data: liveState(), error: null });
    if (fn === "record_studio_sms_sender_registration") {
      const row = store.live(STUDIO);
      if (!row || row.id !== args.p_expected_sender_id || row.phoneNumber !== args.p_expected_phone) return Promise.resolve({ data: [{ result: "sender_changed" }], error: null });
      if ((registration?.updated_at ?? null) !== args.p_expected_updated_at) return Promise.resolve({ data: [{ result: "stale_record" }], error: null });
      registration = {
        sender_id: row.id,
        phone_number: row.phoneNumber!,
        kind: "toll_free_verification",
        status: String(args.p_status),
        missing_information: (args.p_missing as string | null) ?? null,
        provider_reference: (args.p_provider_reference as string | null) ?? null,
        updated_at: `2026-12-1${clock++}T00:00:00.000001+00:00`,
      };
      return Promise.resolve({ data: [{ result: "recorded" }], error: null });
    }
    if (fn === "activate_verified_studio_sms_sender") {
      const row = store.live(STUDIO);
      if (!row || row.id !== args.p_expected_sender_id || row.phoneNumber !== args.p_expected_phone) return Promise.resolve({ data: "sender_changed", error: null });
      if (row.status === "active") return Promise.resolve({ data: "already_active", error: null });
      if (row.status !== "awaiting_verification") return Promise.resolve({ data: "sender_changed", error: null });
      if (registration?.sender_id !== row.id || registration.status !== "approved") return Promise.resolve({ data: "not_approved", error: null });
      if (lockedLaunchHold) return Promise.resolve({ data: "launch_held", error: null });
      activations += 1;
      row.status = "active";
      if (lostActivation) return Promise.reject(new Error("response lost after activation"));
      return Promise.resolve({ data: "activated", error: null });
    }
    if (fn === "resolve_approved_studio_sms_sender") {
      if (failedSenderRead) return Promise.resolve({ data: null, error: { code: "08006" } });
      const row = store.live(STUDIO);
      const approved = row?.status === "active" && registration?.sender_id === row.id && registration.phone_number === row.phoneNumber && registration.status === "approved";
      return Promise.resolve({ data: approved ? [{ messaging_service_sid: row!.messagingServiceSid, phone_number: row!.phoneNumber }] : [], error: null });
    }
    if (fn === "sms_client_consent_version") return Promise.resolve({ data: "appointment_sms_consent_v2", error: null });
    if (fn === "sms_send_permission_facts") {
      return Promise.resolve({ data: { phone: CLIENT_PHONE, purposes: ["appointment_confirmations", "appointment_reminders"], unworded_consent: false, keywords: [] }, error: null });
    }
    if (fn === "waitlist_prospect_suppression_candidates") return noOptOuts();
    if (fn === "hone_admin_subscriptions") return Promise.resolve({ data: [{ studio_id: STUDIO, status: "active", cancel_at: null }], error: null });
    if (fn === "studio_own_number_plan") return Promise.resolve({ data: "runs", error: null });
    if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null });
    if (fn === "sms_legacy_stop_sender") return Promise.resolve({ data: { sender: null }, error: null });
    if (fn === "shared_texting_state") return Promise.resolve({ data: [{ state: "not_canadian", by_itself: true }], error: null });
    if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve({ data: false, error: null });
    return Promise.resolve({ data: fn !== "sms_destination_blocked", error: null });
  },
  from(table: string) {
    if (table === "clients") return noOptOuts();
    if (table === "practitioner_notifications") return noticesTable(notices, noticesError);
    throw new Error(`no direct table read (${table})`);
  },
} as unknown as SupabaseClient;
function noOptOuts() {
  const q = { select: () => q, not: () => q, gt: () => q, order: () => q, limit: () => Promise.resolve({ data: [], error: null }) };
  return q;
}

const ctx = () => ({
  actor: { role: "owner", userId: OWNER, studioId: STUDIO, studioCreatedAt: "2026-12-23T00:00:00Z", studioName: "Maple" },
  env: ENV,
  provider,
  store,
  consents,
  testVerifications: verifications,
  confirmedCountry: "US" as const,
  holdsClaim: store.rows.some((r) => r.status !== "released"),
  rateLimit: async () => ({ allowed: true as const }),
  planForPurchase: async () => "ok" as const,
});

async function verifiedTestPhone(): Promise<string> {
  verifications.advance(3601);
  const started = await startOwnerTestVerification({ store: verifications, provider: APPROVING_VERIFY, studioMaySend: () => true, phoneSuppression: async () => ({ ok: true, suppressed: false }), env: ENV, studioId: STUDIO, ownerUserId: OWNER, phone: OWNER_PHONE });
  if (!started.ok) throw new Error(started.reason);
  const checked = await checkOwnerTestVerification({ store: verifications, env: ENV, studioId: STUDIO, ownerUserId: OWNER, verificationId: started.verificationId, phone: OWNER_PHONE, code: "123456", provider: APPROVING_VERIFY });
  if (!checked.ok) throw new Error(checked.reason);
  return started.verificationId;
}

async function screen(row: Row | undefined) {
  const phone = row?.phoneNumber ?? null;
  const verification = verificationForSender(liveState(), phone);
  const resolution = await resolveStudioSmsSender(admin, STUDIO);
  const approval = senderApproval(resolution, phone, verification?.status ?? null);
  const facts: TextingFacts = {
    country: "US", sender: row ? { status: row.status, phoneNumber: phone } : null, approval, carrierReason: verification?.reason ?? null,
    shared: "not_canadian", route: resolution.ok ? { kind: resolution.source === "studio" ? "own" : "shared", phone: resolution.senderE164 } : { kind: "none" },
    pause: "not_paused", limit: null, delivery: "live", switches: { send_confirmation_sms: true },
  };
  return { delivers: textingOverview(facts).delivers, view: textingSetupView(facts, { ownNumberOpen: true, carrierFormOpen: true, resume: null }) };
}

const sendToClient = (textingOn = true) =>
  sendBookingConfirmationSmsToClient({
    admin,
    appointmentId: "a",
    startsAt: new Date("2026-12-20T15:00:00Z"),
    timezone: "America/New_York",
    studio: { id: STUDIO, name: "Maple", send_confirmation_sms: textingOn, send_24h_sms_reminders: textingOn, send_2h_sms_reminders: textingOn },
    client: { phone: CLIENT_PHONE, sms_consent_at: "2026-12-01T00:00:00Z", sms_opted_out_at: null },
    intakeUrl: null,
    manageUrl: null,
  } as never);

const PROCESS_ENV = ["VERCEL_ENV", "SMS_PHONE_HASH_KEYS", "SMS_PHONE_HASH_ACTIVE_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "HONE_SMS_STUDIO_ALLOWLIST", "HONE_SMS_OWN_NUMBER_STUDIOS", "TWILIO_HONE_NOTIFICATION_EMAIL", "TWILIO_HONE_ACCOUNT_SID", "TWILIO_HONE_AUTH_TOKEN", "TWILIO_HONE_REGISTRATION_ENABLED", "TWILIO_HONE_SENDING_ENABLED"] as const;
const saved: Record<string, string | undefined> = {};
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  store = new InMemoryProvisioningStore([{ userId: OWNER, studioId: STUDIO, role: "owner" }]);
  verifications = new InMemoryTestVerificationStore([{ userId: OWNER, studioId: STUDIO }]);
  provider = new FakeSmsProvisioningProvider({});
  consents = new InMemoryOwnerConsentRecorder();
  registration = null;
  notices.length = 0;
  noticesError = null;
  clock = 0;
  activations = 0;
  launchDecision = "legacy";
  lockedLaunchHold = false;
  lostActivation = false;
  failedSenderRead = false;
  for (const k of PROCESS_ENV) saved[k] = process.env[k];
  Object.assign(process.env, HONE_OPEN_ENV);
  process.env.HONE_SMS_OWN_NUMBER_STUDIOS = STUDIO;
  process.env.TWILIO_HONE_NOTIFICATION_EMAIL = FORM_ENV.TWILIO_HONE_NOTIFICATION_EMAIL;
  process.env.VERCEL_ENV = "production";
  process.env.SMS_PHONE_HASH_KEYS = ENV.SMS_PHONE_HASH_KEYS;
  process.env.SMS_PHONE_HASH_ACTIVE_KEY = "k1";
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+14165550000";
  process.env.HONE_SMS_STUDIO_ALLOWLIST = CANADIAN;
  fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: `SM${"0f".repeat(16)}` }), { status: 201 })));
  vi.stubGlobal("fetch", withNoProviderStop(fetchMock as never));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  for (const k of PROCESS_ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function provisionTollFree(): Promise<string> {
  const found = await pickerSearch(ctx(), { country: "US", areaCode: null });
  if (!found.ok) throw new Error(found.reason);
  const chosen = found.candidates[0]!.phoneNumber;
  const out = await pickerSelect(ctx(), { country: "US", areaCode: null, phoneNumber: chosen, testDestination: "", testVerificationId: "", identity: IDENTITY, consent: CONSENT });
  expect(out).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: chosen });
  return chosen;
}

const FORM_ENV = { TWILIO_HONE_NOTIFICATION_EMAIL: "texting-verifications@hone.test" };
const reviewAndResubmit = () => {
  const row = store.live(STUDIO)!;
  return openTollFreeForm({
    admin,
    actor: { role: "owner", studioId: STUDIO },
    sender: { status: row.status, phone_number: row.phoneNumber },
    starter: provider,
    reader: { provider, account: US_STUDIO_ACCOUNT },
    env: FORM_ENV,
    businessType: "",
    approvedCustomerProfileSid: async () => null,
    rateLimit: async () => ({ allowed: true }),
  });
};
const sweep = () => syncStudioCampaignBinding({ admin, provider, account: US_STUDIO_ACCOUNT, studioId: STUDIO });
const sentFrom = (call: number) => new URLSearchParams(String((fetchMock.mock.calls[call] as unknown as [string, RequestInit])[1].body)).get("From");

describe("a US studio owner gets the studio's own toll-free number inside Hone, and texts start only once it is approved", () => {
  it("provision: a US search offers toll-free numbers only, and the chosen one waits for verification without a test text", async () => {
    const found = await pickerSearch(ctx(), { country: "US", areaCode: null });
    expect(found.ok).toBe(true);
    for (const c of (found as { ok: true; candidates: Array<{ phoneNumber: string }> }).candidates) expect(c.phoneNumber).toMatch(/^\+1(800|833|844|855|866|877|888)/);
    const chosen = await provisionTollFree();
    const row = store.live(STUDIO)!;
    expect(row.status).toBe("awaiting_verification");
    expect(row.phoneNumber).toBe(chosen);
    expect(row.messagingServiceSid).toMatch(/^MG/);
    expect(row.lastTestOkAt).toBeNull();
    expect(provider.calls.purchase).toBe(1);
    expect(provider.calls.testSend).toBe(0);
    expect(await screen(row)).toEqual({ delivers: false, view: { kind: "setup", step: 3 } });
  });

  it("select a number: no test number and no test code are asked for, and the owner's consent records the toll-free wording", async () => {
    await provisionTollFree();
    expect(consents.records).toHaveLength(1);
    expect(consents.records[0]).toMatchObject({
      version: pickerConsentFor(true).version,
      text: pickerConsentFor(true).wording,
      action: "select",
    });
    expect(pickerConsentFor(true).wording.testText).toMatch(/no test text/);
    expect(provider.calls.testSend).toBe(0);
  });

  it("a double click, and a click again afterwards, buy one number and open one service", async () => {
    const found = await pickerSearch(ctx(), { country: "US", areaCode: null });
    if (!found.ok) throw new Error(found.reason);
    const click = () => pickerSelect(ctx(), { country: "US", areaCode: null, phoneNumber: found.candidates[0]!.phoneNumber, testDestination: "", testVerificationId: "", identity: IDENTITY, consent: CONSENT });
    const both = await Promise.all([click(), click()]);
    expect(both.map((r) => r.result).sort()).toEqual(["awaiting_verification", "in_progress"]);
    expect(await click()).toMatchObject({ ok: true, result: "awaiting_verification" });
    expect([provider.calls.purchase, provider.calls.createService, provider.calls.testSend, store.rows.length]).toEqual([1, 1, 0, 1]);
  });

  it("connect an existing toll-free number: it waits for verification like a new one, with no test text", async () => {
    const number = "+18445550199";
    const mg = `MG${"e".repeat(32)}`;
    const urls = pickerWebhookUrlsFor();
    provider.script = { preOwnedNumbers: { [number]: `PN${"e".repeat(32)}` }, accountServices: [{ sid: mg, numbers: [number], inboundUrl: urls.inbound, statusUrl: urls.status }] };
    const out = await pickerConnect(ctx(), { country: "US", phoneNumber: number, messagingServiceSid: mg, testDestination: "", testVerificationId: "", identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: number });
    expect(store.live(STUDIO)!.status).toBe("awaiting_verification");
    expect(provider.calls.testSend).toBe(0);
    expect(consents.records[0]).toMatchObject({ version: pickerConsentFor(true).version, action: "connect" });
  });

  it.each([
    ["a US studio connecting a local number", "US", "+12125550100"],
    ["a Canadian studio connecting a toll-free number", "CA", "+18445550199"],
  ])("connect refuses %s, before any consent or provider call", async (_l, country, number) => {
    const out = await pickerConnect(ctx(), { country, phoneNumber: number, messagingServiceSid: `MG${"e".repeat(32)}`, testDestination: OWNER_PHONE, testVerificationId: "", identity: IDENTITY, consent: CONSENT });
    expect(out).toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect(consents.records).toHaveLength(0);
    expect(provider.calls.testSend).toBe(0);
  });

  it("rejects US geographic filters and sends only unfiltered searches", async () => {
    const search = vi.spyOn(provider, "searchAvailableNumbers");
    expect(await pickerSearch(ctx(), { country: "US", areaCode: "212" })).toMatchObject({ ok: false, reason: "invalid_input" });
    expect(search).not.toHaveBeenCalled();
    await pickerSearch(ctx(), { country: "US", areaCode: null });
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ areaCode: null, numberType: "toll_free" }));
  });

  it.each([true, false])("reconciles an expired local claim without buying again (purchased=%s)", async (purchased) => {
    const phoneNumber = "+12125550100";
    const claim = await store.claim({ studioId: STUDIO, actorUserId: OWNER, country: "US", areaCode: "212", phoneNumber });
    if (!claim.senderId || !claim.claimKey) throw new Error("expected initial local claim");
    if (purchased) expect((await provider.purchaseNumber({ authorize: async () => true, claimKey: claim.claimKey, phoneNumber })).ok).toBe(true);
    store.now += store.leaseMs + 1;
    const recoverLocal = async () => ({ senderId: claim.senderId!, phoneNumber, areaCode: "212" });
    const out = await pickerSelect({ ...ctx(), recoverLocal }, { country: "US", areaCode: null, phoneNumber, testDestination: OWNER_PHONE, testVerificationId: await verifiedTestPhone(), identity: IDENTITY, consent: CONSENT });
    expect(provider.calls.lookup).toBe(1);
    expect(provider.calls.purchase).toBe(purchased ? 1 : 0);
    if (purchased) expect(out).toMatchObject({ ok: true, adopted: true, phoneNumber });
    else expect(out).toMatchObject({ ok: false, result: "failed" });
  });

  it("parks a saved Canadian toll-free sender for verification with no purchase or test", async () => {
    const phoneNumber = "+18445550199";
    const messagingServiceSid = `MG${"b".repeat(32)}`;
    const claim = await store.claim({ studioId: STUDIO, actorUserId: OWNER, country: "CA", areaCode: null, phoneNumber });
    if (!claim.senderId || !claim.claimKey || claim.leaseGeneration === null) throw new Error("Missing claim");
    const phoneNumberSid = `PN${"d".repeat(32)}`;
    await store.finalize({ studioId: STUDIO, claimKey: claim.claimKey, leaseGeneration: claim.leaseGeneration,
      phoneNumber, phoneNumberSid, messagingServiceSid, testOk: false });
    store.now += store.leaseMs + 1;
    const urls = pickerWebhookUrlsFor();
    provider.script = { preOwnedNumbers: { [phoneNumber]: phoneNumberSid },
      accountServices: [{ sid: messagingServiceSid, numbers: [phoneNumber], inboundUrl: urls.inbound, statusUrl: urls.status }] };
    const savedRetry = { senderId: claim.senderId, phoneNumber, messagingServiceSid };
    const context = { ...ctx(), confirmedCountry: "CA" as const };
    const input = { country: "CA", phoneNumber, messagingServiceSid, testDestination: "", testVerificationId: "", identity: IDENTITY, consent: CONSENT };
    for (const mismatch of [{ phoneNumber: "+18445550198" }, { messagingServiceSid: `MG${"c".repeat(32)}` }]) {
      expect(await pickerConnect({ ...context, savedRetry }, { ...input, ...mismatch })).toMatchObject({ ok: false, reason: "invalid_input" });
    }
    expect(await pickerConnect({ ...context, savedRetry }, input)).toMatchObject({
      ok: true, result: "awaiting_verification", senderId: claim.senderId,
    });
    expect(store.live(STUDIO)?.status).toBe("awaiting_verification");
    expect(provider.calls.purchase).toBe(0);
    expect(provider.calls.testSend).toBe(0);
    expect(consents.records[0]).toMatchObject({ version: pickerConsentFor(true).version, action: "connect" });
  });

  it("connects only the saved US local sender, with fresh verification and no purchase", async () => {
    const phoneNumber = "+12125550100";
    const messagingServiceSid = `MG${"b".repeat(32)}`;
    const claim = await store.claim({ studioId: STUDIO, actorUserId: OWNER, country: "US", areaCode: null, phoneNumber });
    if (!claim.senderId || !claim.claimKey || claim.leaseGeneration === null) throw new Error("Missing claim");
    const phoneNumberSid = `PN${"d".repeat(32)}`;
    await store.finalize({ studioId: STUDIO, claimKey: claim.claimKey, leaseGeneration: claim.leaseGeneration,
      phoneNumber, phoneNumberSid, messagingServiceSid, testOk: false });
    store.now += store.leaseMs + 1;
    const urls = pickerWebhookUrlsFor();
    provider.script = { preOwnedNumbers: { [phoneNumber]: phoneNumberSid },
      accountServices: [{ sid: messagingServiceSid, numbers: [phoneNumber], inboundUrl: urls.inbound, statusUrl: urls.status }] };
    const savedRetry = { senderId: claim.senderId, phoneNumber, messagingServiceSid };
    const context = { ...ctx(), savedRetry };
    const input = { country: "US", phoneNumber, messagingServiceSid, testDestination: OWNER_PHONE, testVerificationId: await verifiedTestPhone(), identity: IDENTITY, consent: CONSENT };
    for (const mismatch of [{ phoneNumber: "+12125550101" }, { messagingServiceSid: `MG${"c".repeat(32)}` }]) {
      expect(await pickerConnect(context, { ...input, ...mismatch })).toMatchObject({ ok: false, reason: "invalid_input" });
    }
    expect(await pickerConnect(context, { ...input, testVerificationId: "" })).toMatchObject({ ok: false });
    expect(provider.calls.testSend).toBe(0);
    expect(await pickerConnect(context, input)).toMatchObject({ ok: true, result: "adopted", senderId: claim.senderId });
    expect(provider.calls.purchase).toBe(0);
    expect(provider.calls.testSend).toBe(1);
  });

  it("does not extend recovery to a different US number", async () => {
    const recoverLocal = async () => ({ senderId: "old", phoneNumber: "+12125550101", areaCode: "212" });
    const out = await pickerSelect({ ...ctx(), recoverLocal }, { country: "US", areaCode: "212", phoneNumber: "+12125550100", testDestination: OWNER_PHONE, testVerificationId: await verifiedTestPhone(), identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: false, reason: "invalid_input" });
    expect(store.live(STUDIO)).toBeUndefined();
  });

  it("a US local number is refused: US local numbers wait for 10DLC", async () => {
    const out = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550100", testDestination: OWNER_PHONE, testVerificationId: await verifiedTestPhone(), identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: false, result: "refused", reason: "invalid_input" });
    expect(store.live(STUDIO)).toBeUndefined();
    expect(provider.calls.purchase ?? 0).toBe(0);
  });

  it.each(["sole_proprietor", "business"] as const)("submit inside Hone (%s): the owner opens the verification form for the studio's own waiting number", async (businessType) => {
    const chosen = await provisionTollFree();
    const row = store.live(STUDIO)!;
    const out = await startTollFreeVerification({
      actor: { role: "owner", studioId: STUDIO },
      sender: { status: row.status, phone_number: row.phoneNumber },
      starter: provider,
      env: { TWILIO_HONE_NOTIFICATION_EMAIL: "texting-verifications@hone.test" },
      businessType,
    });
    expect(out).toMatchObject({ ok: true, sessionId: expect.any(String), sessionToken: expect.any(String) });
    expect(provider.inquiries).toEqual([{ phoneNumber: chosen, notificationEmail: "texting-verifications@hone.test", businessType }]);
    expect(provider.calls.testSend).toBe(0);
  });

  it("submit -> pending: the card says it is waiting, and a client text is skipped with no provider call", async () => {
    const chosen = await provisionTollFree();
    provider.script.tollfreeVerifications = { [chosen]: reading("PENDING_REVIEW") };
    expect(await sweep()).toEqual({ result: "recorded", status: "pending" });
    expect(await screen(store.live(STUDIO))).toEqual({ delivers: false, view: { kind: "waiting", path: "toll_free" } });
    expect(await sendToClient()).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resubmission after a rejection reuses the same number: the verification reopens for it and nothing new is bought (owner decision, 16 Dec)", async () => {
    const chosen = await provisionTollFree();
    provider.script.tollfreeVerifications = { [chosen]: reading("TWILIO_REJECTED", [30499], true) };
    expect(await sweep()).toMatchObject({ result: "recorded", status: "requires_information" });
    expect(await reviewAndResubmit()).toMatchObject({ ok: true });
    expect(provider.inquiries.map((i) => i.phoneNumber)).toEqual([chosen]);
    const again = await pickerSelect(ctx(), { country: "US", areaCode: null, phoneNumber: chosen, testDestination: "", testVerificationId: "", identity: IDENTITY, consent: CONSENT });
    expect(again).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: chosen });
    expect(provider.calls.purchase).toBe(1);
    expect(store.live(STUDIO)!.phoneNumber).toBe(chosen);
  });

  it("refused for good: the owner reads what went wrong and that Hone has it, is offered nothing Twilio would refuse, and client texts stay skipped", async () => {
    const chosen = await provisionTollFree();
    provider.script.tollfreeVerifications = { [chosen]: reading("TWILIO_REJECTED", [30524]) };
    expect(await sweep()).toMatchObject({ result: "recorded", status: "rejected" });
    expect(await screen(store.live(STUDIO))).toMatchObject({ view: { kind: "changes_needed", refusal: { correction: { kind: "with_hone" } } } });
    expect(await reviewAndResubmit()).toEqual({ ok: false, reason: "with_hone", changed: true });
    expect(provider.inquiries).toEqual([]);
    expect(await sendToClient()).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
  });

  it("rejected: the card asks for the correction until Twilio's last day, texting cannot be turned on, and client texts stay skipped", async () => {
    const chosen = await provisionTollFree();
    provider.script.tollfreeVerifications = { [chosen]: reading("TWILIO_REJECTED", [30499], true) };
    expect(await sweep()).toMatchObject({ result: "recorded", status: "requires_information" });
    expect(await screen(store.live(STUDIO))).toEqual({
      delivers: false,
      view: {
        kind: "changes_needed",
        path: "toll_free",
        refusal: {
          correction: { kind: "open", by: LAST_DAY },
          summary: expect.objectContaining({ codes: [30499], reasons: [{ codes: [30499], text: expect.stringMatching(/^Your sample text does not fit/) }] }),
        },
      },
    });
    expect(store.live(STUDIO)!.status).toBe("awaiting_verification");
    expect(activations).toBe(0);
    expect(await sendToClient()).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("approved: texting starts on its own at the next check, with no test text, and the next client text leaves from the number", async () => {
    const chosen = await provisionTollFree();
    provider.script.tollfreeVerifications = { [chosen]: reading("TWILIO_APPROVED") };
    expect(await sweep()).toEqual({ result: "recorded", status: "approved", activated: true });
    expect(store.live(STUDIO)!.status).toBe("active");
    expect(provider.calls.testSend).toBe(0);
    expect(await screen(store.live(STUDIO))).toEqual({ delivers: true, view: { kind: "ready", texting: "on", number: { kind: "own", phone: chosen }, unfinished: null, ownNumber: null } });
    expect((await sendToClient()).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentFrom(0)).toBe(chosen);
    expect(await sweep()).toEqual({ result: "recorded", status: "approved" });
  });

  it("approved before Hone opened US sending: the owner hears it is approved, then once that texting is ready when sending opens", async () => {
    const number = await provisionTollFree();
    provider.script = { tollfreeVerifications: { [number]: reading("TWILIO_APPROVED") } };
    process.env.TWILIO_HONE_SENDING_ENABLED = "";
    for (let day = 0; day < 2; day += 1) await sweep();
    expect(notices.map((n) => n.title)).toEqual(["Your number is approved"]);
    process.env.TWILIO_HONE_SENDING_ENABLED = "true";
    noticesError = { code: "57014" };
    expect(await sweep()).toMatchObject({ result: "recorded" });
    expect(notices).toHaveLength(1);
    noticesError = null;
    for (let day = 0; day < 3; day += 1) await sweep();
    expect(notices.map((n) => n.title)).toEqual(["Your number is approved", "Texting is ready"]);
    // The key of any other "ready" notice for this approval, so the two can never both reach the owner.
    expect(notices[1]!.dedupeKey).toBe(notices[0]!.dedupeKey.replace("texting_update:", "texting_ready:").replace(":not_sending_yet", ""));
  });

  it.each(["paid", "sponsored"] as const)("keeps %s approval on file but applies no choices while launch is closed", async (plan) => {
    const number = await provisionTollFree();
    launchDecision = plan;
    provider.script = { tollfreeVerifications: { [number]: reading("TWILIO_APPROVED") } };
    process.env.TWILIO_HONE_SENDING_ENABLED = "";
    for (let day = 0; day < 2; day++) expect(await sweep()).toEqual({ result: "recorded", status: "approved" });
    expect(liveState().registrations[0]?.status).toBe("approved");
    expect(store.live(STUDIO)?.status).toBe("awaiting_verification");
    expect(activations).toBe(0);
    expect(notices.map((n) => n.title)).toEqual(["Your number is approved"]);
    process.env.TWILIO_HONE_SENDING_ENABLED = "true";
    lockedLaunchHold = true;
    expect(await sweep()).toEqual({ result: "recorded", status: "approved" });
    expect(activations).toBe(0);
    lockedLaunchHold = false;
    expect(await sweep()).toEqual({ result: "recorded", status: "approved", activated: true });
    expect(await sweep()).toEqual({ result: "recorded", status: "approved" });
    expect(activations).toBe(1);
    expect(notices.map((n) => n.title)).toEqual(["Your number is approved", "Texting is ready"]);
    if (plan === "sponsored") {
      expect(notices[1]).toMatchObject({
        body: "Your sponsorship covers booking confirmations. Only clients who agreed can receive these texts. Check your limits in Text messages.",
      });
    }
    expect(notices[1]!.dedupeKey).toBe(notices[0]!.dedupeKey.replace("texting_update:", "texting_ready:").replace(":not_sending_yet", ""));
    expect(provider.calls.purchase).toBe(1);
    expect(provider.calls.testSend).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["paused", "sponsor_revoked", "unreadable"] as const)("records decisions and suspension while launch is %s", async (decision) => {
    const number = await provisionTollFree();
    launchDecision = decision;
    provider.script = { tollfreeVerifications: { [number]: reading("TWILIO_APPROVED") } };
    expect(await sweep()).toEqual({ result: "recorded", status: "approved" });
    expect(activations).toBe(0);
    expect(notices.map((n) => n.title)).toEqual(["Your number is approved"]);
    provider.script = { tollfreeVerifications: { [number]: { ...reading(null), numberOwned: false } } };
    expect(await sweep()).toEqual({ result: "recorded", status: "suspended" });
    expect(liveState().registrations[0]?.status).toBe("suspended");
    expect(activations).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["lost activation", "unreadable sender"])("preserves the receipt on %s and confirms once without replay", async (point) => {
    const number = await provisionTollFree();
    launchDecision = "sponsored";
    lostActivation = point === "lost activation";
    failedSenderRead = !lostActivation;
    provider.script = { tollfreeVerifications: { [number]: reading("TWILIO_APPROVED") } };
    expect(await sweep()).toEqual(lostActivation
      ? { result: "failed", reason: "activation_failed" }
      : { result: "recorded", status: "approved", activated: true });
    expect(activations).toBe(1);
    expect(notices.map((n) => n.title)).toEqual(["Your number is approved"]);
    failedSenderRead = false;
    for (let attempt = 0; attempt < 2; attempt++) expect(await sweep()).toEqual({ result: "recorded", status: "approved" });
    expect(notices.map((n) => n.title)).toEqual(["Your number is approved", "Texting is ready"]);
    expect(activations).toBe(1);
    expect(provider.calls.purchase).toBe(1);
    expect(provider.calls.testSend).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("approved while US sending is open: one notice, and no second one on later days", async () => {
    const number = await provisionTollFree();
    provider.script = { tollfreeVerifications: { [number]: reading("TWILIO_APPROVED") } };
    for (let day = 0; day < 3; day += 1) await sweep();
    expect(notices.map((n) => n.title)).toEqual(["Texting is ready"]);
  });

  it("approved but the studio has texting turned off: nothing is sent", async () => {
    const chosen = await provisionTollFree();
    provider.script.tollfreeVerifications = { [chosen]: reading("TWILIO_APPROVED") };
    await sweep();
    const out = await sendToClient(false);
    expect(out.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a number approved and later rejected stops counting for sends, without changing the sender", async () => {
    const chosen = await provisionTollFree();
    provider.script.tollfreeVerifications = { [chosen]: reading("TWILIO_APPROVED") };
    await sweep();
    expect(store.live(STUDIO)!.status).toBe("active");
    provider.script.tollfreeVerifications = { [chosen]: reading("TWILIO_REJECTED", [30485]) };
    expect(await sweep()).toMatchObject({ result: "recorded", status: "rejected" });
    expect(store.live(STUDIO)!.status).toBe("active");
    expect(await sendToClient()).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
  });
});

describe("recovering a rejected toll-free verification", () => {
  it("rejected, resubmitted, pending, then approved: texting turns on only at approval, and nothing is sent before it", async () => {
    const chosen = await provisionTollFree();
    provider.script.tollfreeVerifications = { [chosen]: reading("TWILIO_REJECTED", [30499], true) };
    expect(await sweep()).toMatchObject({ result: "recorded", status: "requires_information" });
    expect(await screen(store.live(STUDIO))).toMatchObject({ delivers: false, view: { kind: "changes_needed", refusal: { correction: { kind: "open" } } } });
    expect(await sendToClient()).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });

    expect(await reviewAndResubmit()).toMatchObject({ ok: true });

    provider.script.tollfreeVerifications = { [chosen]: reading("PENDING_REVIEW") };
    expect(await sweep()).toEqual({ result: "recorded", status: "pending" });
    expect(store.live(STUDIO)!.status).toBe("awaiting_verification");
    expect(await screen(store.live(STUDIO))).toEqual({ delivers: false, view: { kind: "waiting", path: "toll_free" } });
    expect(await sendToClient()).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(activations).toBe(0);
    expect(notices).toEqual([
      expect.objectContaining({ eventType: "texting_needs_changes", title: "Texting needs changes", studioId: STUDIO }),
      expect.objectContaining({ eventType: "texting_update", title: "Corrected request sent", studioId: STUDIO }),
    ]);
    notices.length = 0;
    expect(fetchMock).not.toHaveBeenCalled();

    provider.script.tollfreeVerifications = { [chosen]: reading("TWILIO_APPROVED") };
    expect(await sweep()).toEqual({ result: "recorded", status: "approved", activated: true });
    expect(activations).toBe(1);
    await sweep();
    expect(notices).toEqual([expect.objectContaining({ eventType: "texting_ready", dedupeKey: expect.stringMatching(new RegExp(`^texting_ready:${store.live(STUDIO)!.id}:`)) })]);
    expect(store.live(STUDIO)!.status).toBe("active");
    expect(await screen(store.live(STUDIO))).toEqual({ delivers: true, view: { kind: "ready", texting: "on", number: { kind: "own", phone: chosen }, unfinished: null, ownNumber: null } });
    expect((await sendToClient()).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentFrom(0)).toBe(chosen);
    expect(provider.calls.purchase).toBe(1);
    expect(provider.calls.testSend).toBe(0);
  });
});

describe("a toll-free number taken between the availability check and the purchase", () => {
  const select = (phoneNumber: string) =>
    pickerSelect(ctx(), { country: "US", areaCode: null, phoneNumber, testDestination: "", testVerificationId: "", identity: IDENTITY, consent: CONSENT });

  async function twoCandidates(): Promise<[string, string]> {
    const found = await pickerSearch(ctx(), { country: "US", areaCode: null });
    if (!found.ok) throw new Error(found.reason);
    return [found.candidates[0]!.phoneNumber, found.candidates[1]!.phoneNumber];
  }

  it("a definitive 'no longer available' releases the claim, says pick another, and the next pick buys exactly one number", async () => {
    const [taken, next] = await twoCandidates();
    provider.script.purchaseFails = "number_no_longer_available";

    const first = await select(taken);
    expect(first).toEqual({ ok: false, result: "refused", reason: "number_taken" });
    expect(store.live(STUDIO)).toBeUndefined();
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({ status: "released", claimedPhoneNumber: taken, phoneNumberSid: null });

    provider.script.purchaseFails = undefined;
    const second = await select(next);
    expect(second).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: next, adopted: false });
    expect(provider.calls.purchase).toBe(2);
    expect(provider.ownedNumbers()).toEqual([next]);
    expect(store.live(STUDIO)).toMatchObject({ status: "awaiting_verification", claimedPhoneNumber: next, phoneNumber: next });
    expect(store.rows.filter((r) => r.status !== "released")).toHaveLength(1);
  });

  it("a number gone at the check after the claim releases the claim, so the next pick works without a purchase attempt for the first", async () => {
    const [taken, next] = await twoCandidates();
    const live = provider.isNumberAvailable.bind(provider);
    let checks = 0;
    vi.spyOn(provider, "isNumberAvailable").mockImplementation(async (input) => {
      checks += 1;
      return checks === 2 ? { ok: true, available: false } : live(input);
    });

    expect(await select(taken)).toEqual({ ok: false, result: "refused", reason: "number_taken" });
    expect(checks).toBe(2);
    expect(provider.calls.purchase).toBe(0);
    expect(store.live(STUDIO)).toBeUndefined();
    expect(store.rows[0]).toMatchObject({ status: "released", claimedPhoneNumber: taken, phoneNumberSid: null });

    expect(await select(next)).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: next });
    expect(provider.ownedNumbers()).toEqual([next]);
  });

  it("an ambiguous purchase failure keeps the claim, and the retry finds and keeps the number it bought without buying again", async () => {
    const [chosen, other] = await twoCandidates();
    provider.script.purchaseThenLoseResponse = true;

    const first = await select(chosen);
    expect(first).toMatchObject({ ok: false, result: "failed", reason: "provider_timeout", mayOwnUnfinalizedResources: true });
    expect(store.releaseCalls).toEqual([]);
    const kept = store.live(STUDIO)!;
    expect(kept).toMatchObject({ status: "error", claimedPhoneNumber: chosen });

    expect(await select(other)).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });

    provider.script.purchaseThenLoseResponse = false;
    const retry = await select(chosen);
    expect(retry).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: chosen, adopted: true });
    expect(provider.calls.purchase).toBe(1);
    expect(provider.ownedNumbers()).toEqual([chosen]);
    expect(store.live(STUDIO)).toMatchObject({ id: kept.id, claimKey: kept.claimKey, status: "awaiting_verification" });
    expect(store.releaseCalls).toEqual([]);
  });

  it("a 5xx on the purchase keeps the claim too: no release is asked for and the same number is retried", async () => {
    const [chosen] = await twoCandidates();
    provider.script.purchaseFails = "provider_unavailable";

    expect(await select(chosen)).toMatchObject({ ok: false, result: "failed", reason: "provider_unavailable" });
    expect(store.releaseCalls).toEqual([]);
    expect(store.live(STUDIO)).toMatchObject({ status: "error", claimedPhoneNumber: chosen });

    provider.script.purchaseFails = undefined;
    expect(await select(chosen)).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: chosen });
    expect(provider.ownedNumbers()).toEqual([chosen]);
  });
});

describe("pending or rejected means email only: email sending never reads the SMS sender", () => {
  it("no email sender imports anything from lib/sms", () => {
    const files = readdirSync("lib/email").filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) expect(readFileSync(`lib/email/${f}`, "utf8"), f).not.toMatch(/from ["'](@\/lib\/sms|\.\.\/sms)/);
  });
});

function pickerWebhookUrlsFor(): { inbound: string; status: string } {
  const urls = pickerWebhookUrls(ENV);
  if (!urls) throw new Error("webhook base missing in ENV");
  return urls;
}
