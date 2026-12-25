import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { twoAccountTwilio } from "@/tests/lib/sms/helpers/two-account-twilio";
import { CA_ACCOUNT_ENV, US_OPEN_ENV } from "../../fixtures/us-twilio-account";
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
type Stored = "ca" | "us" | null | "absent" | "no_sender" | "broken";

let stored: Stored;
let countries: Record<string, "CA" | "US">;
let rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
let twilio: ReturnType<typeof twoAccountTwilio>;
let modules: typeof import("@/lib/sms/sender-account");
let sender: typeof import("@/lib/sms/studio-sender");

function storedAnswer() {
  if (stored === "absent") return { data: null, error: { code: "PGRST202", message: "Could not find the function public.studio_sms_sender_account(p_phone_number, p_studio_id) in the schema cache", hint: null } };
  if (stored === "broken") return { data: null, error: { code: "08006", message: "connection lost" } };
  return { data: stored === "no_sender" ? [] : [{ studio_id: AMERICAN, twilio_account: stored }], error: null };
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
      case "studio_sms_shared_number_state": return ok({ state: "not_requested" });
      case "claim_studio_sms_provisioning": return ok([{ result: "claimed", sender_id: "s-1", claim_key: "k-1", sender_status: "provisioning", lease_generation: 3 }]);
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
  stored = "us";
  countries = { [SHARED_STUDIO]: "CA", [AMERICAN]: "US" };
  twilio = twoAccountTwilio({ ca: [SHARED], us: [TOLL_FREE] });
  vi.stubGlobal("fetch", twilio.fetch);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const [name, value] of Object.entries({ ...CA_ACCOUNT_ENV, ...US_OPEN_ENV, TWILIO_FROM_NUMBER: SHARED, HONE_SMS_STUDIO_ALLOWLIST: SHARED_STUDIO, VERCEL_ENV: "production" })) vi.stubEnv(name, value);
  modules = await import("@/lib/sms/sender-account");
  sender = await import("@/lib/sms/studio-sender");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// What each stored answer means for a step about to use the US account.
const MEANING: Array<[Stored, string, boolean]> = [
  ["us", "same", true],
  ["ca", "different", false],
  [null, "different", false],
  ["broken", "unreadable", false],
  ["absent", "not_applied", true],
];

describe("the account stored on the sender against the one about to be used", () => {
  it.each(MEANING)("stored %s reads as %s; go on: %s", async (value, check, goesOn) => {
    stored = value;
    const got = await modules.checkSenderAccount(admin, "us", { studioId: AMERICAN });
    expect(got).toBe(check);
    expect(modules.accountAgrees(got)).toBe(goesOn);
  });
  it("a difference tells Hone once per studio, with the two accounts' names and no number", async () => {
    stored = "ca";
    await modules.checkSenderAccount(admin, "us", { studioId: AMERICAN, phoneNumber: TOLL_FREE });
    await modules.checkSenderAccount(admin, "us", { studioId: AMERICAN, phoneNumber: TOLL_FREE });
    expect(alerts).toEqual([expect.objectContaining({ event: "sms_sender_account_mismatch", studioId: AMERICAN, safeDetails: { using: "us", stored: "ca" } })]);
    expect(JSON.stringify(alerts)).not.toContain(TOLL_FREE);
  });
});

describe("sending", () => {
  it.each(MEANING)("a US studio's own number, stored %s (%s): it texts: %s", async (value, _check, goesOn) => {
    stored = value;
    const out = await sender.resolveStudioSmsSender(admin, AMERICAN);
    expect(out).toEqual(goesOn ? expect.objectContaining({ ok: true, source: "studio", account: "us", senderE164: TOLL_FREE }) : { ok: false, reason: "read_failed" });
  });
  it("the studio on the shared Canadian number texts whatever that read does, because it is never asked", async () => {
    for (const value of ["us", "ca", null, "broken", "absent"] as const) {
      stored = value;
      expect(await sender.resolveStudioSmsSender(admin, SHARED_STUDIO)).toMatchObject({ ok: true, source: "shared", account: "ca", senderE164: SHARED });
    }
    expect(asked("studio_sms_sender_account")).toEqual([]);
  });
});

