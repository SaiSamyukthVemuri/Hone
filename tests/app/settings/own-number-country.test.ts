import { beforeEach, describe, expect, it, vi } from "vitest";
import { PICKER_IDLE, type PickerResume } from "@/lib/sms/sender-picker-copy";
import { SETUP_CONSENT } from "@/lib/sms/setup-consent";
import { pathForNumber } from "@/lib/sms/texting-setup-view";
import { setupAgreement } from "@/app/(app)/settings/integrations/text-messaging/setup-agreement";
import { HONE_OPEN_ENV, US_STUDIO_ACCOUNT } from "../../fixtures/twilio-accounts";

const m = vi.hoisted(() => {
  const reached: string[] = [];
  const answers: Record<string, unknown> = {
    "provider.isNumberAvailable": { ok: true, available: true },
    "provider.searchAvailableNumbers": { ok: true, candidates: [] },
    "store.claim": { result: "not_owner" },
  };
  const recorder = (name: string) =>
    new Proxy({}, { get: (_t, key) => async () => {
      reached.push(`${name}.${String(key)}`);
      return answers[`${name}.${String(key)}`] ?? { ok: false, result: "error", reason: "provider_unavailable" };
    } });
  return { reached, recorder, identity: vi.fn(), choice: vi.fn(), country: vi.fn(), recovery: vi.fn(), sender: vi.fn(), setup: vi.fn(), told: vi.fn() };
});
// Exercise the original allowlist and purchase flow only after an explicit legacy answer.
vi.mock("@/lib/sms/us-texting-entitlement", () => ({ readUsTextingEntitlement: async () => "legacy" }));
vi.mock("@/lib/sms/text-choice", () => ({ saveTextChoice: m.choice }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: m.country }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: async () => ({ allowed: true }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.identity }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
const commands = vi.hoisted(() => vi.fn(async (fn: string, args: Record<string, unknown>) => {
  m.reached.push(fn);
  if (fn === "claim_confirmed_studio_sms_sender" && args.p_actor_user_id === "owner" && args.p_studio_id === "studio") return { data: [{ result: "not_owner" }], error: null };
  throw new Error("unexpected operation");
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: commands }) }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: m.sender }));
vi.mock("@/lib/sms/studio-twilio", () => ({ accountForSetup: m.setup, studioTwilioAccount: async () => null, studioStatusReader: async () => null }));
vi.mock("@/lib/sms/campaign-binding-sync", async (load) => ({ ...(await load<object>()), tellHone: m.told }));
vi.mock("@/lib/sms/sender-setup-recovery", () => ({ readOwnSenderRecovery: m.recovery }));
vi.mock("@/lib/sms/provider", () => ({ twilioProvisioningProvider: () => m.recorder("provider"), campaignStatusReaderFor: () => m.recorder("provider") }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
vi.mock("@/lib/sms/studio-pause", async (load) => ({ ...(await load<object>()), studioSmsPaused: async () => false }));
vi.mock("@/lib/sms/test-phone-verification", async (load) => ({
  ...(await load<object>()),
  createTestVerificationStore: () => m.recorder("codes"),
  pickerVerificationProvider: () => m.recorder("verify"),
}));

const actions = await import("@/app/(app)/settings/integrations/text-messaging/actions");
const revision = { id: "sender", updated_at: "2026-03-16T08:18:00.123456Z" };
const SERVICE = `MG${"a".repeat(32)}`;
const attempt = (phoneNumber: string, method: PickerResume["method"]): PickerResume =>
  ({ phoneNumber, method, country: "US", areaCode: null });
const setup = (phoneNumber: string, country: string, resume: PickerResume | null = null) => {
  const form = new FormData();
  const path = pathForNumber(phoneNumber);
  form.set("consentVersion", SETUP_CONSENT[path].version);
  form.set("setupAgreement", setupAgreement("studio", "owner", path, resume, revision));
  for (const [key, value] of Object.entries({
    phoneNumber, country, messagingServiceSid: SERVICE, testDestination: "+16045550101", testVerificationId: "v1",
    smsDisplayName: "Maple Studio", helpContact: "help@maple.example", consentTestText: "yes", consentClientsOptIn: "yes",
  })) form.set(key, value);
  return form;
};
const search = (country: string) => {
  const form = new FormData();
  form.set("country", country);
  return actions.searchSenderNumbersAction(PICKER_IDLE, form);
};

beforeEach(() => {
  m.reached.length = 0;
  commands.mockClear();
  m.identity.mockReset().mockResolvedValue({
    practitioner: { role: "owner", active: true, user_id: "owner", studio_id: "studio" },
    studio: { id: "studio", name: "Maple Studio" },
  });
  m.choice.mockReset().mockResolvedValue("not_open");
  m.recovery.mockReset();
  m.told.mockReset();
  m.sender.mockResolvedValue({ ok: true, sender: null });
  m.setup.mockReset().mockResolvedValue({ ok: true, account: US_STUDIO_ACCOUNT });
  for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC-test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token-test");
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", "https://twin.example.test");
  vi.stubEnv("SMS_PHONE_HASH_KEYS", JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }));
  vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "k1");
});

