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

const MEMBERS: Membership[] = [
  { userId: OWNER_A, studioId: STUDIO_A, role: "owner" },
  { userId: STAFF_A, studioId: STUDIO_A, role: "practitioner" },
  { userId: OWNER_B, studioId: STUDIO_B, role: "owner" },
];

let provider: FakeSmsProvisioningProvider;
let store: InMemoryProvisioningStore;

const INBOUND = "https://hone.care/api/twilio/inbound-sms";
const STATUS = "https://hone.care/api/twilio/message-status";

function ownedAndAssociated(): FakeProviderScript {
  return {
    preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
    accountServices: [
      { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: INBOUND, statusUrl: STATUS },
    ],
  };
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

beforeEach(() => {
  provider = new FakeSmsProvisioningProvider(ownedAndAssociated());
  store = new InMemoryProvisioningStore(MEMBERS);
});

describe("1 + 8. an already-owned number enters the 0191 lifecycle", () => {
  it("adopts, and the row reaches ACTIVE through the ordinary finalize path", async () => {
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: true, result: "adopted", phoneNumber: WILLOW_NUMBER });

    const row = store.live(STUDIO_A)!;
    expect(row.status).toBe("active");
    expect(row.phoneNumberSid).toBe(WILLOW_PN_SID);
    expect(row.messagingServiceSid).toBe(WILLOW_MG_SID);
    expect(row.phoneNumber).toBe(WILLOW_NUMBER);
    expect(row.lastTestOkAt).not.toBeNull();
  });

  it("uses the SAME claim authority: the number is bound write-once", async () => {
    await adopt();
    expect(store.live(STUDIO_A)!.claimedPhoneNumber).toBe(WILLOW_NUMBER);
  });
});

describe("2. NO PURCHASE — the assertion that protects real money", () => {
  it("purchaseNumber is never called on the happy path", async () => {
    await adopt();
    expect(provider.calls.purchase).toBe(0);
  });

  it("no messaging service is created and no number is attached or moved", async () => {
    await adopt();
    expect(provider.calls.createService).toBe(0);
    expect(provider.calls.attach).toBe(0);
  });

  it("the availability/search path is never entered", async () => {
    await adopt();
    expect(provider.calls.search).toBe(0);
    expect(provider.calls.availability).toBe(0);
  });

  it("purchase stays at zero on EVERY refusal path too", async () => {
    const cases: Array<{ name: string; script: FakeProviderScript }> = [
      { name: "not owned", script: { preOwnedNumbers: {} } },
      {
        name: "wrong service",
        script: {
          preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
          accountServices: [{ sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] }],
        },
      },
      {
        name: "census unavailable",
        script: { ...ownedAndAssociated(), membershipProbeFails: true },
      },
      {
        name: "webhook mismatch",
        script: {
          preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
          accountServices: [
            { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: "https://someone-else.test/hook", statusUrl: STATUS },
          ],
        },
      },
    ];
    for (const c of cases) {
      provider = new FakeSmsProvisioningProvider(c.script);
      store = new InMemoryProvisioningStore(MEMBERS);
      await adopt();
      expect(provider.calls.purchase, c.name).toBe(0);
      expect(provider.calls.attach, c.name).toBe(0);
    }
  });
});

describe("3. wrong account / wrong resource is refused", () => {
  it("a number this account does not own is refused, never bought", async () => {
    provider = new FakeSmsProvisioningProvider({ preOwnedNumbers: {} });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      ok: false,
      result: "failed",
      reason: "number_not_owned_by_account",
      retryable: false,
    });
    expect(provider.calls.purchase).toBe(0);
    expect(store.live(STUDIO_A)!.status).toBe("error");
  });

  it("the provider answering about a DIFFERENT number is refused", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { "+14165550999": WILLOW_PN_SID },
      accountServices: [{ sid: WILLOW_MG_SID, numbers: ["+14165550999"] }],
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, reason: "number_not_owned_by_account" });
  });

  it("a non-owner is refused before any provider call", async () => {
    const outcome = await adopt({ actorUserId: STAFF_A });
    expect(outcome).toMatchObject({ ok: false, result: "refused", reason: "not_owner" });
    expect(provider.calls.ownedLookup).toBe(0);
    expect(provider.calls.purchase).toBe(0);
  });

  it("cross-studio is refused before any provider call", async () => {
    const outcome = await adopt({ actorUserId: OWNER_B });
    expect(outcome).toMatchObject({ ok: false, result: "refused", reason: "not_a_member" });
    expect(provider.calls.ownedLookup).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });
});

