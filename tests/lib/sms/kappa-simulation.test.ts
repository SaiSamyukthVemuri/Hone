import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { simulatedWebhookRequest, simulateTexts, textSimulationActive, syntheticWebhookAccounts } from "@/lib/sms/kappa-simulation";
import { recordSimulatedReview } from "@/lib/sms/kappa-carrier-review";
import { webhookAccount } from "@/lib/sms/twilio-account";
import { outboundSmsFence, sendSmsSafely, validateTwilioFormRequest } from "@/lib/sms/twilio";

vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn() }));
const SENDER = "+18445550142";
const text = (from: string | null = SENDER) => sendSmsSafely({
  to: "+14165550123", account: "us", body: "See you tomorrow", messagingServiceSid: "MG" + "a".repeat(32), from, destinations: new Set(["CA", "US"] as const),
});
const network = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", network);
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC" + "0".repeat(32));
  vi.stubEnv("TWILIO_AUTH_TOKEN", "real-looking-token");
});
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("a simulated text", () => {
  it("is captured, never sent, and only inside an explicit simulation", async () => {
    const run = await simulateTexts("accepts", () => text());
    expect(run.outcome).toMatchObject({ ok: true, messageSid: expect.stringMatching(/^SM[0-9a-f]{32}$/) });
    expect(run.texts).toEqual([expect.objectContaining({ account: "us", from: SENDER, to: "+14165550123", body: "See you tomorrow" })]);
    expect(await text()).toMatchObject({ ok: false, error: "sms_fenced_non_production", attempt: "none" });
    expect(outboundSmsFence()).toEqual({ allowed: false, reason: "non_production_deployment" });
  });

  it("an unreachable carrier leaves a retryable refusal, not a sent text", async () => {
    const run = await simulateTexts("unreachable", () => text());
    expect(run).toEqual({ outcome: { ok: false, error: "twilio_unreachable", retryable: true, attempt: "refused" }, texts: [] });
  });

  it.each(["+14165871234", "+18445540142", null])("a sender that is not a synthetic 555 number stays fenced (%s)", async (from) => {
    const run = await simulateTexts("accepts", () => text(from));
    expect(run.outcome).toMatchObject({ ok: false, error: "sms_fenced_non_production" });
    expect(run.texts).toEqual([]);
  });

  it("does not exist without the Kappa build flag", async () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    await expect(simulateTexts("accepts", () => text())).rejects.toThrow("synthetic Kappa only");
    expect(textSimulationActive()).toBe(false);
  });

  it("a simulation that loses the flag midway falls back to the fence", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const run = await simulateTexts("accepts", async () => {
      vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
      return text();
    });
    expect(run.outcome).toMatchObject({ ok: false, error: "sms_fenced_non_production" });
  });
});

describe("a simulated webhook", () => {
  const message = { From: "+14165550123", To: SENDER, Body: "STOP", MessageSid: "SM" + "1".repeat(32) };
  it("carries a valid signature under this process's key and not under any configured token", async () => {
    vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", "https://kappa.example.test/");
    const req = simulatedWebhookRequest("us", "/api/twilio/inbound-sms", message);
    const { accountSid, authToken } = syntheticWebhookAccounts()!.us;
    const form = { ...message, AccountSid: accountSid };
    const signature = req.headers.get("x-twilio-signature")!;
    expect(req.url).toBe("https://kappa.example.test/api/twilio/inbound-sms");
    expect(Object.fromEntries(new URLSearchParams(await req.text()))).toEqual(form);
    expect(validateTwilioFormRequest({ authToken, signature, url: req.url, formParams: form })).toBe(true);
    expect(validateTwilioFormRequest({ authToken: "real-looking-token", signature, url: req.url, formParams: form })).toBe(false);
    expect(validateTwilioFormRequest({ authToken, signature, url: req.url, formParams: { ...form, Body: "START" } })).toBe(false);
    expect(validateTwilioFormRequest({ authToken: syntheticWebhookAccounts()!.ca.authToken, signature, url: req.url, formParams: form })).toBe(false);
    expect(webhookAccount(accountSid)).toEqual({ account: "us", authToken });
    expect(webhookAccount(syntheticWebhookAccounts()!.ca.accountSid).account).toBe("ca");
  });

  it("outside Kappa the routes use the configured token, and nothing can be signed here", () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    expect(syntheticWebhookAccounts()).toBeNull();
    expect(webhookAccount(undefined)).toEqual({ account: "ca", authToken: "real-looking-token" });
    vi.stubEnv("TWILIO_AUTH_TOKEN", undefined);
    expect(webhookAccount(undefined)).toEqual({ account: "ca", authToken: null });
    expect(() => simulatedWebhookRequest("ca", "/api/twilio/inbound-sms", message)).toThrow("synthetic Kappa only");
  });
});

describe("a simulated carrier answer", () => {
  const STUDIO = "11111111-1111-4111-8111-111111111111";
  const admin = (sender: { status: string; phone_number: string }, registrations: unknown[] = []) => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    return {
      calls,
      client: {
        rpc: async (fn: string, args: Record<string, unknown>) => {
          calls.push([fn, args]);
          if (fn === "get_live_studio_sms_sender_registration_state") {
            return { data: { senders: [{ id: "s1", messaging_service_sid: "MG" + "a".repeat(32), ...sender }], campaign_bindings: [], registrations }, error: null };
          }
          if (fn === "activate_verified_studio_sms_sender") return { data: "activated", error: null };
          return { data: [{ result: "recorded" }], error: null };
        },
      } as never,
    };
  };
  const answer = (a: ReturnType<typeof admin>, review: "Pending" | "Needs changes" | "Approved", senderPhone: string | null = SENDER) =>
    recordSimulatedReview({ admin: a.client, studioId: STUDIO, senderPhone, form: "number", review });

  it("approval is recorded and activates a waiting toll-free number through the live path", async () => {
    const a = admin({ status: "awaiting_verification", phone_number: SENDER });
    expect(await answer(a, "Approved")).toBe(true);
    expect(a.calls.map(([fn]) => fn)).toEqual([
      "get_live_studio_sms_sender_registration_state", "record_studio_sms_sender_registration", "activate_verified_studio_sms_sender",
      "resolve_approved_studio_sms_sender",
    ]);
    expect(a.calls[1][1]).toMatchObject({ p_studio_id: STUDIO, p_status: "approved", p_expected_phone: SENDER });
  });

  it.each([["Pending", "pending"], ["Needs changes", "requires_information"]] as const)("%s is recorded and activates nothing", async (review, status) => {
    const a = admin({ status: "awaiting_verification", phone_number: SENDER });
    expect(await answer(a, review)).toBe(true);
    expect(a.calls[1][1]).toMatchObject({ p_status: status });
    expect(a.calls.map(([fn]) => fn)).not.toContain("activate_verified_studio_sms_sender");
  });

  it("a Canadian local number is approved through its campaign record", async () => {
    const a = admin({ status: "active", phone_number: "+14165550142" });
    expect(await answer(a, "Approved", "+14165550142")).toBe(true);
    expect(a.calls[1]).toEqual(["record_studio_sms_campaign_binding", expect.objectContaining({ p_campaign_status: "verified" })]);
  });

  it("writes nothing outside Kappa or for a number that is not synthetic", async () => {
    const a = admin({ status: "awaiting_verification", phone_number: "+18445540142" });
    expect(await answer(a, "Approved", "+18445540142")).toBe(false);
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    expect(await answer(a, "Approved")).toBe(false);
    expect(a.calls).toEqual([]);
  });
});