const LOCAL = "+16045550102";
const TOLL_FREE = "+18445550123";
const EVERY_ACTION: [string, () => Promise<{ ok: boolean; message: string | null }>][] = [
  ["search", () => search("")],
  ["search claiming the United States", () => search("US")],
  ["select a local number", () => {
    m.sender.mockResolvedValue({ ok: true, sender: { ...revision, status: "error", phone_number: LOCAL } });
    const held = attempt(LOCAL, "claimed");
    m.recovery.mockResolvedValue({ attempt: held, messagingServiceSid: null });
    return actions.selectSenderNumberAction(PICKER_IDLE, setup(LOCAL, "", held));
  }],
  ["select a toll-free number", () => actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US"))],
  ["connect", () => actions.connectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, ""))],
  ["retry a saved setup", () => {
    m.sender.mockResolvedValue({ ok: true, sender: { ...revision, status: "error", phone_number: LOCAL } });
    const held = attempt(LOCAL, "saved");
    m.recovery.mockResolvedValue({ attempt: held, messagingServiceSid: SERVICE });
    return actions.retrySavedSenderNumberAction(PICKER_IDLE, setup(LOCAL, "", held));
  }],
  ["send a mobile code", () => actions.sendTestNumberCodeAction("+16045550101")],
  ["check a mobile code", () => actions.checkTestNumberCodeAction({ verificationId: "v1", phone: "+16045550101", code: "123456" })],
];