describe("2 + 4. DECISION 2 — the association census is complete and truthful", () => {
  it("number in ANOTHER service: refused, and the refusal NAMES it (safely)", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [
        { sid: WILLOW_MG_SID, numbers: [] },
        { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] },
      ],
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      ok: false,
      reason: "number_in_other_service",
      discovered: { association: "in_other_service" },
    });
    const ids = (outcome as { discovered: { safeServiceIds: string[] } }).discovered.safeServiceIds;
    expect(ids).toHaveLength(1);
    expect(ids[0]).toBe(`MG…${OTHER_MG_SID.slice(-4)}`);
    expect(ids[0]).not.toBe(OTHER_MG_SID);
    expect(provider.calls.attach).toBe(0);
  });

  it("number in NO service: NOT_ASSOCIATED, still refused, still never attached", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [{ sid: WILLOW_MG_SID, numbers: [] }],
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      reason: "number_not_in_named_service",
      discovered: { association: "not_associated", safeServiceIds: [] },
    });
    expect(provider.calls.attach).toBe(0);
  });

  it("PAGINATION IS EXHAUSTED before absence is claimed", async () => {
    const services = [
      { sid: "MG" + "1".repeat(32), numbers: [] },
      { sid: "MG" + "2".repeat(32), numbers: [] },
      { sid: "MG" + "3".repeat(32), numbers: [] },
      { sid: "MG" + "4".repeat(32), numbers: [] },
      { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] },
    ];
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: services,
      servicePageSize: 2,
    });
    const outcome = await adopt();
    expect(provider.calls.servicePages).toBeGreaterThanOrEqual(3);
    expect(outcome).toMatchObject({ reason: "number_in_other_service" });
  });

  it("a FAILED page is UNAVAILABLE, never false absence", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [
        { sid: WILLOW_MG_SID, numbers: [] },
        { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] },
      ],
      servicePageSize: 1,
      failServicePage: 2,
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "failed", reason: "provider_unavailable" });
    expect((outcome as { reason: string }).reason).not.toBe("number_not_in_named_service");
    expect(provider.calls.attach).toBe(0);
  });

  it("4b. a 200 page whose CONTENT is unreadable is still a census gap", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [
        { sid: WILLOW_MG_SID, numbers: [] },
        { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] },
      ],
      servicePageSize: 1,
      unparseableServicePage: 2,
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      reason: "number_association_unavailable",
      discovered: { association: "unavailable" },
      retryable: true,
    });
  });

  it("4c. a 401 during the census is NON-retryable, not a retryable gap", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      membershipProbeFails: true,
      failServicePageCode: "provider_unauthorized",
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      ok: false,
      result: "failed",
      reason: "provider_unauthorized",
      retryable: false,
    });
    expect(store.live(STUDIO_A)!.lastErrorCode).toBe("provider_unauthorized");
  });

  it("an unreadable membership probe keeps its provider classification", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      membershipProbeFails: true,
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, reason: "provider_unavailable" });
    expect(store.live(STUDIO_A)!.status).toBe("error");
  });

  it("contradictory associations FAIL CLOSED as ambiguous", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [
        { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER] },
        { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] },
      ],
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      reason: "number_association_ambiguous",
      discovered: { association: "ambiguous" },
    });
    const ids = (outcome as { discovered: { safeServiceIds: string[] } }).discovered.safeServiceIds;
    expect(ids).toHaveLength(2);
    expect(ids.every((i) => i.includes("…"))).toBe(true);
    expect(provider.calls.attach).toBe(0);
    expect(provider.calls.testSend).toBe(0);
  });
});

