import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createOwnerConsentRecorder, type OwnerConsentRecord } from "@/lib/sms/owner-consent";
import { recordedConsent } from "@/lib/sms/setup-consent";
import { madeUpTwilio } from "@/tests/lib/sms/helpers/made-up-twilio";
import { CA_SUB_SID, HONE_OPEN_ENV, LEGACY, LEGACY_ENV, US_STUDIO_ACCOUNT, US_SUB_SID } from "../../fixtures/twilio-accounts";
vi.unmock("@/lib/sms/sender-account-read");
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
const alerts = vi.hoisted(() => [] as Array<{ event: string; studioId?: string | null; safeDetails?: unknown }>);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: { event: string }) => void alerts.push(a), claimOpsAlertOnce: async () => "claimed" }));

const SHARED_STUDIO = "11111111-1111-4111-8111-111111111111";
const AMERICAN = "22222222-2222-4222-8222-222222222222";
const SHARED = "+16045550100";
const TOLL_FREE = "+18445550123";
const SERVICE = `MG${"7".repeat(32)}`;
type Stored = "own" | "suspended" | "legacy" | "another_studio" | "unknown" | "absent" | "no_sender" | "broken";

let stored: Stored;
let countries: Record<string, "CA" | "US">;
let rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
let twilio: ReturnType<typeof madeUpTwilio>;
let modules: typeof import("@/lib/sms/sender-account");
let sender: typeof import("@/lib/sms/studio-sender");

function storedAnswer() {
  if (stored === "absent") return { data: null, error: { code: "PGRST202", message: "Could not find the function public.studio_sms_sender_account(p_phone_number, p_studio_id) in the schema cache", hint: null } };
  if (stored === "broken") return { data: null, error: { code: "08006", message: "connection lost" } };
  if (stored === "no_sender") return { data: [], error: null };
  const legacy = stored === "legacy";
  const hone = stored !== "unknown" && !legacy;
  return {
    data: [{
      studio_id: AMERICAN,
      account_owner: legacy ? "legacy" : hone ? "hone" : null,
      account_sid: hone ? (stored === "another_studio" ? CA_SUB_SID : US_SUB_SID) : null,
      account_country: "US",
      account_state: hone ? (stored === "suspended" ? "suspended" : "active") : null,
    }],
    error: null,
  };
}
const admin = {
  from: () => {
    let id = "";
    const q = { select: () => q, eq: (_c: string, v: string) => ((id = v), q), maybeSingle: async () => ({ data: countries[id] ? { payment_country: countries[id], payment_currency: countries[id] === "US" ? "usd" : "cad" } : null, error: null }) };
    return q;
  },
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    rpcs.push({ fn, args });
    const ok = (data: unknown) => ({ data, error: null });
    switch (fn) {
      case "studio_sms_sender_account": return storedAnswer();
      case "resolve_approved_studio_sms_sender": return ok(args.p_studio_id === AMERICAN ? [{ messaging_service_sid: SERVICE, phone_number: TOLL_FREE }] : []);
      case "studio_sms_pause_state": return ok({ paused: false });
      case "sms_legacy_stop_sender": return ok({ sender: null });
      case "studio_sms_shared_fallback_refused": return ok(false);
      case "shared_texting_state": return ok([{ state: "off", by_itself: true }]);
      case "claim_confirmed_studio_sms_sender": return ok([{ result: "claimed", sender_id: "s-1", claim_key: "k-1", sender_status: "provisioning", lease_generation: 3 }]);
      case "fail_studio_sms_provisioning": return ok("failed");
      case "get_live_studio_sms_sender_registration_state": return ok({ senders: [{ id: "s-1", status: "active", phone_number: TOLL_FREE, messaging_service_sid: SERVICE }], registrations: [], campaign_bindings: [] });
      default: return ok([{ result: "recorded" }]);
    }
  },
} as unknown as SupabaseClient;
const asked = (fn: string) => rpcs.filter((r) => r.fn === fn);