describe("a US studio sets up its own toll-free number, and never a local one", () => {
  beforeEach(() => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "US", currency: "usd" } });
    m.setup.mockResolvedValue({ ok: true, account: US_STUDIO_ACCOUNT });
  });
  it("the list of numbers is read on the studio's own account, and without a choice nothing is asked", async () => {
    await search("US");
    expect(m.setup).toHaveBeenCalledExactlyOnceWith({ admin: { rpc: commands }, studioId: "studio", kind: "live", holdsNumber: false });
    expect(m.reached).toEqual(["provider.searchAvailableNumbers"]);
    expect(await actions.selectSenderNumberAction(PICKER_IDLE, setup("", "US"))).toMatchObject({ ok: false });
    expect(m.reached).toEqual(["provider.searchAvailableNumbers"]);
  });
  it("a local number is refused before the agreement, the claim or Twilio", async () => {
    for (const run of [actions.selectSenderNumberAction, actions.connectSenderNumberAction]) {
      expect(await run(PICKER_IDLE, setup(LOCAL, "US"))).toMatchObject({ ok: false });
    }
    expect(m.reached).toEqual([]);
  });
  it("stops a stale selection or retry if the displayed setup choices have since closed", async () => {
    for (const run of [actions.selectSenderNumberAction, actions.retrySavedSenderNumberAction]) {
      if (run === actions.retrySavedSenderNumberAction) {
        m.sender.mockResolvedValue({ ok: true, sender: { ...revision, status: "error", phone_number: TOLL_FREE } });
      }
      const held = attempt(TOLL_FREE, "saved");
      m.recovery.mockResolvedValue({ attempt: held, messagingServiceSid: SERVICE });
      const stale = setup(TOLL_FREE, "US", run === actions.retrySavedSenderNumberAction ? held : null);
      stale.set("textKindsShown", "yes");
      stale.set("send_confirmation_sms", "yes");
      expect(await run(PICKER_IDLE, stale)).toMatchObject({ ok: false, message: expect.stringContaining("Reload") });
    }
    expect(m.choice).toHaveBeenCalledTimes(2);
    expect(m.reached).toEqual([]);
  });
  it("a number that is held already is announced, so its stored account is used", async () => {
    m.sender.mockResolvedValue({ ok: true, sender: { ...revision, status: "error", phone_number: TOLL_FREE } });
    const held = attempt(TOLL_FREE, "claimed");
    m.recovery.mockResolvedValue({ attempt: held, messagingServiceSid: null });
    await actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US", held));
    expect(m.setup).toHaveBeenCalledWith(expect.objectContaining({ holdsNumber: true }));
  });
  it.each(["selecting", "provisioning", "awaiting_verification", "active", "suspended", "error", "releasing"])(
    "a fresh selection or connection cannot overwrite a sender now in %s", async status => {
      const earlier = setup(TOLL_FREE, "US");
      m.sender.mockResolvedValue({ ok: true, sender: { id: "sender", status, phone_number: TOLL_FREE } });
      for (const run of [actions.selectSenderNumberAction, actions.connectSenderNumberAction]) {
        expect(await run(PICKER_IDLE, earlier)).toMatchObject({ ok: false, message: expect.stringContaining("Reload") });
      }
      expect(m.setup).not.toHaveBeenCalled();
      expect(m.choice).not.toHaveBeenCalled();
      expect(m.reached).toEqual([]);
    },
  );
  it("a number that was given back is not held, so the studio starts on an account of its own", async () => {
    m.sender.mockResolvedValue({ ok: true, sender: { id: "sender", status: "released", phone_number: TOLL_FREE } });
    await actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US"));
    expect(m.setup).toHaveBeenCalledWith(expect.objectContaining({ holdsNumber: false }));
  });
  it("a sender that cannot be read counts as a held number, so no new account can come of it", async () => {
    m.sender.mockResolvedValue({ ok: false });
    expect(await actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US"))).toMatchObject({
      ok: false, message: expect.stringContaining("Reload"),
    });
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.reached).toEqual([]);
    await search("US");
    expect(m.setup).toHaveBeenCalledWith(expect.objectContaining({ holdsNumber: true }));
  });
  it.each(EVERY_ACTION)("%s with a stopped account: refused, nothing is touched, and Hone really is told", async (_name, run) => {
    m.setup.mockResolvedValue({ ok: false, reason: "stopped" });
    expect(await run()).toMatchObject({ ok: false, message: expect.stringContaining("Hone has been told") });
    expect(m.told).toHaveBeenCalledExactlyOnceWith("studio", { why: "account_stopped", codes: [] });
    expect(m.reached).toEqual([]);
  });
  it.each(["busy", "unavailable", "country_not_confirmed"])("an account that is %s is a wait, not a call to Hone", async (reason) => {
    m.setup.mockResolvedValue({ ok: false, reason });
    expect(await search("US")).toMatchObject({ ok: false });
    expect(m.told).not.toHaveBeenCalled();
    expect(m.reached).toEqual([]);
  });
});

describe("a Canadian studio has no number of its own to set up: it asks for Hone's shared one", () => {
  it.each(EVERY_ACTION)("%s: refused in plain words, and no account, claim, code or text comes of it", async (_name, run) => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "CA", currency: "cad" } });
    expect(await run()).toMatchObject({ ok: false, message: "Your studio can't get a number of its own yet. Nothing was set up. Your email settings stay the same." });
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.reached).toEqual([]);
  });
});

describe("a studio whose country is not confirmed or not served", () => {
  it("a country Hone does not serve makes no account", async () => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "MX", currency: "mxn" } });
    expect(await search("")).toMatchObject({ ok: false, message: expect.stringContaining("can't get a number of its own yet") });
    expect(m.setup).not.toHaveBeenCalled();
  });
  it.each(EVERY_ACTION)("%s: refused before anything is touched", async (_name, run) => {
    m.country.mockResolvedValue({ ok: false, reason: "read_failed" });
    expect(await run()).toMatchObject({ ok: false, message: expect.stringContaining("Confirm your studio's country first.") });
    expect(m.reached).toEqual([]);
    expect(m.setup).not.toHaveBeenCalled();
  });
});

