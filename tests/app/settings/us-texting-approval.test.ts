import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PICKER_IDLE } from "@/lib/sms/sender-picker-copy";
import { SETUP_CONSENT } from "@/lib/sms/setup-consent";
import { setupAgreement } from "@/app/(app)/settings/integrations/text-messaging/setup-agreement";
import { CA_STUDIO_ACCOUNT, HONE_OPEN_ENV, US_STUDIO_ACCOUNT } from "../../fixtures/twilio-accounts";

const m = vi.hoisted(() => ({
  actor: vi.fn(), jurisdiction: vi.fn(), sender: vi.fn(), rpc: vi.fn(), limit: vi.fn(),
  account: vi.fn(), setup: vi.fn(), reader: vi.fn(), sync: vi.fn(), search: vi.fn(),
  profile: vi.fn(), record: vi.fn(), filing: vi.fn(), fund: vi.fn(),
}));

vi.unmock("@/lib/sms/studio-allowlist");
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: m.rpc }) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: m.jurisdiction }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: m.limit }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: async () => "US" }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: m.sender }));
vi.mock("@/lib/sms/studio-twilio", () => ({
  accountForSetup: m.setup, studioTwilioAccount: m.account, studioStatusReader: m.reader,
}));
vi.mock("@/lib/sms/campaign-binding-sync", () => ({ syncStudioCampaignBinding: m.sync, tellHone: vi.fn() }));
vi.mock("@/lib/sms/customer-profile", async (load) => ({
  ...(await load<object>()), createCustomerProfileStore: () => ({ read: m.profile, record: m.record }),
}));

type Check = () => Promise<boolean>;
type FilingCheck = (stage: "filing" | "correction") => Promise<boolean>;
vi.mock("@/lib/sms/provider", () => ({
  twilioProvisioningProvider: (account: unknown, allowed: Check) => ({
    searchAvailableNumbers: async (request: unknown) =>
      await allowed() ? m.search(account, request) : { ok: false, code: "provider_not_configured" },
  }),
  twilioTollfreeInquiryStarter: (account: unknown, allowed: FilingCheck) => ({
    startTollfreeInquiry: async (request: { businessType: string | null }) =>
      await allowed(request.businessType === null ? "correction" : "filing") ? m.filing(account, request) : { ok: false },
  }),
  twilioCustomerProfileProvider: (account: unknown, allowed: Check) => ({
    startCustomerProfileInquiry: async (request: unknown) => await allowed() ? m.filing(account, request) : { ok: false },
  }),
}));

const actions = await import("@/app/(app)/settings/integrations/text-messaging/actions");
const studioId = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const phone = "+18445550123";
const sender = { id: "sender", status: "awaiting_verification", phone_number: phone };
const actor = (role: string) => ({
  practitioner: { role, active: true, studio_id: studioId, user_id: owner }, studio: { id: studioId, created_at: "2001-01-01", name: "Synthetic" },
});
const search = (fields: Record<string, string> = {}) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ country: "US", ...fields })) form.set(k, v);
  return actions.searchSenderNumbersAction(PICKER_IDLE, form);
};
const selectionForm = () => {
  const selection = new FormData();
  selection.set("country", "US");
  selection.set("phoneNumber", phone);
  selection.set("consentVersion", SETUP_CONSENT.toll_free.version);
  selection.set("setupAgreement", setupAgreement(studioId, owner, "toll_free"));
  selection.set("consentClientsOptIn", "yes");
  selection.set("consentTestText", "yes");
  return selection;
};
const tollFree = () => actions.startTollFreeVerificationAction("sole_proprietor");
const business = actions.startCustomerProfileAction;
const registration = (correction = false) => ({
  data: {
    senders: [sender],
    registrations: correction ? [{
      sender_id: sender.id, phone_number: phone, kind: "toll_free_verification", status: "requires_information",
      provider_reference: "HH" + "1".repeat(32),
      missing_information: "Carrier codes: 30498. Correct by " + new Date(Date.now() + 3 * 86400000).toISOString() + ".",
    }] : [],
  },
  error: null,
});
const rpc = (correction = false) => async (name: string, args: Record<string, string>) => {
  if (name === "us_texting_entitlement") return { data: m.fund(args.p_stage), error: null };
  if (name === "get_live_studio_sms_sender_registration_state") return registration(correction);
  throw new Error("Unexpected RPC " + name);
};