describe("reading Twilio's answers (the daily job and the owner's check)", () => {
  it.each(MEANING)("stored %s (%s): Twilio is asked: %s", async (value, _check, goesOn) => {
    stored = value;
    const { syncStudioCampaignBinding } = await import("@/lib/sms/campaign-binding-sync");
    const { FakeSmsProvisioningProvider } = await import("@/lib/sms/provider/fake-provider");
    const provider = new FakeSmsProvisioningProvider({});
    const read = vi.spyOn(provider, "readTollfreeVerification");
    const out = await syncStudioCampaignBinding({ admin, provider, account: "us", studioId: AMERICAN });
    expect(read).toHaveBeenCalledTimes(goesOn ? 1 : 0);
    if (!goesOn) expect(out).toEqual({ result: "failed", reason: "state_read_failed" });
  });
});

describe("buying or connecting a number", () => {
  const input = async (provider: unknown) => ({
    store: (await import("@/lib/sms/provisioning-store")).createProvisioningStore(admin, "us"),
    provider, studioId: AMERICAN, studioCreatedAt: "2026-12-23T00:00:00Z", actorUserId: "owner", country: "US", phoneNumber: TOLL_FREE,
    inboundWebhookUrl: "https://example.test/in", statusCallbackUrl: "https://example.test/status", testDestination: "", serviceLabel: "Maple", testBody: "",
  }) as never;
  it.each(["provisionStudioSmsSender", "adoptExistingStudioSmsSender"] as const)("%s: a claim stored for another account, for none, or unreadable is given back before Twilio is asked", async (name) => {
    const { twilioProvisioningProvider } = await import("@/lib/sms/provider/twilio-provider");
    const run = name === "provisionStudioSmsSender" ? (await import("@/lib/sms/provisioning")).provisionStudioSmsSender : (await import("@/lib/sms/adoption")).adoptExistingStudioSmsSender;
    for (const value of ["ca", null, "broken", "no_sender"] as const) {
      stored = value;
      rpcs = [];
      expect(await run(await input(twilioProvisioningProvider("us")))).toEqual({ ok: false, result: "refused", reason: "not_claimable" });
      expect(asked("fail_studio_sms_provisioning").map((r) => r.args)).toEqual([{ p_studio_id: AMERICAN, p_claim_key: "k-1", p_lease_generation: 3, p_error_code: value === "broken" ? "provider_unavailable" : "sender_account_mismatch" }]);
    }
    expect(twilio.calls).toEqual([]);
  });
  it.each(["us", "absent"] as const)("stored %s: the claim goes on", async (value) => {
    stored = value;
    const { createProvisioningStore } = await import("@/lib/sms/provisioning-store");
    const claim = await createProvisioningStore(admin, "us").claim({ studioId: AMERICAN, actorUserId: "owner", country: "US", areaCode: null, phoneNumber: TOLL_FREE });
    expect(claim).toMatchObject({ result: "claimed", claimKey: "k-1" });
    expect(asked("fail_studio_sms_provisioning")).toEqual([]);
  });
});

describe("which account a studio's settings steps use", () => {
  it.each([["us", "us"], ["no_sender", "us"], ["absent", "us"], ["ca", null], [null, null], ["broken", null]] as const)("a US studio, stored %s: %s", async (value, account) => {
    stored = value;
    expect(await modules.studioTwilioAccount(admin, AMERICAN)).toBe(account);
  });
  it("no verified country: no account, whatever is stored", async () => {
    countries = {};
    expect(await modules.studioTwilioAccount(admin, AMERICAN)).toBeNull();
  });
});