describe("a US studio can", () => {
  beforeEach(() => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "US", currency: "usd" } });
  });
  it("search reaches the provider", async () => {
    await search("US");
    expect(m.reached).toEqual(["provider.searchAvailableNumbers"]);
  });
  it("select records the agreement, then claims the number", async () => {
    await actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US"));
    expect(m.reached.filter((call) => !call.startsWith("provider."))).toEqual(["claim_confirmed_studio_sms_sender"]);
    expect(commands).toHaveBeenCalledExactlyOnceWith("claim_confirmed_studio_sms_sender", expect.objectContaining({
      p_action: "select", p_phone_number: TOLL_FREE, p_actor_user_id: "owner", p_consent_version: SETUP_CONSENT.toll_free.version,
      p_sms_display_name: "Maple Studio", p_help_contact: "help@maple.example", p_recovery_sender_id: null,
      p_accepted_test_text: true, p_accepted_clients_opt_in: true,
    }));
  });
  it.each([{ id: "a different sender" }, { updated_at: "2026-03-16T08:18:00.123457Z" }, { updated_at: "" }])(
    "a newer attempt for the same number invalidates an older form before any side effect (%j)", async (change) => {
      const held = attempt(TOLL_FREE, "claimed");
      m.sender.mockResolvedValue({ ok: true, sender: { ...revision, ...change, status: "error", phone_number: null } });
      m.recovery.mockResolvedValue({ attempt: held, messagingServiceSid: null });
      expect((await actions.selectSenderNumberAction(PICKER_IDLE, setup(TOLL_FREE, "US", held))).ok).toBe(false);
      expect(m.setup).not.toHaveBeenCalled();
      expect(m.choice).not.toHaveBeenCalled();
      expect(m.reached).toEqual([]);
    });
  it("binds a recovered selection to the server's claim even when the form includes a different sender", async () => {
    const held = attempt(TOLL_FREE, "claimed");
    m.sender.mockResolvedValue({ ok: true, sender: { ...revision, status: "error", phone_number: null } });
    m.recovery.mockResolvedValue({ attempt: held, messagingServiceSid: null });
    const form = setup(TOLL_FREE, "US", held);
    form.set("senderId", "other");
    await actions.selectSenderNumberAction(PICKER_IDLE, form);
    expect(commands).toHaveBeenCalledExactlyOnceWith("claim_confirmed_studio_sms_sender", expect.objectContaining({
      p_action: "select", p_recovery_sender_id: revision.id, p_recovery_updated_at: revision.updated_at, p_phone_number: TOLL_FREE,
    }));
  });
  it("connect and a saved retry reach the claim", async () => {
    m.recovery.mockResolvedValue({ attempt: { method: "saved", country: "US", phoneNumber: TOLL_FREE, areaCode: null }, messagingServiceSid: SERVICE });
    for (const run of [actions.connectSenderNumberAction, actions.retrySavedSenderNumberAction]) {
      m.reached.length = 0;
      if (run === actions.retrySavedSenderNumberAction) {
        m.sender.mockResolvedValue({ ok: true, sender: { ...revision, status: "error", phone_number: TOLL_FREE } });
      }
      await run(PICKER_IDLE, setup(TOLL_FREE, "US", run === actions.retrySavedSenderNumberAction ? attempt(TOLL_FREE, "saved") : null));
      expect(m.reached.filter((call) => !call.startsWith("provider."))).toEqual(["claim_confirmed_studio_sms_sender"]);
      expect(commands).toHaveBeenLastCalledWith("claim_confirmed_studio_sms_sender", expect.objectContaining({
        p_action: "connect", p_phone_number: TOLL_FREE, p_recovery_sender_id: run === actions.retrySavedSenderNumberAction ? "sender" : null,
      }));
    }
  });
});

