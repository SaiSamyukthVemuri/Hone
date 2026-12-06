import { beforeEach, describe, expect, it } from "vitest";
import { adoptExistingStudioSmsSender } from "@/lib/sms/adoption";
import { provisionStudioSmsSender } from "@/lib/sms/provisioning";
import { PROVIDER_ERROR_CODES } from "@/lib/sms/provider/types";
import {
  FakeSmsProvisioningProvider,
  type FakeProviderScript,
} from "@/lib/sms/provider/fake-provider";
import {
  InMemoryProvisioningStore,
  type Membership,
} from "./helpers/in-memory-provisioning-store";
const STUDIO_A = "studio-a";
const STUDIO_B = "studio-b";
const OWNER_A = "user-owner-a";
const STAFF_A = "user-staff-a";
const OWNER_B = "user-owner-b";
const WILLOW_NUMBER = "+14165550100";
const WILLOW_PN_SID = "PN" + "a".repeat(32);
const WILLOW_MG_SID = "MG" + "b".repeat(32);
const OTHER_MG_SID = "MG" + "c".repeat(32);
const POOL_NUMBER = "+14165550777";
const CONTRADICTORY_SENDER = "+14165550888";
const MEMBERS: Membership[] = [
  { userId: OWNER_A, studioId: STUDIO_A, role: "owner" },
  { userId: STAFF_A, studioId: STUDIO_A, role: "practitioner" },
  { userId: OWNER_B, studioId: STUDIO_B, role: "owner" },
];
const VALID_ERROR_CODES: string[] = [
  ...PROVIDER_ERROR_CODES,
  "finalize_failed",
  "finalize_conflict",
  "lease_lost",
];
let provider: FakeSmsProvisioningProvider;
let store: InMemoryProvisioningStore;
const INBOUND = "https://hone.care/api/twilio/inbound-sms";
const STATUS = "https://hone.care/api/twilio/message-status";
function owning(
  accountServices: FakeProviderScript["accountServices"],
  extra: Partial<FakeProviderScript> = {},
): FakeProviderScript {
  return { preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID }, accountServices, ...extra };
}
function ownedAndAssociated(): FakeProviderScript {
  return owning([
    { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: INBOUND, statusUrl: STATUS },
  ]);
}
function useScript(script: FakeProviderScript): FakeSmsProvisioningProvider {
  provider = new FakeSmsProvisioningProvider(script);
  return provider;
}
function withAssociated(extra: Partial<FakeProviderScript>): FakeSmsProvisioningProvider {
  return useScript({ ...ownedAndAssociated(), ...extra });
}
function adopt(over: Partial<Parameters<typeof adoptExistingStudioSmsSender>[0]> = {}) {
  return adoptExistingStudioSmsSender({
    store,
    provider,
    studioId: STUDIO_A,
    actorUserId: OWNER_A,
    country: "CA",
    phoneNumber: WILLOW_NUMBER,
    messagingServiceSid: WILLOW_MG_SID,
    requiredInboundWebhookUrl: INBOUND,
    requiredStatusCallbackUrl: STATUS,
    testDestination: "+14165559999",
    testBody: "Hone adoption test.",
    ...over,
  });
}
function claimWillow() {
  return store.claim({
    studioId: STUDIO_A,
    actorUserId: OWNER_A,
    country: "CA",
    areaCode: null,
    phoneNumber: WILLOW_NUMBER,
  });
}
function displacedOnFirstCall<A, R>(original: (input: A) => Promise<R>): (input: A) => Promise<R> {
  let first = true;
  return async (input) => {
    if (first) {
      first = false;
      store.now += store.leaseMs + 1;
      await claimWillow();
    }
    return original(input);
  };
}
function recordSends() {
  const seen: Array<{ messagingServiceSid: string; fromPhoneNumber?: string }> = [];
  const inner = provider.sendProvisioningTest.bind(provider);
  provider.sendProvisioningTest = async (input) => {
    seen.push({
      messagingServiceSid: input.messagingServiceSid,
      fromPhoneNumber: input.fromPhoneNumber,
    });
    return inner(input);
  };
  return seen;
}
function expectNoProviderWrites(p: FakeSmsProvisioningProvider = provider) {
  expect(p.calls.purchase).toBe(0);
  expect(p.calls.createService).toBe(0);
  expect(p.calls.attach).toBe(0);
  expect(p.calls.inboundWebhook).toBe(0);
  expect(p.calls.statusCallback).toBe(0);
}
beforeEach(() => {
  provider = new FakeSmsProvisioningProvider(ownedAndAssociated());
  store = new InMemoryProvisioningStore(MEMBERS);
});
describe("an already-owned, compatible number is adopted without buying or configuring anything", () => {
  it.each([
    ["the canonical E.164", WILLOW_NUMBER],
    ["the same number padded with whitespace", `  ${WILLOW_NUMBER}  `],
  ])("%s is canonicalised once and reaches ACTIVE, fenced, with one named test send", async (_name, phoneNumber) => {
    const lookups: string[] = [];
    const inner = provider.lookupOwnedNumber.bind(provider);
    provider.lookupOwnedNumber = async (input) => {
      lookups.push(input.phoneNumber);
      return inner(input);
    };
    const seen = recordSends();
    const outcome = await adopt({ phoneNumber });
    expect(outcome).toMatchObject({ ok: true, result: "adopted", phoneNumber: WILLOW_NUMBER });
    expect(store.live(STUDIO_A)).toMatchObject({
      status: "active",
      phoneNumberSid: WILLOW_PN_SID,
      messagingServiceSid: WILLOW_MG_SID,
      phoneNumber: WILLOW_NUMBER,
      claimedPhoneNumber: WILLOW_NUMBER,
    });
    expect(store.live(STUDIO_A)!.lastTestOkAt).not.toBeNull();
    expectNoProviderWrites();
    expect(provider.calls.search).toBe(0);
    expect(provider.calls.availability).toBe(0);
    expect(provider.calls.testSend).toBe(1);
    expect(lookups).toEqual([WILLOW_NUMBER]);
    expect(seen).toEqual([
      { messagingServiceSid: WILLOW_MG_SID, fromPhoneNumber: WILLOW_NUMBER },
    ]);
    expect(store.fenceCalls).toHaveLength(3);
    expect(store.fenceCalls.every((c) => c.phoneNumber === WILLOW_NUMBER)).toBe(true);
    expect(store.fenceCalls.every((c) => c.granted)).toBe(true);
  });
  it.each(["4165550100", "+1 416 555 0100", "not-a-number", "  ", "+0123456789"])(
    "an invalid number %j is refused, never coerced, bought or tested",
    async (bad) => {
      const outcome = await adopt({ phoneNumber: bad });
      expect(outcome.ok).toBe(false);
      expect(provider.calls.purchase).toBe(0);
      expect(provider.calls.testSend).toBe(0);
    },
  );
});
describe("non-owners and other studios are refused before any provider call", () => {
  it.each([
    { actorUserId: STAFF_A, reason: "not_owner" },
    { actorUserId: OWNER_B, reason: "not_a_member" },
  ])("$reason", async ({ actorUserId, reason }) => {
    expect(await adopt({ actorUserId })).toMatchObject({ ok: false, result: "refused", reason });
    expect(provider.calls.ownedLookup).toBe(0);
    expect(provider.calls.purchase).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });
});
const HELD = { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER] };
const NOT_HELD = { sid: WILLOW_MG_SID, numbers: [] };
const HELD_ELSEWHERE = [NOT_HELD, { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] }];
const HELD_TWICE = [HELD, { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] }];
const REFUSALS: Array<[string, FakeProviderScript, Record<string, unknown>, Record<string, unknown>?]> = [
  [
    "a number this account does not own",
    { preOwnedNumbers: {} },
    {
      ok: false,
      result: "failed",
      reason: "number_not_owned_by_account",
      retryable: false,
      parked: true,
      identifiersRecorded: false,
      identifierResult: null,
    },
    { status: "error" },
  ],
  [
    "the provider answering about a DIFFERENT number",
    {
      preOwnedNumbers: { "+14165550999": WILLOW_PN_SID },
      accountServices: [{ sid: WILLOW_MG_SID, numbers: ["+14165550999"] }],
    },
    { ok: false, reason: "number_not_owned_by_account" },
  ],
  [
    "the number in ANOTHER service, named only safely",
    owning(HELD_ELSEWHERE),
    {
      ok: false,
      reason: "number_in_other_service",
      discovered: { association: "in_other_service", safeServiceIds: [`MG…${OTHER_MG_SID.slice(-4)}`] },
    },
  ],
  [
    "the number in NO service",
    owning([NOT_HELD]),
    { reason: "number_not_in_named_service", discovered: { association: "not_associated", safeServiceIds: [] } },
  ],
  [
    "a FAILED census page (never false absence)",
    owning(HELD_ELSEWHERE, { servicePageSize: 1, failServicePage: 2 }),
    { ok: false, result: "failed", reason: "provider_unavailable" },
  ],
  [
    "a 200 census page whose CONTENT is unreadable",
    owning(HELD_ELSEWHERE, { servicePageSize: 1, unparseableServicePage: 2 }),
    { reason: "number_association_unavailable", discovered: { association: "unavailable" }, retryable: true },
  ],
  [
    "a 401 during the census (NON-retryable)",
    { ...ownedAndAssociated(), membershipProbeFails: true, failServicePageCode: "provider_unauthorized" },
    {
      ok: false,
      result: "failed",
      reason: "provider_unauthorized",
      retryable: false,
    },
    { lastErrorCode: "provider_unauthorized" },
  ],
  [
    "an unreadable membership probe",
    { ...ownedAndAssociated(), membershipProbeFails: true },
    { ok: false, reason: "provider_unavailable" },
    { status: "error" },
  ],
  [
    "contradictory associations (ambiguous)",
    owning(HELD_TWICE),
    {
      reason: "number_association_ambiguous",
      discovered: {
        association: "ambiguous",
        safeServiceIds: [expect.stringContaining("…"), expect.stringContaining("…")],
      },
    },
  ],
  [
    "an INCOMPATIBLE inbound webhook",
    owning([
      { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: "https://someone-else.test/hook", statusUrl: STATUS },
    ]),
    {
      ok: false,
      result: "failed",
      reason: "provider_configuration_required",
      retryable: false,
      configurationMismatch: ["inbound_webhook"],
    },
  ],
  [
    "both webhook and status callback missing",
    owning([{ sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: null, statusUrl: null }]),
    { reason: "provider_configuration_required", configurationMismatch: ["inbound_webhook", "status_callback"] },
  ],
  [
    "an unreadable service configuration",
    { ...ownedAndAssociated(), serviceConfigFails: "provider_unavailable" },
    { ok: false, result: "failed" },
  ],
];
describe("every refusal is truthful, never writes provider state, and parks a valid error code", () => {
  it.each(REFUSALS)("%s", async (_name, script, expected, row) => {
    useScript(script);
    const outcome = await adopt();
    expect(outcome).toMatchObject(expected);
    expect(JSON.stringify(outcome)).not.toContain("someone-else.test");
    expectNoProviderWrites();
    expect(provider.calls.testSend).toBe(0);
    const live = store.live(STUDIO_A)!;
    expect(live.status).not.toBe("active");
    expect(live.lastTestOkAt).toBeNull();
    expect(VALID_ERROR_CODES).toContain(live.lastErrorCode);
    if (row) expect(live).toMatchObject(row);
  });
  it("PAGINATION IS EXHAUSTED before absence is claimed", async () => {
    useScript(
      owning(
        [
          ...["1", "2", "3", "4"].map((d) => ({ sid: "MG" + d.repeat(32), numbers: [] })),
          { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] },
        ],
        { servicePageSize: 2 },
      ),
    );
    const outcome = await adopt();
    expect(provider.calls.servicePages).toBeGreaterThanOrEqual(3);
    expect(outcome).toMatchObject({ reason: "number_in_other_service" });
  });
  it.each<[string, unknown[]]>([
    ["an entry that is not an object", [HELD, null]],
    ["a missing SID", [HELD, { sid: null, numbers: [] }]],
    ["a malformed SID", [HELD, { sid: "MG-not-a-sid", numbers: [] }]],
    ["a mixed valid + malformed page", [HELD, { sid: "garbage", numbers: [] }, { sid: OTHER_MG_SID, numbers: [] }]],
    [
      "a malformed holder that would otherwise read as NOT_ASSOCIATED",
      [NOT_HELD, { sid: "MG-malformed-holder", numbers: [WILLOW_NUMBER] }],
    ],
  ])("%s fails the census closed as UNAVAILABLE", async (_name, services) => {
    useScript(owning(services as FakeProviderScript["accountServices"]));
    expect(await adopt()).toMatchObject({ ok: false, reason: "number_association_unavailable" });
    expect(provider.calls.testSend).toBe(0);
    expect(provider.calls.serviceConfigRead).toBe(0);
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });
});
describe("retry is idempotent", () => {
  it("adopting twice yields already_active and buys nothing", async () => {
    expect(await adopt()).toMatchObject({ result: "adopted" });
    expect(await adopt()).toMatchObject({ ok: true, result: "already_active" });
    expect(provider.calls.purchase).toBe(0);
    expect(store.rows).toHaveLength(1);
  });
  it("a retry after a parked failure refuses a DIFFERENT number, then reuses the claim and converges", async () => {
    withAssociated({ testSendFails: "provider_timeout" });
    expect(await adopt()).toMatchObject({ ok: false, result: "failed" });
    const key = store.live(STUDIO_A)!.claimKey;
    expect(await adopt({ phoneNumber: "+14165550222" })).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
    provider.script = ownedAndAssociated();
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
    expect(store.live(STUDIO_A)!.claimKey).toBe(key);
    expect(store.rows).toHaveLength(1);
    expect(provider.calls.purchase).toBe(0);
  });
});
describe("a competing or stale claim cannot take over", () => {
  it("a live claim EXCLUDES a second adoption, which performs no provider effect", async () => {
    await claimWillow();
    expect(await adopt()).toMatchObject({ ok: false, result: "in_progress" });
    expect(provider.calls.ownedLookup).toBe(0);
    expect(provider.calls.purchase).toBe(0);
  });
  it.each([
    ["at the provider test", "sendProvisioningTest", 1],
    ["AT THE OWNERSHIP READ (the adoption-only fence point)", "lookupOwnedNumber", 0],
  ] as const)("an adopter DISPLACED %s performs no further provider effect and reports lease_lost", async (_at, method, testSends) => {
    if (method === "sendProvisioningTest") {
      provider.sendProvisioningTest = displacedOnFirstCall(provider.sendProvisioningTest.bind(provider));
    } else {
      provider.lookupOwnedNumber = displacedOnFirstCall(provider.lookupOwnedNumber.bind(provider));
    }
    expect(await adopt()).toMatchObject({ result: "lease_lost" });
    expectNoProviderWrites();
    expect(provider.calls.testSend).toBe(testSends);
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });
});
describe("a provider-test failure NEVER produces ACTIVE", () => {
  it.each(["provider_timeout", "provider_rejected", "provider_unavailable"] as const)(
    "%s parks the identifiers without activating, and reports both verdicts",
    async (code) => {
      withAssociated({ testSendFails: code });
      const outcome = await adopt();
      expect(outcome).toMatchObject({
        ok: false,
        result: "failed",
        reason: code,
        parked: true,
        parkResult: "failed",
        identifiersRecorded: true,
        identifierResult: "provisioned_untested",
      });
      expect(store.live(STUDIO_A)).toMatchObject({
        status: "error",
        phoneNumberSid: WILLOW_PN_SID,
        lastTestOkAt: null,
      });
    },
  );
});
describe("the provisioning test proves THIS number is the sender", () => {
  it("another pool member can never satisfy the adopted-number test", async () => {
    const pool = { ...HELD, numbers: [WILLOW_NUMBER, POOL_NUMBER], inboundUrl: INBOUND, statusUrl: STATUS };
    useScript(owning([pool], { testSendFrom: POOL_NUMBER }));
    const seen = recordSends();
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
    expect(seen[0].fromPhoneNumber).toBe(WILLOW_NUMBER);
    expect(store.live(STUDIO_A)!.phoneNumber).toBe(WILLOW_NUMBER);
  });
  it("the provider rejecting the requested From fails closed", async () => {
    withAssociated({ rejectExplicitFrom: true });
    expect(await adopt()).toMatchObject({ ok: false, result: "failed" });
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
    expect(store.live(STUDIO_A)!.lastTestOkAt).toBeNull();
  });
  it("a CONTRADICTORY reported sender fails closed after one test, identifiers unproven", async () => {
    withAssociated({ reportContradictorySender: CONTRADICTORY_SENDER });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      ok: false,
      result: "failed",
      reason: "provider_test_sender_mismatch",
      identifierResult: "provisioned_untested",
    });
    expect(provider.calls.testSend).toBe(1);
    expect(store.live(STUDIO_A)).toMatchObject({ phoneNumberSid: WILLOW_PN_SID, lastTestOkAt: null });
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });
  it("an UNPOPULATED reported sender is not a failure", async () => {
    withAssociated({ testSendFromMissing: true });
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
  });
});
describe("ordinary purchase-new behaviour is unchanged", () => {
  it("the purchase path still buys exactly one number, activates, and never calls the adoption read", async () => {
    const outcome = await provisionStudioSmsSender({
      store,
      provider,
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: POOL_NUMBER,
      inboundWebhookUrl: INBOUND,
      statusCallbackUrl: STATUS,
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    });
    expect(outcome).toMatchObject({ ok: true, result: "activated" });
    expect(provider.calls.purchase).toBe(1);
    expect(provider.calls.ownedLookup).toBe(0);
    expect(store.live(STUDIO_A)!.status).toBe("active");
  });
});
describe("activation that commits with a lost response", () => {
  it("finalize COMMITS but the response is lost -> success, with no duplicate test or mutation", async () => {
    store.loseFinalizeResponse = true;
    const outcome = await adopt();
    expect(store.live(STUDIO_A)!.status).toBe("active");
    expect(outcome).toMatchObject({ ok: true, result: "already_active" });
    expect((outcome as { senderId: string }).senderId).toBe(store.live(STUDIO_A)!.id);
    expect(provider.calls.testSend).toBe(1);
    expectNoProviderWrites();
  });
  it("finalize returns invalid_input but NOTHING committed -> stays failed", async () => {
    store.failFinalizeWithoutCommitting = true;
    expect(await adopt()).toMatchObject({ ok: false, result: "failed", reason: "finalize_failed" });
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });
  it("fail() answering lease_lost on the recovery path stays lease_lost", async () => {
    store.loseFinalizeResponse = true;
    store.fail = async () => "lease_lost";
    expect(await adopt()).toMatchObject({ ok: false, result: "lease_lost" });
  });
});
describe("park and identifier-write verdicts travel with the outcome", () => {
  beforeEach(() => {
    withAssociated({ testSendFails: "provider_timeout" });
  });
  it.each(["invalid_input", "not_provisioning", "claim_not_found"] as const)(
    "fail() => %s is preserved distinctly, not shown as a parked failure",
    async (verdict) => {
      store.failReturns = verdict;
      expect(await adopt()).toMatchObject({
        ok: false,
        result: "failed",
        parked: false,
        parkResult: verdict,
      });
    },
  );
  it.each<[string, () => void, Record<string, unknown>]>([
    [
      "fail() => already_active (terminal SUCCESS)",
      () => (store.failReturns = "already_active"),
      { ok: true, result: "already_active" },
    ],
    ["fail() => lease_lost", () => (store.failReturns = "lease_lost"), { ok: false, result: "lease_lost" }],
    ["finalize => lease_lost", () => (store.failReturnsFinalize = "lease_lost"), { ok: false, result: "lease_lost" }],
    [
      "finalize => not_provisioning",
      () => (store.failReturnsFinalize = "not_provisioning"),
      { identifiersRecorded: false, identifierResult: "not_provisioning" },
    ],
    [
      "unacknowledged identifiers AND park",
      () => {
        store.failFinalizeWithoutCommitting = true;
        store.failReturns = "invalid_input";
      },
      {
        parked: false,
        parkResult: "invalid_input",
        identifiersRecorded: false,
        identifierResult: "invalid_input",
      },
    ],
  ])("%s is preserved distinctly in the outcome", async (_name, arrange, expected) => {
    arrange();
    expect(await adopt()).toMatchObject(expected);
  });
  it("an unacknowledged park is NOT presented as retry-safe truth", async () => {
    store.failReturns = "invalid_input";
    expect(await adopt()).toMatchObject({ retryable: true, parked: false });
    expect(store.live(STUDIO_A)!.status).toBe("provisioning");
    store.failReturns = null;
    expect(await adopt()).toMatchObject({ result: "in_progress" });
  });
  it("identifier recording UNACKNOWLEDGED -> the caller sees that", async () => {
    store.failFinalizeWithoutCommitting = true;
    expect(await adopt()).toMatchObject({
      ok: false,
      identifiersRecorded: false,
      identifierResult: "invalid_input",
    });
    expect(store.live(STUDIO_A)!.phoneNumberSid).toBeNull();
  });
});
