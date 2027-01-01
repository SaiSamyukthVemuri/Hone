import { beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
// Constraint: the Canadian local way is closed in the app; this file opens it to keep its rules proved until it is offered.
vi.mock("@/lib/sms/own-number-countries", () => ({ ownNumberPath: () => null }));
import {
  pickerConnect,
  pickerProviderKind,
  pickerSearch,
  pickerSelect,
  pickerWebhookUrls,
  type PickerContext,
} from "@/lib/sms/sender-picker";
import { HONE_ENV } from "@/tests/fixtures/twilio-accounts";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { InMemoryProvisioningStore, type Membership } from "./helpers/in-memory-provisioning-store";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";
import { checkOwnerTestVerification, startOwnerTestVerification } from "@/lib/sms/test-phone-verification";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";
import { pickerConsentFor } from "@/lib/sms/sender-picker-copy";
import { SMS_TERMS_UPDATED } from "@/lib/sms/setup-consent";
const APPROVING_VERIFY = { start: async () => "started" as const, check: async () => "approved" as const };
const STUDIO_A = "studio-a";
const OWNER_A = "user-owner-a";
const STAFF_A = "user-staff-a";
const MEMBERS: Membership[] = [
  { userId: OWNER_A, studioId: STUDIO_A, role: "owner" },
  { userId: STAFF_A, studioId: STUDIO_A, role: "practitioner" },
];
const BASE = "https://twin.example.test";
const INBOUND = `${BASE}/api/twilio/inbound-sms#rc=3&rp=ct,5xx`;
const STATUS = `${BASE}/api/twilio/message-status`;
const ENV = {
  TWILIO_WEBHOOK_BASE_URL: BASE,
  HONE_SMS_PROVISIONING_FAKE: "allow",
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k1",
};
const EXISTING_NUMBER = "+14165550100";
const EXISTING_PN = "PN" + "a".repeat(32);
const EXISTING_MG = "MG" + "b".repeat(32);
const OWNER_PHONE = "+14165559999";
const CONSENT = { testText: true, clientsOptIn: true };
const IDENTITY = { displayName: " Maple Studio ", helpContact: "Help@Maple.Example", confirmed: true };
let provider: FakeSmsProvisioningProvider;
let store: InMemoryProvisioningStore;
let consents: InMemoryOwnerConsentRecorder;
let verifications: InMemoryTestVerificationStore;
async function verified(phone = OWNER_PHONE): Promise<string> {
  verifications.advance(3601);
  const started = await startOwnerTestVerification({ store: verifications, provider: APPROVING_VERIFY, studioMaySend: () => true, phoneSuppression: async () => ({ ok: true, suppressed: false }), env: ENV, studioId: STUDIO_A, ownerUserId: OWNER_A, phone });
  if (!started.ok) throw new Error(`verification did not start: ${started.reason}`);
  const checked = await checkOwnerTestVerification({ store: verifications, env: ENV, studioId: STUDIO_A, ownerUserId: OWNER_A, verificationId: started.verificationId, phone, code: "123456", provider: APPROVING_VERIFY });
  if (!checked.ok) throw new Error(`verification did not check: ${checked.reason}`);
  return started.verificationId;
}
function ctx(over: { role?: string; userId?: string; createdAt?: string; provider?: FakeSmsProvisioningProvider | null; env?: Record<string, string | undefined> } = {}): PickerContext {
  return {
    actor: { role: over.role ?? "owner", userId: over.userId ?? OWNER_A, studioId: STUDIO_A, studioCreatedAt: over.createdAt ?? "2026-12-23T00:00:00Z", studioName: "Maple" },
    env: over.env ?? ENV,
    provider: over.provider === undefined ? provider : over.provider,
    store,
    consents,
    testVerifications: verifications,
    confirmedCountry: "CA" as const,
    holdsClaim: store.rows.some((r) => r.status !== "released"),
    rateLimit: async () => ({ allowed: true as const }),
    planForPurchase: async () => "ok" as const,
  };
}
const totalCalls = () => Object.values(provider.calls).reduce((a, b) => a + b, 0);
beforeEach(() => {
  provider = new FakeSmsProvisioningProvider({
    preOwnedNumbers: { [EXISTING_NUMBER]: EXISTING_PN },
    accountServices: [{ sid: EXISTING_MG, numbers: [EXISTING_NUMBER], inboundUrl: INBOUND, statusUrl: STATUS }],
  });
  store = new InMemoryProvisioningStore(MEMBERS);
  consents = new InMemoryOwnerConsentRecorder();
  verifications = new InMemoryTestVerificationStore([{ userId: OWNER_A, studioId: STUDIO_A }]);
});
describe("which provider answers: fail closed", () => {
  it("live Twilio only when armed AND credentialed", () => {
    const hone = HONE_ENV;
    expect(pickerProviderKind({ ...hone, TWILIO_HONE_REGISTRATION_ENABLED: "true" })).toBe("live");
    expect(pickerProviderKind({ TWILIO_HONE_ACCOUNT_SID: hone.TWILIO_HONE_ACCOUNT_SID, TWILIO_HONE_REGISTRATION_ENABLED: "true" })).toBeNull();
    expect(pickerProviderKind(hone)).toBeNull();
    expect(pickerProviderKind({ TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_HONE_REGISTRATION_ENABLED: "true" }), "the older account never opens it").toBeNull();
  });
  it("the fake only when explicitly allowed, and never on a production deployment", () => {
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "allow" })).toBe("fake");
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "allow", VERCEL_ENV: "preview" }), "a preview deployment can reach real data").toBeNull();
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "allow", VERCEL_ENV: "development" })).toBeNull();
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "allow", VERCEL_ENV: "production" })).toBeNull();
    expect(pickerProviderKind({ HONE_SMS_PROVISIONING_FAKE: "yes" })).toBeNull();
    expect(pickerProviderKind({})).toBeNull();
  });
  it("the inbound webhook asks Twilio to retry a 5xx, so an unrecorded STOP is retried; the status callback does not", () => {
    const urls = pickerWebhookUrls({ TWILIO_WEBHOOK_BASE_URL: BASE });
    expect(urls?.inbound.endsWith("/api/twilio/inbound-sms#rc=3&rp=ct,5xx")).toBe(true);
    expect(new URL(urls?.inbound ?? "").pathname).toBe("/api/twilio/inbound-sms");
    expect(urls?.status).not.toContain("#");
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
    expect(await pickerSearch(staff, { country: "CA", areaCode: "416" })).toEqual({ ok: false, reason: "not_owner" });
    expect(await pickerSelect(staff, { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "not_owner" });
    expect(await pickerConnect(staff, { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "not_owner" });
    expect(totalCalls()).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });
  it("the database still refuses a non-owner whose page role was wrong (0191 claim re-derives the role)", async () => {
    const lying = { ...ctx({ role: "owner", userId: STAFF_A }), testVerifications: {
      start: (i: Parameters<InMemoryTestVerificationStore["start"]>[0]) => verifications.start(i),
      pending: (i: Parameters<InMemoryTestVerificationStore["pending"]>[0]) => verifications.pending(i),
      approve: (i: Parameters<InMemoryTestVerificationStore["approve"]>[0]) => verifications.approve(i),
      consume: async () => ({ result: "consumed" as const }),
    } };
    const out = await pickerSelect(lying, { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: "v-any", identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: false, result: "refused", reason: "not_owner" });
    expect(provider.calls.purchase).toBe(0);
  });
  it("no provider allowed: not_available, nothing claimed", async () => {
    const off = ctx({ provider: null });
    expect(await pickerSearch(off, { country: "CA", areaCode: null })).toEqual({ ok: false, reason: "not_available" });
    expect(await pickerSelect(off, { country: "CA", areaCode: null, phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "not_available" });
    expect(store.live(STUDIO_A)).toBeUndefined();
  });
  it("a studio that may not set up texts: refused before the agreement, the texting name and any question to Twilio", async () => {
    const earlier = ctx({ createdAt: "2026-12-22T23:59:59Z" });
    const input = { country: "CA", testDestination: OWNER_PHONE, testVerificationId: "", consent: CONSENT, identity: IDENTITY };
    const refused = { ok: false, reason: "studio_not_allowlisted" };
    expect(await pickerSearch(earlier, { country: "CA", areaCode: null })).toMatchObject(refused);
    expect(await pickerSelect(earlier, { ...input, areaCode: null, phoneNumber: EXISTING_NUMBER })).toMatchObject(refused);
    expect(await pickerConnect(earlier, { ...input, phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG })).toMatchObject(refused);
    expect(consents.records).toEqual([]);
    expect(totalCalls()).toBe(0);
  });
  it("no webhook base: refused before any claim or provider call", async () => {
    const noBase = ctx({ env: { HONE_SMS_PROVISIONING_FAKE: "allow" } });
    expect(await pickerSelect(noBase, { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "webhook_base_missing" });
    expect(await pickerConnect(noBase, { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "webhook_base_missing" });
    expect(totalCalls()).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });
  it("malformed input is refused before the provider", async () => {
    expect(await pickerSearch(ctx(), { country: "GB", areaCode: null })).toEqual({ ok: false, reason: "invalid_input" });
    expect(await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: "call me", testVerificationId: "", identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect(await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: "MG123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect(totalCalls()).toBe(0);
  });
});
describe("select a new number", () => {
  it("search, then select one candidate: that exact number becomes the studio's ACTIVE sender, pointed at this deployment", async () => {
    const found = await pickerSearch(ctx(), { country: "CA", areaCode: "416" });
    expect(found.ok).toBe(true);
    const chosen = (found as { ok: true; candidates: Array<{ phoneNumber: string }> }).candidates[0]!.phoneNumber;
    const out = await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: chosen, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: true, result: "activated", phoneNumber: chosen });
    const row = store.live(STUDIO_A)!;
    expect(row.status).toBe("active");
    expect(row.phoneNumber).toBe(chosen);
    expect(provider.calls.purchase).toBe(1);
    expect(provider.calls.testSend).toBe(1);
  });
  it("ONE sender per studio: re-selecting is already_active, a different number is refused, and neither buys anything", async () => {
    await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    const purchases = provider.calls.purchase;
    const same = await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(same).toMatchObject({ ok: true, result: "already_active" });
    const other = await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550456", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(other).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
    expect(provider.calls.purchase).toBe(purchases);
    expect(store.live(STUDIO_A)!.phoneNumber).toBe("+14165550123");
  });
});
describe("connect an existing number", () => {
  it("adopts the number and service the account already holds, configured for this deployment", async () => {
    const out = await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: true, result: "adopted", phoneNumber: EXISTING_NUMBER });
    const row = store.live(STUDIO_A)!;
    expect(row.status).toBe("active");
    expect(row.messagingServiceSid).toBe(EXISTING_MG);
    expect(provider.calls.purchase).toBe(0);
  });
  it("a service pointed at another deployment's webhooks is refused, not reconfigured", async () => {
    const out = await pickerConnect(ctx({ env: { ...ENV, TWILIO_WEBHOOK_BASE_URL: "https://other.example.test" } }), {
      country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT,
    });
    expect(out).toMatchObject({ ok: false, reason: "provider_configuration_required" });
    expect(store.live(STUDIO_A)?.status).not.toBe("active");
  });
  it("ONE sender per studio: connecting another number after a selection is refused and the live sender is unchanged", async () => {
    await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    const out = await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
    expect(store.live(STUDIO_A)!.phoneNumber).toBe("+14165550123");
  });
});
describe("the owner's consent is captured before any number is claimed", () => {
  const NO_TEST_TEXT = { testText: false, clientsOptIn: true };
  const NO_OPT_IN = { testText: true, clientsOptIn: false };
  it("select without both confirmations is refused before the claim and before the provider", async () => {
    for (const consent of [NO_TEST_TEXT, NO_OPT_IN, undefined]) {
      const out = await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent } as never);
      expect(out).toEqual({ ok: false, result: "refused", reason: "consent_required" });
    }
    expect(totalCalls()).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });
  it("connect without both confirmations is refused the same way", async () => {
    const out = await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: NO_OPT_IN });
    expect(out).toEqual({ ok: false, result: "refused", reason: "consent_required" });
    expect(totalCalls()).toBe(0);
  });
  it("an accepted consent is recorded DURABLY (studio, owner, exact wording, version, each box) before the claim, with no phone number", async () => {
    let claimsAtWrite = -1;
    const record = consents.record.bind(consents);
    consents.record = async (input) => {
      claimsAtWrite = totalCalls() + (store.live(STUDIO_A) ? 1 : 0);
      return record(input);
    };
    await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(claimsAtWrite).toBe(0);
    expect(consents.records).toEqual([
      {
        studioId: STUDIO_A,
        ownerUserId: OWNER_A,
        version: pickerConsentFor(false).version,
        text: pickerConsentFor(false).wording,
        acceptedTestText: true,
        acceptedClientsOptIn: true,
        action: "select",
        smsDisplayName: "Maple Studio",
        helpContact: "help@maple.example",
      },
    ]);
    for (const digits of ["4165559999", "4165550123"]) expect(JSON.stringify(consents.records)).not.toContain(digits);
  });
  it("the durable write fails: select and connect are refused, with no claim and no provider call", async () => {
    consents.fail = true;
    expect(await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT })).toEqual({
      ok: false,
      result: "refused",
      reason: "consent_record_failed",
    });
    expect(
      await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }),
    ).toEqual({ ok: false, result: "refused", reason: "consent_record_failed" });
    expect(totalCalls()).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });
  it("an unticked box is refused before any write: nothing is recorded", async () => {
    await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: { testText: true, clientsOptIn: false } });
    expect(consents.records).toEqual([]);
  });
});
describe("the owner's test number persists nowhere", () => {
  it("after select and connect it is in no provisioning row, no consent record and no log line; it reaches only the provider's test send", async () => {
    const DIGITS = "4165559999";
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "))),
    );
    try {
      const sent: string[] = [];
      const realSend = provider.sendProvisioningTest.bind(provider);
      provider.sendProvisioningTest = async (input) => {
        sent.push(input.to);
        return realSend(input);
      };
      const a = await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
      expect(a).toMatchObject({ ok: true });
      store = new InMemoryProvisioningStore(MEMBERS);
      const b = await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
      expect(b).toMatchObject({ ok: true });
      expect(sent).toEqual([OWNER_PHONE, OWNER_PHONE]);
      expect(JSON.stringify(store.rows)).not.toContain(DIGITS);
      expect(JSON.stringify(store.fenceCalls)).not.toContain(DIGITS);
      expect(JSON.stringify(consents.records)).not.toContain(DIGITS);
      expect(logged.join("\n")).not.toContain(DIGITS);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
  it("and no persistence path takes it: only the provider test send reads testDestination", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["lib/sms/provisioning.ts", "lib/sms/adoption.ts"]) {
      const uses = readFileSync(f, "utf8").match(/[^\n]*input\.testDestination[^\n]*/g) ?? [];
      expect(uses, f).toEqual(["    to: input.testDestination,"]);
    }
    for (const f of ["lib/sms/provisioning-store.ts", "lib/sms/owner-consent.ts", "supabase/migrations/0429_studio_sms_sender_owner_consents.sql"]) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/test_?destination/i);
    }
  });
});
describe("the consent wording says what the owner agrees to", () => {
  it("statement 1 says the number is the owner's own and rates may apply; statement 2 names the studio as the sender", () => {
    const { version, wording } = pickerConsentFor(false);
    expect(version).toBe("sms_sender_owner_consent_v10");
    expect(wording.testText).toBe(
      "Send one test text to my mobile. Message and data rates may apply. Shown under the boxes: Client texts start once the phone carrier approves the number. Shown under Learn more: The test text comes from your new number and goes only to the mobile you verify, which must be your own.",
    );
    expect(wording.clientsOptIn).toBe(
      `These details are right. I accept the SMS Terms. I only text clients who agreed, and never for marketing. (SMS Terms last updated ${SMS_TERMS_UPDATED}.) Shown under Learn more: Your studio is the sender, and each text names it. Texts are only about appointments and your waitlist. Clients agree on your booking form, your waitlist form, or a consent page you email them. When a client replies STOP, Hone stops texting them. Anyone who texts HELP to your number is shown your support contact.`,
    );
  });
});
describe("the test number is verified by a one-time code before anything is recorded, claimed or sent (owner decision, 6 Dec)", () => {
  const SELECT = { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, consent: CONSENT, identity: IDENTITY };
  it("no verification, an unknown one, or one not yet checked: refused, with no consent record and no provider call", async () => {
    for (const id of ["", "v-unknown"]) {
      expect(await pickerSelect(ctx(), { ...SELECT, testVerificationId: id })).toEqual({ ok: false, result: "refused", reason: "test_number_not_verified" });
    }
    const unchecked = await startOwnerTestVerification({
      store: verifications, provider: APPROVING_VERIFY, studioMaySend: () => true, phoneSuppression: async () => ({ ok: true, suppressed: false }), env: ENV, studioId: STUDIO_A, ownerUserId: OWNER_A, phone: OWNER_PHONE,
    });
    expect(unchecked.ok).toBe(true);
    expect(await pickerSelect(ctx(), { ...SELECT, testVerificationId: unchecked.ok ? unchecked.verificationId : "" })).toEqual({
      ok: false, result: "refused", reason: "test_number_not_verified",
    });
    expect(consents.records).toEqual([]);
    expect(totalCalls()).toBe(0);
  });
  it("a verification of ANOTHER number does not cover the number typed", async () => {
    const other = await verified("+14165558888");
    expect(await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: other, identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "test_number_not_verified" });
    expect(totalCalls()).toBe(0);
  });
  it("a verification is used once", async () => {
    const id = await verified();
    expect((await pickerSelect(ctx(), { ...SELECT, testVerificationId: id })).ok).toBe(true);
    const calls = totalCalls();
    expect(await pickerSelect(ctx(), { ...SELECT, testVerificationId: id })).toEqual({ ok: false, result: "refused", reason: "test_number_not_verified" });
    expect(totalCalls()).toBe(calls);
  });
  it("a verification past its ten minutes is refused", async () => {
    const id = await verified();
    verifications.advance(601);
    expect(await pickerSelect(ctx(), { ...SELECT, testVerificationId: id })).toEqual({ ok: false, result: "refused", reason: "test_number_not_verified" });
  });
});
describe("the owner explicitly confirms the texting name and support contact (owner decision, 6 Dec, option A)", () => {
  const base = async () => ({ country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), consent: CONSENT });
  it("records both, normalized, with the consent, before the claim", async () => {
    const out = await pickerSelect(ctx(), { ...(await base()), identity: IDENTITY });
    expect(out.ok).toBe(true);
    expect(consents.records).toHaveLength(1);
    expect(consents.records[0]).toMatchObject({ smsDisplayName: "Maple Studio", helpContact: "help@maple.example" });
  });
  it("not confirmed: refused, nothing recorded, no provider call", async () => {
    expect(await pickerSelect(ctx(), { ...(await base()), identity: { ...IDENTITY, confirmed: false } })).toEqual({
      ok: false, result: "refused", reason: "identity_not_confirmed",
    });
    expect(consents.records).toEqual([]);
    expect(totalCalls()).toBe(0);
  });
  it.each([
    ["no display name", { ...IDENTITY, displayName: " " }],
    ["display name too long", { ...IDENTITY, displayName: "x".repeat(31) }],
    ["contact neither email nor phone", { ...IDENTITY, helpContact: "ask at the desk" }],
    ["no contact", { ...IDENTITY, helpContact: "" }],
  ])("%s: refused as invalid, nothing recorded", async (_n, identity) => {
    expect(await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), consent: CONSENT, identity }))
      .toEqual({ ok: false, result: "refused", reason: "identity_invalid" });
    expect(consents.records).toEqual([]);
    expect(totalCalls()).toBe(0);
  });
  it("a refused identity does not spend the verification", async () => {
    const id = await verified();
    await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: id, consent: CONSENT, identity: { ...IDENTITY, confirmed: false } });
    expect((await pickerSelect(ctx(), { country: "CA", areaCode: "416", phoneNumber: "+14165550123", testDestination: OWNER_PHONE, testVerificationId: id, consent: CONSENT, identity: IDENTITY })).ok).toBe(true);
  });
});