describe("the owner sees the current agreement before a number or a choice can change", () => {
  const cases = [
    ["select", actions.selectSenderNumberAction],
    ["connect", actions.connectSenderNumberAction],
    ["retry", actions.retrySavedSenderNumberAction],
    ["claimed", actions.selectSenderNumberAction],
  ] as const;

  beforeEach(() => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "US", currency: "usd" } });
  });

  it.each(cases)("%s refuses missing, stale, duplicate and wrong-path agreements before preparing an account", async (operation, run) => {
    const resume = operation === "claimed" || operation === "retry"
      ? attempt(TOLL_FREE, operation === "claimed" ? "claimed" : "saved") : null;
    if (resume) m.sender.mockResolvedValue({ ok: true, sender: { ...revision, status: "error", phone_number: TOLL_FREE } });
    if (resume) m.recovery.mockResolvedValue({ attempt: resume, messagingServiceSid: resume.method === "saved" ? SERVICE : null });
    for (const change of ["missing", "stale", "duplicate", "wrong path", "missing proof", "duplicate proof", "different owner", "different studio"]) {
      const form = setup(TOLL_FREE, "US", resume);
      form.set("textKindsShown", "yes");
      form.set("send_confirmation_sms", "yes");
      if (change === "missing") form.delete("consentVersion");
      if (change === "stale") form.set("consentVersion", "sms_sender_owner_consent_v1");
      if (change === "duplicate") form.append("consentVersion", SETUP_CONSENT.toll_free.version);
      if (change === "wrong path") {
        form.set("consentVersion", SETUP_CONSENT.dedicated.version);
        form.set("setupAgreement", setupAgreement("studio", "owner", "dedicated", resume, revision));
      }
      if (change === "missing proof") form.delete("setupAgreement");
      if (change === "duplicate proof") form.append("setupAgreement", String(form.get("setupAgreement")));
      if (change === "different owner") form.set("setupAgreement", setupAgreement("studio", "another", "toll_free", resume, revision));
      if (change === "different studio") form.set("setupAgreement", setupAgreement("another", "owner", "toll_free", resume, revision));
      expect(await run(PICKER_IDLE, form), change).toMatchObject({ ok: false, message: expect.stringContaining("Reload") });
    }
    expect(m.choice).not.toHaveBeenCalled();
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.reached).toEqual([]);
  });

  it.each(cases)("%s refuses a missing or repeated agreement tick before saving text choices", async (operation, run) => {
    const resume = operation === "claimed" || operation === "retry"
      ? attempt(TOLL_FREE, operation === "claimed" ? "claimed" : "saved") : null;
    if (resume) m.sender.mockResolvedValue({ ok: true, sender: { ...revision, status: "error", phone_number: TOLL_FREE } });
    if (resume) m.recovery.mockResolvedValue({ attempt: resume, messagingServiceSid: resume.method === "saved" ? SERVICE : null });
    for (const field of ["consentClientsOptIn", "consentTestText"]) {
      const form = setup(TOLL_FREE, "US", resume);
      form.set("textKindsShown", "yes");
      form.append(field, "no");
      expect((await run(PICKER_IDLE, form)).ok).toBe(false);
      form.delete(field);
      expect(await run(PICKER_IDLE, form)).toMatchObject({ ok: false, fieldErrors: { [field]: expect.any(String) } });
    }
    expect(m.choice).not.toHaveBeenCalled();
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.reached).toEqual([]);
  });

  it.each(["inactive", "wrong membership", "studio switched", "owner switched"])("checks the current session when %s", async change => {
    const form = setup(TOLL_FREE, "US");
    const id = change === "studio switched" ? "other" : "studio";
    form.set("textKindsShown", "yes");
    m.identity.mockResolvedValue({
      practitioner: {
        role: "owner", active: change !== "inactive", user_id: change === "owner switched" ? "other" : "owner",
        studio_id: change === "wrong membership" ? "unrelated" : id,
      },
      studio: { id, name: "Maple Studio" },
    });
    const result = await actions.selectSenderNumberAction(PICKER_IDLE, form);
    expect(result.ok).toBe(false);
    if (change.endsWith("switched")) expect(result.message).toContain("Reload");
    expect(m.choice).not.toHaveBeenCalled();
    expect(m.setup).not.toHaveBeenCalled();
    expect(m.reached).toEqual([]);
  });
});
