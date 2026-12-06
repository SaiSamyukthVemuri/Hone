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
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";
import { checkOwnerTestVerification, startOwnerTestVerification } from "@/lib/sms/test-phone-verification";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";
import { PICKER_CONSENT_WORDING } from "@/lib/sms/sender-picker-copy";

/** A Verify fake that starts and approves anything (the picker tests are about the picker, not Verify). */
const APPROVING_VERIFY = { start: async () => "started" as const, check: async () => "approved" as const };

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
const ENV = {
  TWILIO_WEBHOOK_BASE_URL: BASE,
  HONE_SMS_PROVISIONING_FAKE: "allow",
  HONE_SMS_SENDER_COST_PAYER: "studio",
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k1",
};
const EXISTING_NUMBER = "+14165550100";
const EXISTING_PN = "PN" + "a".repeat(32);
const EXISTING_MG = "MG" + "b".repeat(32);
const OWNER_PHONE = "+14165559999";
const CONSENT = { testText: true, clientsOptIn: true };
const IDENTITY = { displayName: " Willow Studio ", helpContact: "Help@Willow.Example", confirmed: true };

let provider: FakeSmsProvisioningProvider;
let store: InMemoryProvisioningStore;
let consents: InMemoryOwnerConsentRecorder;
let verifications: InMemoryTestVerificationStore;

/** A fresh, code-verified test-number verification for this owner (the clock moves on an hour so the per-number limit never bites). */
async function verified(phone = OWNER_PHONE): Promise<string> {
  verifications.advance(3601);
  const started = await startOwnerTestVerification({ store: verifications, provider: APPROVING_VERIFY, studioMaySend: () => true, env: ENV, studioId: STUDIO_A, ownerUserId: OWNER_A, phone });
  if (!started.ok) throw new Error(`verification did not start: ${started.reason}`);
  const checked = await checkOwnerTestVerification({ store: verifications, env: ENV, studioId: STUDIO_A, ownerUserId: OWNER_A, verificationId: started.verificationId, phone, code: "123456", provider: APPROVING_VERIFY });
  if (!checked.ok) throw new Error(`verification did not check: ${checked.reason}`);
  return started.verificationId;
}

function ctx(over: { role?: string; userId?: string; provider?: FakeSmsProvisioningProvider | null; env?: Record<string, string | undefined> } = {}): PickerContext {
  return {
    actor: { role: over.role ?? "owner", userId: over.userId ?? OWNER_A, studioId: STUDIO_A, studioName: "Willow" },
    env: over.env ?? ENV,
    provider: over.provider === undefined ? provider : over.provider,
    store,
    consents,
    testVerifications: verifications,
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
    expect(await pickerSelect(staff, { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "not_owner" });
    expect(await pickerConnect(staff, { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "not_owner" });
    expect(totalCalls()).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });

  it("the database still refuses a non-owner whose page role was wrong (0191 claim re-derives the role)", async () => {
    // 0425's verification commands re-derive the owner too, so a lying page role cannot even get a code verified. To reach 0191's claim,
    // this test hands the picker a verification store that consumes anything.
    const lying = { ...ctx({ role: "owner", userId: STAFF_A }), testVerifications: {
      start: (i: Parameters<InMemoryTestVerificationStore["start"]>[0]) => verifications.start(i),
      pending: (i: Parameters<InMemoryTestVerificationStore["pending"]>[0]) => verifications.pending(i),
      approve: (i: Parameters<InMemoryTestVerificationStore["approve"]>[0]) => verifications.approve(i),
      consume: async () => ({ result: "consumed" as const }),
    } };
    const out = await pickerSelect(lying, { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: "v-any", identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: false, result: "refused", reason: "not_owner" });
    expect(provider.calls.purchase).toBe(0);
  });

  it("no provider allowed: not_available, nothing claimed", async () => {
    const off = ctx({ provider: null });
    expect(await pickerSearch(off, { country: "US", areaCode: null })).toEqual({ ok: false, reason: "not_available" });
    expect(await pickerSelect(off, { country: "US", areaCode: null, phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "not_available" });
    expect(store.live(STUDIO_A)).toBeUndefined();
  });

  it("no webhook base: refused before any claim or provider call", async () => {
    const noBase = ctx({ env: { HONE_SMS_PROVISIONING_FAKE: "allow" } });
    expect(await pickerSelect(noBase, { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "webhook_base_missing" });
    expect(await pickerConnect(noBase, { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "webhook_base_missing" });
    expect(totalCalls()).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });

  it("malformed input is refused before the provider", async () => {
    expect(await pickerSearch(ctx(), { country: "GB", areaCode: null })).toEqual({ ok: false, reason: "invalid_input" });
    expect(await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: "call me", testVerificationId: "", identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect(await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: "MG123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }))
      .toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect(totalCalls()).toBe(0);
  });
});

describe("select a new number", () => {
  it("search, then select one candidate: that exact number becomes the studio's ACTIVE sender, pointed at this deployment", async () => {
    const found = await pickerSearch(ctx(), { country: "US", areaCode: "212" });
    expect(found.ok).toBe(true);
    const chosen = (found as { ok: true; candidates: Array<{ phoneNumber: string }> }).candidates[0]!.phoneNumber;
    const out = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: chosen, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: true, result: "activated", phoneNumber: chosen });
    const row = store.live(STUDIO_A)!;
    expect(row.status).toBe("active");
    expect(row.phoneNumber).toBe(chosen);
    expect(provider.calls.purchase).toBe(1);
    expect(provider.calls.testSend).toBe(1);
  });

  it("ONE sender per studio: re-selecting is already_active, a different number is refused, and neither buys anything", async () => {
    await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    const purchases = provider.calls.purchase;
    const same = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(same).toMatchObject({ ok: true, result: "already_active" });
    const other = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550456", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(other).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
    expect(provider.calls.purchase).toBe(purchases);
    expect(store.live(STUDIO_A)!.phoneNumber).toBe("+12125550123");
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
    await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    const out = await pickerConnect(ctx(), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(out).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
    expect(store.live(STUDIO_A)!.phoneNumber).toBe("+12125550123");
  });
});

describe("the owner's consent is captured before any number is claimed", () => {
  const NO_TEST_TEXT = { testText: false, clientsOptIn: true };
  const NO_OPT_IN = { testText: true, clientsOptIn: false };

  it("select without both confirmations is refused before the claim and before the provider", async () => {
    for (const consent of [NO_TEST_TEXT, NO_OPT_IN, undefined]) {
      const out = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent } as never);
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
    await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
    expect(claimsAtWrite).toBe(0);
    expect(consents.records).toEqual([
      {
        studioId: STUDIO_A,
        ownerUserId: OWNER_A,
        version: PICKER_CONSENT_VERSION,
        text: { testText: PICKER_CONSENT_WORDING.testText, clientsOptIn: PICKER_CONSENT_WORDING.clientsOptIn },
        acceptedTestText: true,
        acceptedClientsOptIn: true,
        action: "select",
        smsDisplayName: "Willow Studio",
        helpContact: "help@willow.example",
      },
    ]);
    for (const digits of ["4165559999", "2125550123"]) expect(JSON.stringify(consents.records)).not.toContain(digits);
  });

  it("the durable write fails: select and connect are refused, with no claim and no provider call", async () => {
    consents.fail = true;
    expect(await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT })).toEqual({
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
    await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: { testText: true, clientsOptIn: false } });
    expect(consents.records).toEqual([]);
  });
});

describe("who pays is confirmed before any number is set up", () => {
  it("with the payer unset, select and connect are refused (pricing_not_confirmed) before consent, claim or provider", async () => {
    const env = { ...ENV, HONE_SMS_SENDER_COST_PAYER: "" };
    expect(await pickerSelect(ctx({ env }), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT })).toEqual({
      ok: false,
      result: "refused",
      reason: "pricing_not_confirmed",
    });
    const noPayer: Record<string, string | undefined> = { ...ENV };
    delete noPayer.HONE_SMS_SENDER_COST_PAYER;
    expect(
      await pickerConnect(ctx({ env: noPayer }), { country: "CA", phoneNumber: EXISTING_NUMBER, messagingServiceSid: EXISTING_MG, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }),
    ).toEqual({ ok: false, result: "refused", reason: "pricing_not_confirmed" });
    expect(consents.records).toEqual([]);
    expect(totalCalls()).toBe(0);
  });
});

