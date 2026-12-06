import { beforeEach, describe, expect, it } from "vitest";
import {
  provisionStudioSmsSender,
  type ClaimRow,
  type FailResult,
  type FinalizeResult,
  type ProvisioningStore,
} from "@/lib/sms/provisioning";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import {
  BILLABLE_OR_MUTATING_EFFECTS,
  FENCED_PROVIDER_OPERATIONS,
} from "@/lib/sms/provider/fenced";

const STUDIO = "studio-a";
const OWNER = "owner-a";
const CHOSEN = "+14165550100";
const CLAIM_KEY = `hone-sms-${"a".repeat(32)}`;

const STALE = 7;
const LIVE = 8;

type WriteRecord = { call: "finalize" | "fail"; generation: number; result: string };

class TakeoverStore implements ProvisioningStore {
  writes: WriteRecord[] = [];
  fenceChecks = 0;

  constructor(
    private readonly allowChecks: number,
    private readonly generation: number = STALE,
  ) {}

  async claim(): Promise<ClaimRow> {
    return {
      result: "claimed",
      senderId: "sender-1",
      claimKey: CLAIM_KEY,
      senderStatus: "provisioning",
      leaseGeneration: this.generation,
    };
  }

  async finalize(input: { leaseGeneration: number }): Promise<FinalizeResult> {
    const result: FinalizeResult =
      input.leaseGeneration === LIVE ? "activated" : "lease_lost";
    this.writes.push({ call: "finalize", generation: input.leaseGeneration, result });
    return result;
  }

  async fail(input: { leaseGeneration: number }): Promise<FailResult> {
    const result: FailResult =
      input.leaseGeneration === LIVE ? "failed" : "lease_lost";
    this.writes.push({ call: "fail", generation: input.leaseGeneration, result });
    return result;
  }

  async renewLease(): Promise<boolean> {
    this.fenceChecks += 1;
    return this.fenceChecks <= this.allowChecks;
  }

  landedWrites(): WriteRecord[] {
    return this.writes.filter((w) => w.result !== "lease_lost");
  }
}

let provider: FakeSmsProvisioningProvider;

beforeEach(() => {
  provider = new FakeSmsProvisioningProvider();
  provider.reset();
});

function providerEffects(p: FakeSmsProvisioningProvider): number {
  return (
    p.calls.purchase +
    p.calls.createService +
    p.calls.attach +
    p.calls.inboundWebhook +
    p.calls.statusCallback +
    p.calls.testSend
  );
}

function run(store: ProvisioningStore) {
  return provisionStudioSmsSender({
    store,
    provider,
    studioId: STUDIO,
    actorUserId: OWNER,
    country: "CA",
    areaCode: "416",
    phoneNumber: CHOSEN,
    inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
    statusCallbackUrl: "https://hone.care/api/twilio/status",
    testDestination: "+14165559999",
    serviceLabel: "Studio A",
    testBody: "Hone provisioning test.",
  });
}

const PURCHASE_PATH_OPERATIONS = [
  "lookupResourcesByClaim",
  "isNumberAvailable",
  "purchaseNumber",
  "createMessagingService",
  "attachNumberToService",
  "configureInboundWebhook",
  "configureStatusCallback",
  "sendProvisioningTest",
] as const;

const ADOPTION_PATH_ONLY_OPERATIONS = [
  "lookupOwnedNumber",
  "readMessagingServiceConfig",
] as const;

const POINTS: Array<{ name: string; allow: number; effectsExpected: number }> = [
  { name: "before reconcile", allow: 0, effectsExpected: 0 },
  { name: "before exact number availability", allow: 1, effectsExpected: 0 },
  { name: "before purchase", allow: 2, effectsExpected: 0 },
  { name: "after purchase / before service create", allow: 3, effectsExpected: 1 },
  { name: "after service create / before attach", allow: 4, effectsExpected: 2 },
  { name: "after attach / before inbound webhook", allow: 5, effectsExpected: 3 },
  { name: "before status callback", allow: 6, effectsExpected: 4 },
  { name: "before provider test", allow: 7, effectsExpected: 5 },
  { name: "after provider test / before finalize", allow: 8, effectsExpected: 6 },
];