describe("1. DECISION 1 — adoption inspects configuration and NEVER writes it", () => {
  it("an INCOMPATIBLE webhook yields provider_configuration_required", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [
        { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: "https://someone-else.test/hook", statusUrl: STATUS },
      ],
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      ok: false,
      result: "failed",
      reason: "provider_configuration_required",
      retryable: false,
      configurationMismatch: ["inbound_webhook"],
    });
  });

  it("both mismatches are reported, and no URL is echoed back", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [{ sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: null, statusUrl: null }],
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      reason: "provider_configuration_required",
      configurationMismatch: ["inbound_webhook", "status_callback"],
    });
    expect(JSON.stringify(outcome)).not.toContain("someone-else.test");
  });

  it("an incompatible webhook causes ZERO provider writes", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [{ sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: "https://x.test/h", statusUrl: STATUS }],
    });
    await adopt();
    expect(provider.calls.inboundWebhook).toBe(0);
    expect(provider.calls.statusCallback).toBe(0);
    expect(provider.calls.attach).toBe(0);
    expect(provider.calls.purchase).toBe(0);
    expect(provider.calls.createService).toBe(0);
    expect(provider.calls.testSend).toBe(0);
  });

  it("a mismatch never creates ACTIVE state", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [{ sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: null, statusUrl: null }],
    });
    await adopt();
    const row = store.live(STUDIO_A)!;
    expect(row.status).not.toBe("active");
    expect(row.lastTestOkAt).toBeNull();
  });

  it("a COMPATIBLE service is adopted WITHOUT any configuration write", async () => {
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: true, result: "adopted" });
    expect(provider.calls.inboundWebhook).toBe(0);
    expect(provider.calls.statusCallback).toBe(0);
  });

  it("an unreadable configuration refuses rather than assuming compatibility", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      serviceConfigFails: "provider_unavailable",
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    expect(provider.calls.testSend).toBe(0);
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });
});

describe("5. retry is idempotent", () => {
  it("adopting twice yields already_active and buys nothing", async () => {
    const first = await adopt();
    expect(first).toMatchObject({ result: "adopted" });

    const second = await adopt();
    expect(second).toMatchObject({ ok: true, result: "already_active" });
    expect(provider.calls.purchase).toBe(0);
    expect(store.rows).toHaveLength(1);
  });

  it("a retry after a parked failure reuses the claim and converges", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      testSendFails: "provider_timeout",
    });
    const first = await adopt();
    expect(first).toMatchObject({ ok: false, result: "failed" });
    const parked = store.live(STUDIO_A)!;
    expect(parked.status).toBe("error");
    expect(parked.phoneNumberSid).toBe(WILLOW_PN_SID);
    expect(parked.lastTestOkAt).toBeNull();

    provider.script = ownedAndAssociated();
    const key = parked.claimKey;
    const second = await adopt();
    expect(second).toMatchObject({ ok: true, result: "adopted" });
    expect(store.live(STUDIO_A)!.claimKey).toBe(key);
    expect(store.rows).toHaveLength(1);
    expect(provider.calls.purchase).toBe(0);
  });

  it("a retry carrying a DIFFERENT number is refused by the write-once binding", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      testSendFails: "provider_timeout",
    });
    await adopt();
    const outcome = await adopt({ phoneNumber: "+14165550222" });
    expect(outcome).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
  });
});