beforeEach(() => {
  for (const mock of Object.values(m)) mock.mockReset();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("No external requests")));
  for (const [key, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(key, value);
  vi.stubEnv("HONE_SMS_PROVISIONING_FAKE", undefined);
  vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", "33333333-3333-4333-8333-333333333333");
  vi.stubEnv("TWILIO_HONE_PRIMARY_PROFILE_SID", "BU" + "a".repeat(32));
  vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "texting-verifications@hone.test");
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", "https://synthetic.example");
  m.actor.mockResolvedValue(actor("owner"));
  m.jurisdiction.mockResolvedValue({ ok: true, jurisdiction: { country: "US" } });
  m.sender.mockResolvedValue({ ok: true, sender });
  m.fund.mockReturnValue("sponsored");
  m.rpc.mockImplementation(rpc());
  m.reader.mockResolvedValue({ account: US_STUDIO_ACCOUNT, provider: {} });
  m.account.mockResolvedValue(US_STUDIO_ACCOUNT);
  m.setup.mockResolvedValue({ ok: true, account: US_STUDIO_ACCOUNT });
  m.sync.mockResolvedValue({ result: "recorded" });
  m.limit.mockResolvedValue({ allowed: true });
  m.profile.mockResolvedValue(null);
  m.record.mockResolvedValue("recorded");
  m.filing.mockResolvedValue({ ok: true, session: { inquiryId: "synthetic", sessionToken: "fixture", customerId: "synthetic-profile" } });
  m.search.mockResolvedValue({ ok: true, candidates: [] });
});

afterEach(() => {
  const network = globalThis.fetch;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(network).not.toHaveBeenCalled();
});