describe("takeover matrix: a displaced generation has ZERO authority", () => {
  it.each(POINTS)("takeover $name", async ({ allow, effectsExpected }) => {
    const store = new TakeoverStore(allow);
    const outcome = await run(store);

    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });

    expect(providerEffects(provider)).toBe(effectsExpected);

    expect(store.landedWrites()).toEqual([]);
  });

  it("takeover on the FINALIZE FAILURE path: the write is refused and reported as displacement", async () => {
    provider.reset({ testSendFails: "provider_rejected" });
    const store = new TakeoverStore(Number.MAX_SAFE_INTEGER);
    const outcome = await run(store);

    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
    expect(outcome).not.toMatchObject({ reason: "provider_rejected" });
    expect(store.landedWrites()).toEqual([]);
    expect(store.writes.length).toBeGreaterThan(0);
    expect(store.writes.every((w) => w.generation === STALE)).toBe(true);
  });

  it("ADOPTED RESOURCES: a worker that stalled AFTER buying is fenced too", async () => {
    await provider.purchaseNumber({ claimKey: CLAIM_KEY, phoneNumber: CHOSEN });
    const boughtBefore = provider.calls.purchase;
    const ownedBefore = provider.ownedNumbers();

    const store = new TakeoverStore(0);
    const outcome = await run(store);

    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
    expect(provider.calls.purchase).toBe(boughtBefore);
    expect(provider.calls.createService).toBe(0);
    expect(provider.calls.attach).toBe(0);
    expect(provider.calls.testSend).toBe(0);
    expect(provider.ownedNumbers()).toEqual(ownedBefore);
    expect(store.landedWrites()).toEqual([]);
  });

  it("a stale worker never narrates a provider answer over the database's verdict", async () => {
    provider.reset({ unavailableNumbers: [CHOSEN] });
    const store = new TakeoverStore(Number.MAX_SAFE_INTEGER);
    const outcome = await run(store);

    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
    expect(outcome).not.toMatchObject({ reason: "number_no_longer_available" });
  });
});

describe("the current worker reconciles and finishes", () => {
  it("provisions to ACTIVE when it holds the live generation", async () => {
    const store = new TakeoverStore(Number.MAX_SAFE_INTEGER, LIVE);
    const outcome = await run(store);

    expect(outcome).toMatchObject({ ok: true, result: "activated", adopted: false });
    expect(provider.calls.purchase).toBe(1);
    expect(store.landedWrites().map((w) => w.result)).toEqual(["activated"]);
  });

  it("ADOPTS what a displaced predecessor bought, and buys nothing more", async () => {
    await provider.purchaseNumber({ claimKey: CLAIM_KEY, phoneNumber: CHOSEN });
    const store = new TakeoverStore(Number.MAX_SAFE_INTEGER, LIVE);

    const outcome = await run(store);

    expect(outcome).toMatchObject({ ok: true, result: "activated", adopted: true });
    expect(provider.calls.purchase).toBe(1);
    expect(provider.ownedNumbers()).toEqual([CHOSEN]);
    expect(store.landedWrites().map((w) => w.result)).toEqual(["activated"]);
  });

  it("a fence that fails CLOSED never lets an unprovable worker spend", async () => {
    const store = new TakeoverStore(0, LIVE);
    const outcome = await run(store);
    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
    expect(providerEffects(provider)).toBe(0);
  });
});