describe("6. a competing or stale claim cannot take over", () => {
  it("a live claim EXCLUDES a second adoption, which performs no provider effect", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      testSendFails: "provider_timeout",
    });
    const store2 = new InMemoryProvisioningStore(MEMBERS);
    store = store2;
    await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: null,
      phoneNumber: WILLOW_NUMBER,
    });

    const fresh = new FakeSmsProvisioningProvider(ownedAndAssociated());
    provider = fresh;
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "in_progress" });
    expect(fresh.calls.ownedLookup).toBe(0);
    expect(fresh.calls.purchase).toBe(0);
  });

  it("a DISPLACED adopter performs no further provider effect and reports lease_lost", async () => {
    let takenOver = false;
    const stalling = new FakeSmsProvisioningProvider(ownedAndAssociated());
    const original = stalling.sendProvisioningTest.bind(stalling);
    stalling.sendProvisioningTest = async (input) => {
      if (!takenOver) {
        takenOver = true;
        store.now += store.leaseMs + 1;
        await store.claim({
          studioId: STUDIO_A,
          actorUserId: OWNER_A,
          country: "CA",
          areaCode: null,
          phoneNumber: WILLOW_NUMBER,
        });
      }
      return original(input);
    };
    provider = stalling;

    const outcome = await adopt();
    expect(outcome).toMatchObject({ result: "lease_lost" });
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
    expect(stalling.calls.purchase).toBe(0);
  });

  it("displaced AT THE OWNERSHIP READ: the adoption-only fence point", async () => {
    const stalling = new FakeSmsProvisioningProvider(ownedAndAssociated());
    const originalLookup = stalling.lookupOwnedNumber.bind(stalling);
    let firstCall = true;
    stalling.lookupOwnedNumber = async (input) => {
      if (firstCall) {
        firstCall = false;
        store.now += store.leaseMs + 1;
        await store.claim({
          studioId: STUDIO_A,
          actorUserId: OWNER_A,
          country: "CA",
          areaCode: null,
          phoneNumber: WILLOW_NUMBER,
        });
      }
      return originalLookup(input);
    };
    provider = stalling;

    const outcome = await adopt();
    expect(outcome).toMatchObject({ result: "lease_lost" });
    expect(stalling.calls.inboundWebhook).toBe(0);
    expect(stalling.calls.statusCallback).toBe(0);
    expect(stalling.calls.testSend).toBe(0);
    expect(stalling.calls.purchase).toBe(0);
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });

  it("every provider call runs through the fence", async () => {
    await adopt();
    expect(store.fenceCalls).toHaveLength(3);
    expect(store.fenceCalls.every((c) => c.phoneNumber === WILLOW_NUMBER)).toBe(true);
    expect(store.fenceCalls.every((c) => c.granted)).toBe(true);
  });
});

describe("7. a provider-test failure NEVER produces ACTIVE", () => {
  it("a failed test parks the identifiers without activating", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      testSendFails: "provider_rejected",
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "failed" });

    const row = store.live(STUDIO_A)!;
    expect(row.status).not.toBe("active");
    expect(row.lastTestOkAt).toBeNull();
    expect(row.phoneNumberSid).toBe(WILLOW_PN_SID);
  });

  it("adoption has no path that finalizes with testOk true after a failed test", async () => {
    for (const code of ["provider_timeout", "provider_rejected", "provider_unavailable"] as const) {
      provider = new FakeSmsProvisioningProvider({ ...ownedAndAssociated(), testSendFails: code });
      store = new InMemoryProvisioningStore(MEMBERS);
      await adopt();
      expect(store.live(STUDIO_A)!.status, code).not.toBe("active");
    }
  });

});

describe("10. ordinary purchase-new behaviour is unchanged", () => {
  it("the purchase path still buys exactly one number and activates", async () => {
    const outcome = await provisionStudioSmsSender({
      store,
      provider,
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: "+14165550777",
      inboundWebhookUrl: INBOUND,
      statusCallbackUrl: STATUS,
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    });
    expect(outcome).toMatchObject({ ok: true, result: "activated" });
    expect(provider.calls.purchase).toBe(1);
    expect(store.live(STUDIO_A)!.status).toBe("active");
  });

  it("the purchase path never calls the adoption read", async () => {
    await provisionStudioSmsSender({
      store,
      provider,
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: "+14165550777",
      inboundWebhookUrl: INBOUND,
      statusCallbackUrl: STATUS,
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    });
    expect(provider.calls.ownedLookup).toBe(0);
  });
});