beforeEach(async () => {
  vi.resetModules();
  alerts.length = 0;
  rpcs = [];
  stored = "own";
  countries = { [SHARED_STUDIO]: "CA", [AMERICAN]: "US" };
  twilio = madeUpTwilio({ legacy: [SHARED], us: [TOLL_FREE] });
  vi.stubGlobal("fetch", twilio.fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const [name, value] of Object.entries({ ...LEGACY_ENV, ...HONE_OPEN_ENV, TWILIO_FROM_NUMBER: SHARED, HONE_SMS_STUDIO_ALLOWLIST: SHARED_STUDIO, VERCEL_ENV: "production" })) vi.stubEnv(name, value);
  modules = await import("@/lib/sms/sender-account");
  sender = await import("@/lib/sms/studio-sender");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// What each stored answer means for a step about to use this studio's subaccount.
const MEANING: Array<[Stored, string]> = [
  ["own", "same"],
  ["another_studio", "different"],
  ["legacy", "different"],
  ["unknown", "different"],
  ["broken", "unreadable"],
  ["absent", "not_applied"],
];

describe("the account stored on the sender against the one about to be used", () => {
  it.each(MEANING)("stored %s reads as %s", async (value, check) => {
    stored = value;
    expect(await modules.checkSenderAccount(admin, US_STUDIO_ACCOUNT, { studioId: AMERICAN })).toBe(check);
  });
  it("a difference tells Hone once per studio, without a number or an account", async () => {
    stored = "legacy";
    await modules.checkSenderAccount(admin, US_STUDIO_ACCOUNT, { studioId: AMERICAN, phoneNumber: TOLL_FREE });
    await modules.checkSenderAccount(admin, US_STUDIO_ACCOUNT, { studioId: AMERICAN, phoneNumber: TOLL_FREE });
    expect(alerts).toEqual([expect.objectContaining({ event: "sms_sender_account_mismatch", studioId: AMERICAN, safeDetails: { using: "hone", stored: "legacy" } })]);
    expect(JSON.stringify(alerts)).not.toMatch(new RegExp(`${TOLL_FREE.slice(1)}|AC[0-9a-f]{32}`));
  });
  it("an owner nobody recorded tells Hone once per studio", async () => {
    stored = "unknown";
    for (let i = 0; i < 2; i += 1) expect(await modules.senderAccountFor(admin, { studioId: AMERICAN })).toEqual({ ok: false, reason: "not_known" });
    expect(alerts.map((a) => a.event)).toEqual(["sms_sender_account_unknown"]);
  });
});

describe("sending from a studio's own number", () => {
  it.each([
    ["own", { ok: true, source: "studio", account: US_STUDIO_ACCOUNT }],
    ["legacy", { ok: true, source: "studio", account: LEGACY }],
    ["suspended", { ok: false, reason: "no_active_sender", sendingClosed: true }],
    ["unknown", { ok: false, reason: "read_failed" }],
    ["no_sender", { ok: false, reason: "read_failed" }],
    ["broken", { ok: false, reason: "read_failed" }],
    ["absent", { ok: false, reason: "read_failed" }],
  ] as const)("stored %s", async (value, answer) => {
    stored = value;
    expect(await sender.resolveStudioSmsSender(admin, AMERICAN)).toMatchObject(answer);
  });
  it("the country never picks the account: a Canadian and a US studio both text from what is stored", async () => {
    for (const country of ["CA", "US"] as const) {
      countries[AMERICAN] = country;
      expect(await sender.resolveStudioSmsSender(admin, AMERICAN)).toMatchObject({ ok: true, account: US_STUDIO_ACCOUNT });
    }
  });
  it("the studio on the shared number texts from the older account whatever that read does, because it is never asked", async () => {
    for (const value of ["own", "legacy", "unknown", "broken", "absent"] as const) {
      stored = value;
      expect(await sender.resolveStudioSmsSender(admin, SHARED_STUDIO)).toMatchObject({ ok: true, source: "shared", account: LEGACY, senderE164: SHARED });
    }
    expect(asked("studio_sms_sender_account")).toEqual([]);
  });
});

describe("whom the older account's code texts serve", () => {
  it.each([
    ["the studio on the shared number", SHARED_STUDIO, "no_sender", true],
    ["a Canadian studio with a number bought there", AMERICAN, "legacy", true],
    ["a new Canadian studio with its own subaccount", AMERICAN, "own", false],
    ["a new Canadian studio with no number yet", AMERICAN, "no_sender", false],
    ["an owner nobody recorded", AMERICAN, "unknown", false],
    ["an unreadable answer", AMERICAN, "broken", false],
  ] as const)("%s: %#", async (_name, studioId, value, serves) => {
    stored = value;
    countries[AMERICAN] = "CA";
    expect(await sender.legacyAccountServes(admin, studioId)).toBe(serves);
  });
  it("a US studio never", async () => {
    stored = "legacy";
    expect(await sender.legacyAccountServes(admin, AMERICAN)).toBe(false);
  });
});

describe("reading Twilio's answers (the daily job and the owner's check)", () => {
  it.each(MEANING)("stored %s (%s)", async (value, check) => {
    stored = value;
    const { syncStudioCampaignBinding } = await import("@/lib/sms/campaign-binding-sync");
    const { FakeSmsProvisioningProvider } = await import("@/lib/sms/provider/fake-provider");
    const provider = new FakeSmsProvisioningProvider({});
    const read = vi.spyOn(provider, "readTollfreeVerification");
    const out = await syncStudioCampaignBinding({ admin, provider, account: US_STUDIO_ACCOUNT, studioId: AMERICAN });
    expect(read).toHaveBeenCalledTimes(check === "same" ? 1 : 0);
    if (check !== "same") expect(out).toEqual({ result: "failed", reason: "state_read_failed" });
  });
});

describe("buying or connecting a number", () => {
  const shown = recordedConsent("toll_free");
  const owner: OwnerConsentRecord = {
    studioId: AMERICAN, ownerUserId: "owner", version: shown.version,
    text: { testText: shown.second, clientsOptIn: shown.clientsOptIn },
    acceptedTestText: true, acceptedClientsOptIn: true, action: "select",
    smsDisplayName: "Maple", helpContact: "help@maple.example",
  };
  const reviewed = (action: OwnerConsentRecord["action"] = "select") =>
    createOwnerConsentRecorder(admin).forClaim({ ...owner, action }, null);
  const input = async (provider: unknown, action: OwnerConsentRecord["action"]) => ({
    store: (await import("@/lib/sms/provisioning-store")).createProvisioningStore(admin, US_STUDIO_ACCOUNT, undefined, reviewed(action)),
    provider, studioId: AMERICAN, studioCreatedAt: "2026-12-23T00:00:00Z", actorUserId: "owner", country: "US", phoneNumber: TOLL_FREE,
    inboundWebhookUrl: "https://example.test/in", statusCallbackUrl: "https://example.test/status", testDestination: "", serviceLabel: "Maple", testBody: "", planForPurchase: async () => "ok" as const,
  }) as never;
  it.each(["provisionStudioSmsSender", "adoptExistingStudioSmsSender"] as const)("%s: a claim not proved to be in this subaccount is given back before Twilio is asked", async (name) => {
    const { twilioProvisioningProvider } = await import("@/lib/sms/provider/twilio-provider");
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", AMERICAN);
    const run = name === "provisionStudioSmsSender" ? (await import("@/lib/sms/provisioning")).provisionStudioSmsSender : (await import("@/lib/sms/adoption")).adoptExistingStudioSmsSender;
    for (const value of ["another_studio", "legacy", "unknown", "broken", "absent", "no_sender"] as const) {
      stored = value;
      rpcs = [];
      expect(await run(await input(twilioProvisioningProvider(US_STUDIO_ACCOUNT), name === "provisionStudioSmsSender" ? "select" : "connect"))).toEqual({ ok: false, result: "refused", reason: "not_claimable" });
      const mayTryAgain = value === "broken" || value === "absent";
      expect(asked("fail_studio_sms_provisioning").map((r) => r.args)).toEqual([{ p_studio_id: AMERICAN, p_claim_key: "k-1", p_lease_generation: 3, p_error_code: mayTryAgain ? "provider_unavailable" : "sender_account_mismatch" }]);
    }
    expect(twilio.calls).toEqual([]);
  });
  const attempt = { studioId: AMERICAN, actorUserId: "owner", country: "US", areaCode: null, phoneNumber: TOLL_FREE };
  it("cannot claim without the reviewed agreement", async () => {
    const { createProvisioningStore } = await import("@/lib/sms/provisioning-store");
    expect(await createProvisioningStore(admin, US_STUDIO_ACCOUNT).claim(attempt)).toMatchObject({ result: "invalid_input", claimKey: null });
    expect(rpcs).toEqual([]);
  });
  it.each([{ studioId: SHARED_STUDIO }, { actorUserId: "another" }])("refuses a switched claim %j", async (change) => {
    const { createProvisioningStore } = await import("@/lib/sms/provisioning-store");
    expect(await createProvisioningStore(admin, US_STUDIO_ACCOUNT, undefined, reviewed()).claim({ ...attempt, ...change }))
      .toMatchObject({ result: "invalid_input", claimKey: null });
    expect(rpcs).toEqual([]);
  });
  it.each(["missing", "transport", "empty", "duplicated", "partial"])("never falls back to two writes on %s", async (mode) => {
    const { createProvisioningStore } = await import("@/lib/sms/provisioning-store");
    const claimed = { result: "claimed", sender_id: "s-1", claim_key: "k-1", sender_status: "provisioning", lease_generation: 3 };
    const rpc = vi.fn(async () => {
      if (mode === "transport") throw new Error("offline");
      if (mode === "missing") return { error: { code: "PGRST202" }, data: null };
      return { data: mode === "empty" ? [] : mode === "partial" ? [{ ...claimed, lease_generation: null }] : [claimed, claimed], error: null };
    });
    const isolated = { rpc } as unknown as SupabaseClient;
    const revision = { id: "saved", updated_at: "2026-03-16T08:18:00.123456Z" };
    const agreement = createOwnerConsentRecorder(isolated).forClaim(owner, revision);
    const out = await createProvisioningStore(isolated, US_STUDIO_ACCOUNT, undefined, agreement).claim(attempt);
    expect(out).toMatchObject({ result: "not_claimable", claimKey: null });
    const { pickerMessage } = await import("@/lib/sms/sender-picker-copy");
    const message = pickerMessage({ ok: false, result: "refused", reason: out.result });
    expect(message).toMatch(/Reload.*check the status/);
    expect(message).not.toMatch(/nothing was|check the number/i);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("claim_confirmed_studio_sms_sender", expect.objectContaining({ p_recovery_sender_id: "saved", p_recovery_updated_at: revision.updated_at }));
    expect(rpcs).toEqual([]);
  });
  it("in this subaccount: the claim goes on", async () => {
    const { createProvisioningStore } = await import("@/lib/sms/provisioning-store");
    const claim = await createProvisioningStore(admin, US_STUDIO_ACCOUNT, undefined, reviewed()).claim({ studioId: AMERICAN, actorUserId: "owner", country: "US", areaCode: null, phoneNumber: TOLL_FREE });
    expect(claim).toMatchObject({ result: "claimed", claimKey: "k-1" });
    expect(asked("claim_confirmed_studio_sms_sender").map((r) => r.args)).toEqual([{
      p_actor_user_id: "owner", p_studio_id: AMERICAN, p_country: "US", p_requested_area_code: null,
      p_phone_number: TOLL_FREE, p_recovery_sender_id: null, p_recovery_updated_at: null, p_action: "select",
      p_consent_version: shown.version, p_text_test_text: shown.second, p_text_clients_opt_in: shown.clientsOptIn,
      p_accepted_test_text: true, p_accepted_clients_opt_in: true, p_sms_display_name: "Maple",
      p_help_contact: "help@maple.example",
    }]);
    expect(asked("record_studio_sms_sender_owner_consent")).toEqual([]);
    expect(asked("claim_studio_sms_provisioning")).toEqual([]);
    expect(asked("fail_studio_sms_provisioning")).toEqual([]);
  });
});