describe("managed US owner actions", () => {
  it("denies nonowners before any eligibility read or preparation", async () => {
    m.actor.mockResolvedValue(actor("practitioner"));
    for (const action of [() => search(), tollFree, business]) expect((await action()).ok).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.filing).not.toHaveBeenCalled();
  });

  it("leaves all provider work off when the owner opens Settings with both switches off", async () => {
    vi.stubEnv("TWILIO_HONE_REGISTRATION_ENABLED", "false");
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "false");
    expect(await actions.checkCarrierAnswerAction()).toEqual({ ok: false });
    expect((await search()).ok).toBe(false);
    expect((await tollFree()).ok).toBe(false);
    expect((await business()).ok).toBe(false);
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.reader).not.toHaveBeenCalled();
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.filing).not.toHaveBeenCalled();
  });

  it.each(["not_owner", "out_of_scope", "paused", "billing_review", "sponsor_revoked", null])(
    "refuses %s even when the studio is on the old list", async (decision) => {
      vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", studioId);
      m.fund.mockReturnValue(decision);
      for (const action of [() => search(), tollFree, business]) expect((await action()).ok).toBe(false);
      expect(m.setup).not.toHaveBeenCalled();
      expect(m.filing).not.toHaveBeenCalled();
    },
  );

  it("validates the country, area, page and rate limit before preparing an account", async () => {
    const invalid: Record<string, string>[] = [{ country: "CA" }, { areaCode: "415" }, { page: "-1" }];
    for (const fields of invalid) expect((await search(fields)).ok).toBe(false);
    expect(m.limit).not.toHaveBeenCalled();
    m.limit.mockResolvedValue({ allowed: false });
    expect((await search()).ok).toBe(false);
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.search).not.toHaveBeenCalled();
  });

  it.each(["paid", "sponsored"])("checks %s again before searching and uses a single rate slot", async (plan) => {
    m.sender.mockResolvedValue({ ok: true, sender: null });
    m.fund.mockReturnValue(plan);
    expect((await search()).ok).toBe(true);
    expect(m.limit).toHaveBeenCalledTimes(1);
    expect(m.setup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      studioId, managed: expect.objectContaining({ ownerUserId: owner, search: true }),
    }));
    expect(m.search).toHaveBeenCalledExactlyOnceWith(US_STUDIO_ACCOUNT, expect.objectContaining({ numberType: "toll_free" }));
    expect(m.rpc.mock.calls).toEqual(Array(2).fill(["us_texting_entitlement", {
      p_studio_id: studioId, p_stage: "setup", p_owner_user_id: owner,
    }]));
  });

  it("cannot use a managed setup handle to connect an arbitrary number or send a verification code", async () => {
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", studioId);
    expect((await actions.connectSenderNumberAction(PICKER_IDLE, new FormData())).ok).toBe(false);
    expect((await actions.connectSenderNumberAction(PICKER_IDLE, selectionForm())).ok).toBe(false);
    expect((await actions.sendTestNumberCodeAction(phone)).ok).toBe(false);
    expect(m.setup).not.toHaveBeenCalled();
  });

  it.each(["paid", "sponsored"])("requires the agreement shown at this %s studio before any provider preparation", async plan => {
    m.fund.mockReturnValue(plan);
    m.sender.mockResolvedValue({ ok: true, sender: null });
    const selection = selectionForm();
    selection.set("setupAgreement", setupAgreement("different-studio", owner, "toll_free"));
    expect(await actions.selectSenderNumberAction(PICKER_IDLE, selection)).toMatchObject({
      ok: false, message: expect.stringContaining("Reload"),
    });
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.limit).not.toHaveBeenCalled();
    expect(m.record).not.toHaveBeenCalled();
  });

  it.each(["paid", "sponsored"])("an old %s form cannot change the confirmed name or HELP contact after setup starts", async plan => {
    m.fund.mockReturnValue(plan);
    const stale = selectionForm();
    stale.set("smsDisplayName", "Former Studio");
    stale.set("helpContact", "earlier@harness.local");
    expect(stale.has("textKindsShown")).toBe(false);
    for (const status of ["selecting", "provisioning", "awaiting_verification", "active", "suspended", "error", "releasing"]) {
      m.sender.mockResolvedValue({ ok: true, sender: { ...sender, status } });
      expect(await actions.selectSenderNumberAction(PICKER_IDLE, stale), status).toMatchObject({
        ok: false, message: expect.stringContaining("Reload"),
      });
    }
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.limit).not.toHaveBeenCalled();
    expect(m.rpc.mock.calls.map(([name]) => name)).toEqual(Array(7).fill("us_texting_entitlement"));
  });

  it.each(["paid", "sponsored"])("requires a studio rate decision for each live %s request before provider work", async (plan) => {
    m.fund.mockReturnValue(plan);
    m.limit.mockResolvedValue({ allowed: false, retryAfterSeconds: 60 });
    const selection = selectionForm();
    const cases = [
      [() => search(), "sms_number_refresh"],
      [() => {
        m.sender.mockResolvedValueOnce({ ok: true, sender: null });
        return actions.selectSenderNumberAction(PICKER_IDLE, selection);
      }, "sms_number_submit"],
      [tollFree, "sms_number_refresh"],
      [business, "sms_number_submit"],
      [actions.checkCarrierAnswerAction, "sms_answer_check"],
      [actions.refreshTollFreeVerificationAction, "sms_number_refresh"],
      [actions.refreshCustomerProfileAction, "sms_number_refresh"],
    ] as const;
    for (const [run, routeClass] of cases) {
      m.limit.mockClear();
      expect((await run()).ok).toBe(false);
      expect(m.limit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ routeClass, token: studioId, managedSms: true }));
    }
    expect(m.search).not.toHaveBeenCalled();
    expect(m.filing).not.toHaveBeenCalled();
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.record).not.toHaveBeenCalled();
  });

  it("keeps the existing answer-check behavior for a confirmed legacy studio", async () => {
    m.fund.mockReturnValue("legacy");
    m.limit.mockResolvedValue({ allowed: false });
    expect((await actions.checkCarrierAnswerAction()).ok).toBe(false);
    expect(m.limit).toHaveBeenCalledExactlyOnceWith({ routeClass: "sms_answer_check", token: studioId, headers: expect.any(Headers) });
    expect(m.sync).not.toHaveBeenCalled();
  });

  it("never substitutes another account or the legacy route after an account lookup failed", async () => {
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", studioId);
    m.setup.mockResolvedValue({ ok: false, reason: "unavailable" });
    m.account.mockResolvedValue(null);
    m.reader.mockResolvedValue(null);
    for (const run of [() => search(), tollFree, business, actions.checkCarrierAnswerAction,
      actions.refreshTollFreeVerificationAction, actions.refreshCustomerProfileAction]) expect((await run()).ok).toBe(false);
    expect(m.setup).toHaveBeenCalledTimes(1);
    expect(m.search).not.toHaveBeenCalled();
    expect(m.filing).not.toHaveBeenCalled();
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.record).not.toHaveBeenCalled();
  });

  it("does not search if approval changes while the account is being prepared", async () => {
    m.fund.mockReturnValueOnce("paid").mockReturnValue("paused");
    expect((await search()).ok).toBe(false);
    expect(m.setup).toHaveBeenCalledTimes(1);
    expect(m.search).not.toHaveBeenCalled();
  });

  it("does not mix one studio's number with a different status account", async () => {
    m.reader.mockResolvedValue({ account: CA_STUDIO_ACCOUNT, provider: {} });
    expect((await tollFree()).ok).toBe(false);
    expect(m.sync).not.toHaveBeenCalled();
    expect(m.filing).not.toHaveBeenCalled();
  });

  it("a business draft still requires permission for the first filing", async () => {
    m.profile.mockResolvedValue({ status: "draft", customerId: "draft-profile" });
    m.fund.mockImplementation((stage: string) => stage === "correction" ? "paid" : "paused");
    expect((await business()).ok).toBe(false);
    expect(m.fund.mock.calls).toEqual([["correction"], ["filing"]]);
    expect(m.filing).not.toHaveBeenCalled();
  });

  describe.each([{ kind: "number", open: tollFree }, { kind: "profile", open: business }])("$kind filing", ({ open }) => {
    it("rechecks the first-filing permission at the last handoff", async () => {
      expect((await open()).ok).toBe(true);
      expect(m.fund.mock.calls).toEqual([["correction"], ["filing"], ["filing"]]);
      expect(m.filing).toHaveBeenCalledExactlyOnceWith(US_STUDIO_ACCOUNT, expect.anything());
    });

    it("a genuine rejection may use the correction route when first filings are held", async () => {
      m.profile.mockResolvedValue({ status: "rejected", customerId: "existing-profile" });
      m.rpc.mockImplementation(rpc(true));
      m.fund.mockImplementation((stage: string) => stage === "correction" ? "sponsored" : "paused");
      expect((await open()).ok).toBe(true);
      expect(m.fund.mock.calls).toEqual([["correction"], ["correction"], ["correction"]]);
      expect(m.filing).toHaveBeenCalledExactlyOnceWith(US_STUDIO_ACCOUNT, expect.anything());
      expect(m.record).not.toHaveBeenCalled();
    });

    it("cannot transfer a filing to another account during a handoff", async () => {
      m.account.mockResolvedValueOnce(US_STUDIO_ACCOUNT).mockResolvedValue(CA_STUDIO_ACCOUNT);
      expect((await open()).ok).toBe(false);
      expect(m.filing).not.toHaveBeenCalled();
      expect(m.record).not.toHaveBeenCalled();
    });

    it("denies revocation after initial permission, before a provider session opens", async () => {
      m.fund.mockReturnValueOnce("paid").mockReturnValueOnce("paid").mockReturnValue("sponsor_revoked");
      expect((await open()).ok).toBe(false);
      expect(m.filing).not.toHaveBeenCalled();
      expect(m.record).not.toHaveBeenCalled();
    });
  });
});