describe("CODEX P2 — activation that commits with a lost response", () => {
  it("1. finalize succeeds normally -> adopted", async () => {
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: true, result: "adopted" });
    expect(store.live(STUDIO_A)!.status).toBe("active");
  });

  it("2. finalize COMMITS but the response is lost -> success, not failure", async () => {
    store.loseFinalizeResponse = true;
    const outcome = await adopt();

    expect(store.live(STUDIO_A)!.status).toBe("active");
    expect(outcome).toMatchObject({ ok: true, result: "already_active" });
    expect((outcome as { senderId: string }).senderId).toBe(store.live(STUDIO_A)!.id);
  });

  it("3. finalize genuinely fails and the park lands -> stays failed", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      testSendFails: "provider_rejected",
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    expect(store.live(STUDIO_A)!.status).toBe("error");
  });

  it("3b. finalize returns invalid_input but NOTHING committed -> stays failed", async () => {
    store.failFinalizeWithoutCommitting = true;
    const outcome = await adopt();
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
    expect(outcome).toMatchObject({ ok: false, result: "failed", reason: "finalize_failed" });
  });

  it("4. fail() answers lease_lost -> stays lease_lost", async () => {
    store.loseFinalizeResponse = true;
    store.fail = async () => "lease_lost";
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
  });

  it("5. no duplicate provider test on the recovery path", async () => {
    store.loseFinalizeResponse = true;
    await adopt();
    expect(provider.calls.testSend).toBe(1);
  });

  it("6 + 7. recovery performs no purchase and no configuration mutation", async () => {
    store.loseFinalizeResponse = true;
    await adopt();
    expect(provider.calls.purchase).toBe(0);
    expect(provider.calls.createService).toBe(0);
    expect(provider.calls.attach).toBe(0);
    expect(provider.calls.inboundWebhook).toBe(0);
    expect(provider.calls.statusCallback).toBe(0);
  });
});

describe("CODEX P2-1 — the canonical number is derived once", () => {
  const PADDED = `  ${WILLOW_NUMBER}  `;

  it("1. a canonical E.164 works", async () => {
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
  });

  it("2. the SAME number with surrounding whitespace behaves identically", async () => {
    const outcome = await adopt({ phoneNumber: PADDED });
    expect(outcome).toMatchObject({ ok: true, result: "adopted" });
    expect(store.live(STUDIO_A)!.status).toBe("active");
  });

  it("3. claim and lease agree on ONE value", async () => {
    await adopt({ phoneNumber: PADDED });
    const row = store.live(STUDIO_A)!;
    expect(row.claimedPhoneNumber).toBe(WILLOW_NUMBER);
    expect(store.fenceCalls.length).toBeGreaterThan(0);
    expect(store.fenceCalls.every((c) => c.phoneNumber === WILLOW_NUMBER)).toBe(true);
  });

  it("4. the provider lookup receives the canonical value", async () => {
    const seen: string[] = [];
    const inner = provider.lookupOwnedNumber.bind(provider);
    provider.lookupOwnedNumber = async (input) => {
      seen.push(input.phoneNumber);
      return inner(input);
    };
    await adopt({ phoneNumber: PADDED });
    expect(seen).toEqual([WILLOW_NUMBER]);
  });

  it("5. a genuinely invalid number is still refused, never coerced", async () => {
    for (const bad of ["4165550100", "+1 416 555 0100", "not-a-number", "  ", "+0123456789"]) {
      store = new InMemoryProvisioningStore(MEMBERS);
      provider = new FakeSmsProvisioningProvider(ownedAndAssociated());
      const outcome = await adopt({ phoneNumber: bad });
      expect(outcome.ok, bad).toBe(false);
      expect(provider.calls.purchase, bad).toBe(0);
    }
  });

  it("6. the finalized row records the canonical value", async () => {
    await adopt({ phoneNumber: PADDED });
    expect(store.live(STUDIO_A)!.phoneNumber).toBe(WILLOW_NUMBER);
  });
});

