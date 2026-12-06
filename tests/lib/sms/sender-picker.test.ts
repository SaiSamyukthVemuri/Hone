import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  pickerConnect,
  pickerProviderKind,
  pickerSearch,
  pickerSelect,
  pickerWebhookUrls,
  PICKER_CONSENT_VERSION,
  type PickerContext,
} from "@/lib/sms/sender-picker";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { InMemoryProvisioningStore, type Membership } from "./helpers/in-memory-provisioning-store";

// HON-93 (e): the owner selects a new number or connects an existing one. Fake provider only: no real search, purchase or send.

const STUDIO_A = "studio-a";
const OWNER_A = "user-owner-a";
const STAFF_A = "user-staff-a";
const MEMBERS: Membership[] = [
  { userId: OWNER_A, studioId: STUDIO_A, role: "owner" },
  { userId: STAFF_A, studioId: STUDIO_A, role: "practitioner" },
];
const BASE = "https://twin.example.test";
const INBOUND = `${BASE}/api/twilio/inbound-sms`;
const STATUS = `${BASE}/api/twilio/message-status`;
const ENV = { TWILIO_WEBHOOK_BASE_URL: BASE, HONE_SMS_PROVISIONING_FAKE: "allow" };
const EXISTING_NUMBER = "+14165550100";
const EXISTING_PN = "PN" + "a".repeat(32);
const EXISTING_MG = "MG" + "b".repeat(32);
const OWNER_PHONE = "+14165559999";
const CONSENT = { testText: true, clientsOptIn: true };

let provider: FakeSmsProvisioningProvider;
let store: InMemoryProvisioningStore;

function ctx(over: { role?: string; userId?: string; provider?: FakeSmsProvisioningProvider | null; env?: Record<string, string | undefined> } = {}): PickerContext {
  return {
    actor: { role: over.role ?? "owner", userId: over.userId ?? OWNER_A, studioId: STUDIO_A, studioName: "Willow" },
    env: over.env ?? ENV,
    provider: over.provider === undefined ? provider : over.provider,
    store,
  };
}

const totalCalls = () => Object.values(provider.calls).reduce((a, b) => a + b, 0);

beforeEach(() => {
  provider = new FakeSmsProvisioningProvider({
    preOwnedNumbers: { [EXISTING_NUMBER]: EXISTING_PN },
    accountServices: [{ sid: EXISTING_MG, numbers: [EXISTING_NUMBER], inboundUrl: INBOUND, statusUrl: STATUS }],
  });
  store = new InMemoryProvisioningStore(MEMBERS);
});

describe("which provider answers: fail closed", () => {
  it("live Twilio only when armed AND credentialed", () => {
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_LIVE: "true", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t" })).toBe("live");
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_LIVE: "true", TWILIO_ACCOUNT_SID: "AC1" })).toBeNull();
    expect(pickerProviderKind({ TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t" })).toBeNull();
  });

  it("the fake only when explicitly allowed, and never on a production deployment", () => {
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "allow" })).toBe("fake");
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "allow", VERCEL_ENV: "preview" })).toBe("fake");
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "allow", VERCEL_ENV: "production" })).toBeNull();
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "yes" })).toBeNull();
    expect(pickerProviderKind({})).toBeNull();
  });

  it("webhooks come from TWILIO_WEBHOOK_BASE_URL only", () => {
    expect(pickerWebhookUrls({ TWILIO_WEBHOOK_BASE_URL: `${BASE}/` })).toEqual({ inbound: INBOUND, status: STATUS });
    expect(pickerWebhookUrls({})).toBeNull();
    expect(pickerWebhookUrls({ TWILIO_WEBHOOK_BASE_URL: "ftp://x.test" })).toBeNull();
    expect(pickerWebhookUrls({ TWILIO_WEBHOOK_BASE_URL: "not a url" })).toBeNull();
  });
});