describe("the owner's test number persists nowhere (privacy review 2.1.5)", () => {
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
      const a = await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT });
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
    for (const f of ["lib/sms/provisioning-store.ts", "lib/sms/owner-consent.ts", "supabase/migrations/0425_studio_sms_sender_owner_consents.sql"]) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/test_?destination/i);
    }
  });
});

describe("the consent wording is the privacy review's v2 (2.2)", () => {
  it("statement 1 says the number is the owner's own and rates may apply; statement 2 names the studio as the sender", () => {
    expect(PICKER_CONSENT_VERSION).toBe("sms_sender_owner_consent_v2");
    expect(PICKER_CONSENT_WORDING.testText).toBe(
      "Send one test text from this number to the mobile number I entered, which is my own. Message and data rates may apply.",
    );
    expect(PICKER_CONSENT_WORDING.clientsOptIn).toBe(
      "My studio is the sender of these texts. Hone sends them through this number only to clients who agreed to them with my studio (on my booking form, on my waitlist form, or in a record I make of consent given outside Hone), only for appointments and waitlist, and never marketing. Hone stops them when a client replies STOP.",
    );
  });
});

describe("the test number is verified by a one-time code before anything is recorded, claimed or sent (Sam, 6 Dec)", () => {
  const SELECT = { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, consent: CONSENT, identity: IDENTITY };

  it("no verification, an unknown one, or one not yet checked: refused, with no consent record and no provider call", async () => {
    for (const id of ["", "v-unknown"]) {
      expect(await pickerSelect(ctx(), { ...SELECT, testVerificationId: id })).toEqual({ ok: false, result: "refused", reason: "test_number_not_verified" });
    }
    const unchecked = await startOwnerTestVerification({
      store: verifications, provider: APPROVING_VERIFY, studioMaySend: () => true, env: ENV, studioId: STUDIO_A, ownerUserId: OWNER_A, phone: OWNER_PHONE,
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

describe("the owner explicitly confirms the texting name and support contact (Sam, 6 Dec, option A)", () => {
  const base = async () => ({ country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: await verified(), consent: CONSENT });

  it("records both, normalized, with the consent, before the claim", async () => {
    const out = await pickerSelect(ctx(), { ...(await base()), identity: IDENTITY });
    expect(out.ok).toBe(true);
    expect(consents.records).toHaveLength(1);
    expect(consents.records[0]).toMatchObject({ smsDisplayName: "Willow Studio", helpContact: "help@willow.example" });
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
    await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: id, consent: CONSENT, identity: { ...IDENTITY, confirmed: false } });
    expect((await pickerSelect(ctx(), { country: "US", areaCode: "212", phoneNumber: "+12125550123", testDestination: OWNER_PHONE, testVerificationId: id, consent: CONSENT, identity: IDENTITY })).ok).toBe(true);
  });
});