describe("CODEX P2-2 — malformed service entries fail the census closed", () => {
  const withEntries = (services: unknown[]): FakeProviderScript => ({
    preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
    accountServices: services as FakeProviderScript["accountServices"],
  });

  it("1. an all-valid page still works", async () => {
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
  });

  it("2. an entry that is not an object -> UNAVAILABLE", async () => {
    provider = new FakeSmsProvisioningProvider(
      withEntries([{ sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER] }, null]),
    );
    expect(await adopt()).toMatchObject({ reason: "number_association_unavailable" });
  });

  it("3. a missing SID -> UNAVAILABLE", async () => {
    provider = new FakeSmsProvisioningProvider(
      withEntries([{ sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER] }, { sid: null, numbers: [] }]),
    );
    expect(await adopt()).toMatchObject({ reason: "number_association_unavailable" });
  });

  it("4. a malformed SID -> UNAVAILABLE", async () => {
    provider = new FakeSmsProvisioningProvider(
      withEntries([{ sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER] }, { sid: "MG-not-a-sid", numbers: [] }]),
    );
    expect(await adopt()).toMatchObject({ reason: "number_association_unavailable" });
  });

  it("5. a mixed valid + malformed page -> UNAVAILABLE, not a partial verdict", async () => {
    provider = new FakeSmsProvisioningProvider(
      withEntries([
        { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER] },
        { sid: "garbage", numbers: [] },
        { sid: OTHER_MG_SID, numbers: [] },
      ]),
    );
    const outcome = await adopt();
    expect(outcome).toMatchObject({ reason: "number_association_unavailable" });
    expect(outcome.ok).toBe(false);
  });

  it("6. THE DEFECT: a malformed entry can never yield NOT_ASSOCIATED", async () => {
    provider = new FakeSmsProvisioningProvider(
      withEntries([
        { sid: WILLOW_MG_SID, numbers: [] },
        { sid: "MG-malformed-holder", numbers: [WILLOW_NUMBER] },
      ]),
    );
    const outcome = await adopt();
    expect((outcome as { reason: string }).reason).not.toBe("number_not_in_named_service");
    expect(outcome).toMatchObject({ reason: "number_association_unavailable" });
  });

  it("7. a malformed entry never lets adoption proceed", async () => {
    provider = new FakeSmsProvisioningProvider(
      withEntries([{ sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER] }, { sid: "bad", numbers: [] }]),
    );
    await adopt();
    expect(provider.calls.testSend).toBe(0);
    expect(provider.calls.serviceConfigRead).toBe(0);
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });
});

describe("CODEX P2-A — activation evidence is about THIS number", () => {

  it("1. a single-sender service: the adopted number is the sender -> adopted", async () => {
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
    expect(store.live(STUDIO_A)!.status).toBe("active");
  });

  it("2. a MULTI-SENDER service cannot substitute another sender", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [
        {
          sid: WILLOW_MG_SID,
          numbers: [WILLOW_NUMBER, "+14165550777"],
          inboundUrl: INBOUND,
          statusUrl: STATUS,
        },
      ],
      testSendFrom: "+14165550777",
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: true, result: "adopted" });
    expect(store.live(STUDIO_A)!.phoneNumber).toBe(WILLOW_NUMBER);
  });

  it("3. a number NOT in the service's sender pool is refused by the provider", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [
        { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: INBOUND, statusUrl: STATUS },
      ],
      rejectExplicitFrom: true,
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });

  it("4. a CONTRADICTORY reported sender still fails closed", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      reportContradictorySender: "+14165550888",
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });

  it("5. an UNPOPULATED reported sender is no longer a failure", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      testSendFromMissing: true,
    });
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
  });

  it("6. the verification causes NO second provider test", async () => {
    await adopt();
    expect(provider.calls.testSend).toBe(1);
  });

  it("6b. a contradiction sends one test and records identifiers, unproven", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      reportContradictorySender: "+14165550888",
    });
    await adopt();
    expect(provider.calls.testSend).toBe(1);
    expect(store.live(STUDIO_A)!.phoneNumberSid).toBe(WILLOW_PN_SID);
    expect(store.live(STUDIO_A)!.lastTestOkAt).toBeNull();
  });
});