describe("only the owner, and only when number setup is switched on", () => {
  it("a practitioner can neither search, select nor connect, and the provider is never asked", async () => {
    const staff = ctx({ role: "practitioner", userId: STAFF_A });
    expect(await pickerSearch(staff, { country: "US", areaCode: "212" })).toEqual({ ok: false, reason: "not_owner" });
    expect(await pickerSelect(staff, { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "not_owner" });
    expect(await pickerConnect(staff, { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "not_owner" });
    expect(totalCalls()).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });

  it("the database still refuses a non-owner whose page role was wrong (0191 claim re-derives the role)", async () => {
    const lying = ctx({ role: "owner", userId: STAFF_A });
    const out = await pickerSelect(lying, { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent: CONSENT });
    expect(out).toMatchObject({ ok: false, result: "refused", reason: "not_owner" });
    expect(provider.calls.purchase).toBe(0);
  });

  it("no provider allowed: not_available, nothing claimed", async () => {
    const off = ctx({ provider: null });
    expect(await pickerSearch(off, { country: "US", areaCode: null })).toEqual({ ok: false, reason: "not_available" });
    expect(await pickerSelect(off, { country: "US", areaCode: null, phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "not_available" });
    expect(store.live(STUDIO_A)).toBeUndefined();
  });

  it("no webhook base: refused before any claim or provider call", async () => {
    const noBase = ctx({ env: { HONE_SMS_PROVISIONING_FAKE: "allow" } });
    expect(await pickerSelect(noBase, { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "webhook_base_missing" });
    expect(await pickerConnect(noBase, { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "webhook_base_missing" });
    expect(totalCalls()).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });

  it("malformed input is refused before the provider", async () => {
    expect(await pickerSearch(ctx(), { country: "GB", areaCode: null })).toEqual({ ok: false, reason: "invalid_input" });
    expect(await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: "call me", consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect(await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: "MG123", testDestination: OWNER_PHONE, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect(totalCalls()).toBe(0);
  });
});

describe("select a new number", () => {
  it("search, then select one candidate: that exact number becomes the studio's ACTIVE sender, pointed at this deployment", async () => {
    const found = await pickerSearch(ctx(), { country: "US", areaCode: "212" });
    expect(found.ok).toBe(true);
    const chosen = (found as { ok: true; candidates: Array<{ phoneNumber: string }> }).candidates[0]!.phoneNumber;
    const out = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: chosen, testDestination: OWNER_PHONE, consent: CONSENT });
    expect(out).toMatchObject({ ok: true, result: "activated", phoneNumber: chosen });
    const row = store.live(STUDIO_A)!;
    expect(row.status).toBe("active");
    expect(row.phoneNumber).toBe(chosen);
    expect(provider.calls.purchase).toBe(1);
    expect(provider.calls.testSend).toBe(1);
  });

  it("ONE sender per studio: re-selecting is already_active, a different number is refused, and neither buys anything", async () => {
    await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent: CONSENT });
    const purchases = provider.calls.purchase;
    const same = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent: CONSENT });
    expect(same).toMatchObject({ ok: true, result: "already_active" });
    const other = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550456", testDestination: OWNER_PHONE, consent: CONSENT });
    expect(other).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
    expect(provider.calls.purchase).toBe(purchases);
    expect(store.live(STUDIO_A)!.phoneNumber).toBe("+12125550123");
  });
});

describe("connect an existing number", () => {
  it("adopts the number and service the account already holds, configured for this deployment", async () => {
    const out = await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, consent: CONSENT });
    expect(out).toMatchObject({ ok: true, result: "adopted", phoneNumber: EXISTING_NUMBER });
    const row = store.live(STUDIO_A)!;
    expect(row.status).toBe("active");
    expect(row.messagingServiceSid).toBe(EXISTING_MG);
    expect(provider.calls.purchase).toBe(0);
  });

  it("a service pointed at another deployment's webhooks is refused, not reconfigured", async () => {
    const out = await pickerConnect(ctx({ env: { ...ENV, TWILIO_WEBHOOK_BASE_URL: "https://other.example.test" } }), {
      country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, consent: CONSENT,
    });
    expect(out).toMatchObject({ ok: false, reason: "provider_configuration_required" });
    expect(store.live(STUDIO_A)?.status).not.toBe("active");
  });

  it("ONE sender per studio: connecting another number after a selection is refused and the live sender is unchanged", async () => {
    await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent: CONSENT });
    const out = await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, consent: CONSENT });
    expect(out).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
    expect(store.live(STUDIO_A)!.phoneNumber).toBe("+12125550123");
  });
});

describe("the owner's consent is captured before any number is claimed", () => {
  const NO_TEST_TEXT = { testText: false, clientsOptIn: true };
  const NO_OPT_IN = { testText: true, clientsOptIn: false };

  it("select without both confirmations is refused before the claim and before the provider", async () => {
    for (const consent of [NO_TEST_TEXT, NO_OPT_IN, undefined]) {
      const out = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent } as never);
      expect(out).toEqual({ ok: false, result: "refused", reason: "consent_required" });
    }
    expect(totalCalls()).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });

  it("connect without both confirmations is refused the same way", async () => {
    const out = await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, consent: NO_OPT_IN });
    expect(out).toEqual({ ok: false, result: "refused", reason: "consent_required" });
    expect(totalCalls()).toBe(0);
  });

  it("an accepted consent is recorded (studio, actor, wording version, time) before the claim, and carries no phone number", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent: CONSENT });
      const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("sms_sender_owner_consent"));
      expect(lines).toHaveLength(1);
      const event = JSON.parse(lines[0]!);
      expect(event).toMatchObject({ event: "sms_sender_owner_consent", studioId: STUDIO_A, actorUserId: OWNER_A, version: PICKER_CONSENT_VERSION, action: "select" });
      for (const digits of ["4165559999", "2125550123"]) expect(lines[0]).not.toContain(digits);
    } finally {
      log.mockRestore();
    }
  });
});