describe("a failure write that did not land is not reported as parked", () => {
  class UnparkableStore extends TakeoverStore {
    constructor(private readonly verdict: FailResult) {
      super(Number.MAX_SAFE_INTEGER, LIVE);
    }
    async fail(): Promise<FailResult> {
      return this.verdict;
    }
  }

  it.each(["invalid_input", "not_provisioning", "claim_not_found"] as const)(
    "fail() -> %s is surfaced, not swallowed",
    async (verdict) => {
      provider.reset({ purchaseFails: "provider_rejected" });
      const store = new UnparkableStore(verdict);
      const outcome = await run(store);

      expect(outcome).toMatchObject({ ok: false, result: "failed" });
      if (outcome.ok || outcome.result !== "failed") return;

      expect(outcome.parked).toBe(false);
      expect(outcome.parkResult).toBe(verdict);
      expect(outcome.reason).toBe("provider_rejected");
    },
  );

  it("a write that DID land reports parked: true", async () => {
    provider.reset({ purchaseFails: "provider_rejected" });
    const store = new TakeoverStore(Number.MAX_SAFE_INTEGER, LIVE);
    const outcome = await run(store);

    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    if (outcome.ok || outcome.result !== "failed") return;
    expect(outcome.parked).toBe(true);
    expect(outcome.parkResult).toBe("failed");
  });
});

describe("identifier persistence outranks an ordinary test failure", () => {
  class IdentifierVerdictStore extends TakeoverStore {
    constructor(private readonly verdict: FinalizeResult) {
      super(Number.MAX_SAFE_INTEGER, LIVE);
    }
    async finalize(): Promise<FinalizeResult> {
      this.writes.push({ call: "finalize", generation: LIVE, result: this.verdict });
      return this.verdict;
    }
  }

  it.each(["conflict", "not_provisioning", "claim_not_found", "invalid_input"] as const)(
    "identifier finalize -> %s is reported, not disguised as a parked test failure",
    async (verdict) => {
      provider.reset({ testSendFails: "provider_rejected" });
      const store = new IdentifierVerdictStore(verdict);
      const outcome = await run(store);

      expect(outcome).toMatchObject({ ok: false, result: "failed" });
      if (outcome.ok || outcome.result !== "failed") return;

      expect(outcome.identifiersRecorded).toBe(false);
      expect(outcome.identifierResult).toBe(verdict);
      expect(outcome.parked).toBe(true);
    },
  );

  it("identifier finalize -> lease_lost is displacement, not a test failure", async () => {
    provider.reset({ testSendFails: "provider_rejected" });
    const store = new IdentifierVerdictStore("lease_lost");
    const outcome = await run(store);
    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
  });

  it("identifier finalize -> provisioned_untested records them, and the test failure stands", async () => {
    provider.reset({ testSendFails: "provider_rejected" });
    const store = new IdentifierVerdictStore("provisioned_untested");
    const outcome = await run(store);

    expect(outcome).toMatchObject({ ok: false, result: "failed" });
    if (outcome.ok || outcome.result !== "failed") return;
    expect(outcome.identifiersRecorded).toBe(true);
    expect(outcome.reason).toBe("provider_rejected");
  });
});

describe("the matrix stays exhaustive", () => {
  it("has a row for every fenced operation", () => {
    expect(POINTS).toHaveLength(PURCHASE_PATH_OPERATIONS.length + 1);
  });

  it("counts effects, not operations: reads are fenced but cost nothing", () => {
    expect(BILLABLE_OR_MUTATING_EFFECTS).toHaveLength(6);
    expect(PURCHASE_PATH_OPERATIONS).toHaveLength(8);
    const partitioned = new Set<string>([
      ...PURCHASE_PATH_OPERATIONS,
      ...ADOPTION_PATH_ONLY_OPERATIONS,
    ]);
    expect(
      FENCED_PROVIDER_OPERATIONS.filter((op) => !partitioned.has(op)),
      "a fenced operation belongs to no takeover matrix",
    ).toEqual([]);
    expect(partitioned.size).toBe(FENCED_PROVIDER_OPERATIONS.length);

    expect(POINTS[POINTS.length - 1].effectsExpected).toBe(
      BILLABLE_OR_MUTATING_EFFECTS.length,
    );
  });
});