describe("CODEX P2-B — no adoption-only string reaches last_error_code", () => {
  const VALID: string[] = [
    ...PROVIDER_ERROR_CODES,
    "finalize_failed",
    "finalize_conflict",
    "lease_lost",
  ];

  const REFUSALS: Array<[string, FakeProviderScript]> = [
    ["number_not_owned_by_account", { preOwnedNumbers: {} }],
    [
      "number_in_other_service",
      {
        preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
        accountServices: [
          { sid: WILLOW_MG_SID, numbers: [] },
          { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] },
        ],
      },
    ],
    [
      "number_not_in_named_service",
      {
        preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
        accountServices: [{ sid: WILLOW_MG_SID, numbers: [] }],
      },
    ],
    [
      "number_association_ambiguous",
      {
        preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
        accountServices: [
          { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER] },
          { sid: OTHER_MG_SID, numbers: [WILLOW_NUMBER] },
        ],
      },
    ],
    [
      "number_association_unavailable",
      {
        preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
        accountServices: [{ sid: WILLOW_MG_SID, numbers: [] }, { sid: OTHER_MG_SID, numbers: [] }],
        servicePageSize: 1,
        unparseableServicePage: 2,
      },
    ],
    [
      "provider_configuration_required",
      {
        preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
        accountServices: [
          { sid: WILLOW_MG_SID, numbers: [WILLOW_NUMBER], inboundUrl: null, statusUrl: null },
        ],
      },
    ],
  ];

  for (const [reason, script] of REFUSALS) {
    it(`${reason} persists a VALID store error code`, async () => {
      provider = new FakeSmsProvisioningProvider(script);
      store = new InMemoryProvisioningStore(MEMBERS);
      const outcome = await adopt();

      expect((outcome as { reason?: string }).reason).toBe(reason);

      const persisted = store.live(STUDIO_A)?.lastErrorCode;
      expect(persisted, `${reason} persisted "${persisted}"`).not.toBeNull();
      expect(VALID, `${reason} persisted "${persisted}"`).toContain(persisted);
    });
  }
});

describe("CODEX P2 — the provisioning test names its sender", () => {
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

  it("1. sends BOTH the expected service and the exact canonical From", async () => {
    const seen = recordSends();
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
    expect(seen).toEqual([
      { messagingServiceSid: WILLOW_MG_SID, fromPhoneNumber: WILLOW_NUMBER },
    ]);
  });

  it("2. a whitespace-padded input still sends the CANONICAL From", async () => {
    const seen = recordSends();
    await adopt({ phoneNumber: `  ${WILLOW_NUMBER}  ` });
    expect(seen[0].fromPhoneNumber).toBe(WILLOW_NUMBER);
  });

  it("3. another pool member can never satisfy the adopted-number test", async () => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [WILLOW_NUMBER]: WILLOW_PN_SID },
      accountServices: [
        {
          sid: WILLOW_MG_SID,
          numbers: [WILLOW_NUMBER, "+14165550777"],
          inboundUrl: INBOUND,
          statusUrl: STATUS,
        },
      ],
      testSendFrom: "+14165550777",
    });
    const seen = recordSends();
    const outcome = await adopt();
    expect(seen[0].fromPhoneNumber).toBe(WILLOW_NUMBER);
    expect(outcome).toMatchObject({ ok: true, result: "adopted" });
    expect(store.live(STUDIO_A)!.phoneNumber).toBe(WILLOW_NUMBER);
  });

  it("4. the provider rejecting the requested From fails closed", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      rejectExplicitFrom: true,
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
    expect(store.live(STUDIO_A)!.lastTestOkAt).toBeNull();
  });

  it("5. an invalid adopted number never reaches the provider test", async () => {
    for (const bad of ["4165550100", "  ", "not-a-number"]) {
      provider = new FakeSmsProvisioningProvider(ownedAndAssociated());
      store = new InMemoryProvisioningStore(MEMBERS);
      const outcome = await adopt({ phoneNumber: bad });
      expect(outcome.ok, bad).toBe(false);
      expect(provider.calls.testSend, bad).toBe(0);
    }
  });

  it("6. exactly one provisioning test message is sent", async () => {
    await adopt();
    expect(provider.calls.testSend).toBe(1);
  });

  it("7. an unpopulated response sender is NOT a failure any more", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      testSendFromMissing: true,
    });
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
  });

  it("8. a CONTRADICTORY reported sender still fails closed", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      reportContradictorySender: "+14165550888",
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    expect(store.live(STUDIO_A)!.status).not.toBe("active");
  });
});

describe("CODEX P2 — an unacknowledged park stays visible", () => {
  function failingProvider() {
    return new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      testSendFails: "provider_timeout",
    });
  }

  it("1. provider failure + acknowledged park -> ordinary parked failure", async () => {
    provider = failingProvider();
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      ok: false,
      result: "failed",
      reason: "provider_timeout",
      parked: true,
      parkResult: "failed",
    });
    expect(store.live(STUDIO_A)!.status).toBe("error");
  });

  for (const verdict of ["invalid_input", "not_provisioning", "claim_not_found"] as const) {
    it(`fail() => ${verdict} is preserved distinctly, not shown as a parked failure`, async () => {
      provider = failingProvider();
      store.failReturns = verdict;
      const outcome = await adopt();
      expect(outcome).toMatchObject({
        ok: false,
        result: "failed",
        parked: false,
        parkResult: verdict,
      });
    });
  }

  it("5. fail() => already_active remains terminal SUCCESS", async () => {
    provider = failingProvider();
    store.failReturns = "already_active";
    expect(await adopt()).toMatchObject({ ok: true, result: "already_active" });
  });

  it("6. fail() => lease_lost remains lease_lost", async () => {
    provider = failingProvider();
    store.failReturns = "lease_lost";
    expect(await adopt()).toMatchObject({ ok: false, result: "lease_lost" });
  });

  it("7. an unacknowledged park is NOT presented as retry-safe truth", async () => {
    provider = failingProvider();
    store.failReturns = "invalid_input";
    const outcome = await adopt();
    expect(outcome).toMatchObject({ retryable: true, parked: false });

    expect(store.live(STUDIO_A)!.status).toBe("provisioning");

    store.failReturns = null;
    const retry = await adopt();
    expect(retry).toMatchObject({ result: "in_progress" });
  });

  it("8. every refusal path also reports its parking verdict", async () => {
    provider = new FakeSmsProvisioningProvider({ preOwnedNumbers: {} });
    const outcome = await adopt();
    expect(outcome).toMatchObject({ reason: "number_not_owned_by_account", parked: true });
  });
});

describe("the identifier-write verdict travels too", () => {
  const failingTest = () =>
    new FakeSmsProvisioningProvider({ ...ownedAndAssociated(), testSendFails: "provider_timeout" });

  it("1. identifiers recorded, then a provider failure -> verdict retained", async () => {
    provider = failingTest();
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      ok: false,
      result: "failed",
      reason: "provider_timeout",
      identifiersRecorded: true,
      identifierResult: "provisioned_untested",
    });
    expect(store.live(STUDIO_A)!.phoneNumberSid).toBe(WILLOW_PN_SID);
  });

  it("2. identifier recording UNACKNOWLEDGED -> the caller sees that", async () => {
    provider = failingTest();
    store.failFinalizeWithoutCommitting = true;
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      ok: false,
      identifiersRecorded: false,
      identifierResult: "invalid_input",
    });
    expect(store.live(STUDIO_A)!.phoneNumberSid).toBeNull();
  });

  it("3. a materially non-success identifier verdict is preserved", async () => {
    provider = failingTest();
    store.failReturnsFinalize = "not_provisioning";
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      identifiersRecorded: false,
      identifierResult: "not_provisioning",
    });
  });

  it("4. already_active still wins as terminal SUCCESS", async () => {
    provider = failingTest();
    store.failReturns = "already_active";
    expect(await adopt()).toMatchObject({ ok: true, result: "already_active" });
  });

  it("5. lease_lost still wins as lease_lost", async () => {
    provider = failingTest();
    store.failReturnsFinalize = "lease_lost";
    expect(await adopt()).toMatchObject({ ok: false, result: "lease_lost" });
  });

  it("6. parkResult and identifierResult are BOTH represented, truthfully", async () => {
    provider = failingTest();
    store.failFinalizeWithoutCommitting = true;
    store.failReturns = "invalid_input";
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      parked: false,
      parkResult: "invalid_input",
      identifiersRecorded: false,
      identifierResult: "invalid_input",
    });
  });

  it("7. a refusal that never attempted a write reports null, not false-with-a-verdict", async () => {
    provider = new FakeSmsProvisioningProvider({ preOwnedNumbers: {} });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      reason: "number_not_owned_by_account",
      identifiersRecorded: false,
      identifierResult: null,
    });
  });

  it("8. the sender-mismatch path carries its identifier verdict too", async () => {
    provider = new FakeSmsProvisioningProvider({
      ...ownedAndAssociated(),
      reportContradictorySender: "+14165550888",
    });
    const outcome = await adopt();
    expect(outcome).toMatchObject({
      reason: "provider_test_sender_mismatch",
      identifierResult: "provisioned_untested",
    });
  });
});
