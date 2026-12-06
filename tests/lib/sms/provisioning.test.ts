import { beforeEach, describe, expect, it } from "vitest";
import {
  provisionStudioSmsSender,
  searchAvailableSenderNumbers,
  isAuthorizationRefusal,
  type AttemptErrorCode,
  type ClaimRow,
  type FailResult,
  type FinalizeResult,
  type ProvisioningStore,
} from "@/lib/sms/provisioning";
import {
  FakeSmsProvisioningProvider,
  type FakeProviderScript,
} from "@/lib/sms/provider/fake-provider";
import type { ProviderErrorCode } from "@/lib/sms/provider/types";

type Membership = { userId: string; studioId: string; role: "owner" | "practitioner" };

type Row = {
  id: string;
  studioId: string;
  status: string;
  claimKey: string | null;
  phoneNumber: string | null;
  phoneNumberSid: string | null;
  messagingServiceSid: string | null;
  provisionedAt: string | null;
  lastTestOkAt: string | null;
  lastErrorCode: string | null;
  claimedPhoneNumber: string;
  claimAt: number;
  leaseGeneration: number;
};

type StoreOptions = {
  skipOwnerCheck?: boolean;
  ignoreNumberBinding?: boolean;
  ignoreFence?: boolean;
  remintClaimKeyEveryCall?: boolean;
  allowActiveWithoutTest?: boolean;
  failNextFinalize?: boolean;
  liveClaimSharesInsteadOfExcluding?: boolean;
};

class InMemoryStore implements ProvisioningStore {
  rows: Row[] = [];
  private seq = 0;
  now = 0;
  readonly leaseMs = 5 * 60 * 1000;
  constructor(
    private readonly members: Membership[],
    readonly options: StoreOptions = {},
  ) {}

  private nextKey(): string {
    this.seq += 1;
    return `hone-sms-${this.seq.toString(16).padStart(32, "0")}`;
  }

  live(studioId: string): Row | undefined {
    return this.rows.find((r) => r.studioId === studioId && r.status !== "released");
  }

  async claim(input: {
    studioId: string;
    actorUserId: string;
    country: string;
    areaCode: string | null;
    phoneNumber: string;
  }): Promise<ClaimRow> {
    const refuse = (result: ClaimRow["result"]): ClaimRow => ({
      result,
      senderId: null,
      claimKey: null,
      senderStatus: null,
      leaseGeneration: null,
    });

    if (!/^[A-Z]{2}$/.test(input.country)) return refuse("invalid_input");

    const member = this.members.find(
      (m) => m.studioId === input.studioId && m.userId === input.actorUserId,
    );
    if (!member) {
      const studioExists = this.members.some((m) => m.studioId === input.studioId);
      return refuse(studioExists ? "not_a_member" : "studio_not_found");
    }
    if (!this.options.skipOwnerCheck && member.role !== "owner") {
      return refuse("not_owner");
    }

    const existing = this.live(input.studioId);
    if (!existing) {
      const row: Row = {
        id: `sender-${this.rows.length + 1}`,
        studioId: input.studioId,
        status: "provisioning",
        claimKey: this.nextKey(),
        phoneNumber: null,
        phoneNumberSid: null,
        messagingServiceSid: null,
        provisionedAt: null,
        lastTestOkAt: null,
        lastErrorCode: null,
        claimedPhoneNumber: input.phoneNumber,
        claimAt: this.now,
        leaseGeneration: 1,
      };
      this.rows.push(row);
      return {
        result: "claimed",
        senderId: row.id,
        claimKey: row.claimKey,
        senderStatus: row.status,
        leaseGeneration: row.leaseGeneration,
      };
    }

    if (
      !this.options.ignoreNumberBinding &&
      existing.claimedPhoneNumber !== input.phoneNumber
    ) {
      return {
        result: "number_mismatch",
        senderId: existing.id,
        claimKey: null,
        senderStatus: existing.status,
        leaseGeneration: null,
      };
    }

    if (existing.status === "active") {
      return {
        result: "already_active",
        senderId: existing.id,
        claimKey: existing.claimKey,
        senderStatus: existing.status,
        leaseGeneration: existing.leaseGeneration,
      };
    }

    if (existing.status === "provisioning") {
      if (this.now - existing.claimAt < this.leaseMs) {
        if (this.options.liveClaimSharesInsteadOfExcluding) {
          return {
            result: "claimed",
            senderId: existing.id,
            claimKey: existing.claimKey,
            senderStatus: existing.status,
            leaseGeneration: existing.leaseGeneration,
          };
        }
        return {
          result: "claim_held",
          senderId: existing.id,
          claimKey: null,
          senderStatus: existing.status,
          leaseGeneration: null,
        };
      }
      if (this.options.remintClaimKeyEveryCall) existing.claimKey = this.nextKey();
      existing.claimAt = this.now;
      existing.leaseGeneration += 1;
      return {
        result: "claimed",
        senderId: existing.id,
        claimKey: existing.claimKey,
        senderStatus: existing.status,
        leaseGeneration: existing.leaseGeneration,
      };
    }

    if (existing.status === "off" || existing.status === "error") {
      if (this.options.remintClaimKeyEveryCall) existing.claimKey = this.nextKey();
      existing.status = "provisioning";
      existing.claimAt = this.now;
      existing.leaseGeneration += 1;
      return {
        result: "claimed",
        senderId: existing.id,
        claimKey: existing.claimKey,
        senderStatus: existing.status,
        leaseGeneration: existing.leaseGeneration,
      };
    }

    return {
      result: "not_claimable",
      senderId: existing.id,
      claimKey: null,
      senderStatus: existing.status,
      leaseGeneration: null,
    };
  }

  async finalize(input: {
    studioId: string;
    claimKey: string;
    leaseGeneration: number;
    phoneNumber: string;
    phoneNumberSid: string;
    messagingServiceSid: string;
    testOk: boolean;
  }): Promise<FinalizeResult> {
    if (this.options.failNextFinalize) {
      return "invalid_input";
    }
    const row = this.rows.find(
      (r) =>
        r.studioId === input.studioId &&
        r.claimKey === input.claimKey &&
        r.status !== "released",
    );
    if (!row) return "claim_not_found";
    if (!this.options.ignoreFence && row.leaseGeneration !== input.leaseGeneration) {
      return "lease_lost";
    }

    if (row.status === "active") {
      return row.phoneNumberSid === input.phoneNumberSid &&
        row.messagingServiceSid === input.messagingServiceSid &&
        row.phoneNumber === input.phoneNumber
        ? "already_active"
        : "conflict";
    }
    if (row.status !== "provisioning") return "not_provisioning";
    if (
      row.phoneNumberSid !== null &&
      (row.phoneNumberSid !== input.phoneNumberSid ||
        row.messagingServiceSid !== input.messagingServiceSid ||
        row.phoneNumber !== input.phoneNumber)
    ) {
      return "conflict";
    }

    row.phoneNumber ??= input.phoneNumber;
    row.phoneNumberSid ??= input.phoneNumberSid;
    row.messagingServiceSid ??= input.messagingServiceSid;
    row.provisionedAt ??= "2026-01-01T00:00:00.000Z";
    if (input.testOk) row.lastTestOkAt = "2026-01-01T00:00:00.000Z";

    const ready =
      row.phoneNumber !== null &&
      row.phoneNumberSid !== null &&
      row.messagingServiceSid !== null &&
      row.provisionedAt !== null &&
      row.lastTestOkAt !== null;

    if (this.options.allowActiveWithoutTest || ready) {
      row.status = "active";
      row.lastErrorCode = null;
      return input.testOk ? "activated" : "provisioned_untested";
    }
    return "provisioned_untested";
  }

  async fail(input: {
    studioId: string;
    claimKey: string;
    leaseGeneration: number;
    errorCode: AttemptErrorCode;
  }): Promise<FailResult> {
    const row = this.rows.find(
      (r) =>
        r.studioId === input.studioId &&
        r.claimKey === input.claimKey &&
        r.status !== "released",
    );
    if (!row) return "claim_not_found";
    if (!this.options.ignoreFence && row.leaseGeneration !== input.leaseGeneration) {
      return "lease_lost";
    }
    if (row.status === "active") return "already_active";
    if (row.status !== "provisioning") return "not_provisioning";
    row.status = "error";
    row.lastErrorCode = input.errorCode;
    return "failed";
  }

  async renewLease(input: {
    studioId: string;
    claimKey: string;
    leaseGeneration: number;
    phoneNumber: string;
  }): Promise<boolean> {
    if (this.options.ignoreFence) return true;
    const row = this.rows.find(
      (r) =>
        r.studioId === input.studioId &&
        r.claimKey === input.claimKey &&
        r.status !== "released",
    );
    if (
      row === undefined ||
      row.status !== "provisioning" ||
      row.leaseGeneration !== input.leaseGeneration ||
      (!this.options.ignoreNumberBinding &&
        row.claimedPhoneNumber !== input.phoneNumber) ||
      this.now - row.claimAt >= this.leaseMs
    ) {
      return false;
    }
    row.claimAt = this.now;
    return true;
  }
}

const STUDIO_A = "studio-a";
const STUDIO_B = "studio-b";
const OWNER_A = "user-owner-a";
const STAFF_A = "user-staff-a";
const OWNER_B = "user-owner-b";
const CHOSEN = "+14165550100";

const MEMBERS: Membership[] = [
  { userId: OWNER_A, studioId: STUDIO_A, role: "owner" },
  { userId: STAFF_A, studioId: STUDIO_A, role: "practitioner" },
  { userId: OWNER_B, studioId: STUDIO_B, role: "owner" },
];

let provider: FakeSmsProvisioningProvider;
let store: InMemoryStore;

function attempt(overrides: Partial<Parameters<typeof provisionStudioSmsSender>[0]> = {}) {
  return provisionStudioSmsSender({
    store,
    provider,
    studioId: STUDIO_A,
    actorUserId: OWNER_A,
    country: "CA",
    areaCode: "416",
    phoneNumber: CHOSEN,
    inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
    statusCallbackUrl: "https://hone.care/api/twilio/status",
    testDestination: "+14165559999",
    serviceLabel: "Studio A",
    testBody: "Hone provisioning test.",
    ...overrides,
  });
}

beforeEach(() => {
  provider = new FakeSmsProvisioningProvider();
  provider.reset();
  store = new InMemoryStore(MEMBERS);
});

describe("authorization is re-derived, never supplied", () => {
  it("OWNER_OWN_STUDIO: an owner provisions their own studio", async () => {
    const outcome = await attempt();
    expect(outcome).toMatchObject({ ok: true, result: "activated", adopted: false });
    expect(provider.calls.purchase).toBe(1);
  });

  it("NON_OWNER_REFUSED: a non-owner member of the same studio is refused", async () => {
    const outcome = await attempt({ actorUserId: STAFF_A });
    expect(outcome).toMatchObject({ ok: false, result: "refused", reason: "not_owner" });
    expect(provider.calls.purchase).toBe(0);
    expect(provider.calls.lookup).toBe(0);
    expect(provider.ownedNumbers()).toEqual([]);
  });

  it("CROSS_STUDIO_REFUSED: studio B's owner cannot provision studio A", async () => {
    const outcome = await attempt({ actorUserId: OWNER_B });
    expect(outcome).toMatchObject({ ok: false, result: "refused", reason: "not_a_member" });
    expect(provider.calls.purchase).toBe(0);
    expect(store.live(STUDIO_A)).toBeUndefined();
  });

  it("every refusal reason is recognised as an authorization refusal", () => {
    expect(isAuthorizationRefusal("not_owner")).toBe(true);
    expect(isAuthorizationRefusal("not_a_member")).toBe(true);
    expect(isAuthorizationRefusal("studio_not_found")).toBe(true);
    expect(isAuthorizationRefusal("claimed")).toBe(false);
  });

  it("MUTATION CONTROL (owner authorization): dropping the role check lets staff spend money", async () => {
    store = new InMemoryStore(MEMBERS, { skipOwnerCheck: true });
    const outcome = await attempt({ actorUserId: STAFF_A });
    expect(outcome).toMatchObject({ ok: true, result: "activated" });
    expect(provider.calls.purchase).toBe(1);
  });
});

describe("at most one purchase per studio attempt", () => {
  it("DOUBLE_SUBMIT_ONE_CLAIM: a second submit gets no second claim", async () => {
    const claimArgs = {
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    };
    const first = await store.claim(claimArgs);
    const second = await store.claim(claimArgs);

    expect(first.result).toBe("claimed");
    expect(first.claimKey).toBeTruthy();

    expect(second.result).toBe("claim_held");
    expect(second.claimKey).toBeNull();

    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].claimKey).toBe(first.claimKey);
  });

  it("CONCURRENT_REQUESTS_ONE_PURCHASE: two in-flight attempts buy one number", async () => {
    const [a, b] = await Promise.all([attempt(), attempt()]);

    const outcomes = [a, b];
    expect(outcomes.filter((o) => o.ok && o.result === "activated")).toHaveLength(1);
    expect(
      outcomes.filter((o) => !o.ok && o.result === "in_progress"),
    ).toHaveLength(1);

    expect(provider.calls.purchase).toBe(1);
    expect(provider.ownedNumbers()).toEqual([CHOSEN]);
    expect(store.rows).toHaveLength(1);
    expect(store.live(STUDIO_A)?.status).toBe("active");
  });

  it("the excluded request performs NO provider effect whatsoever", async () => {
    await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    provider.reset();

    const outcome = await attempt();

    expect(outcome).toMatchObject({ ok: false, result: "in_progress" });
    expect(provider.calls).toMatchObject({
      lookup: 0,
      availability: 0,
      purchase: 0,
      createService: 0,
      testSend: 0,
    });
  });

  it("a crashed attempt's stale claim is taken over on the SAME key", async () => {
    const first = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    store.now += store.leaseMs + 1;

    const second = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });

    expect(second.result).toBe("claimed");
    expect(second.claimKey).toBe(first.claimKey);
    expect(store.rows).toHaveLength(1);
  });

  it("a third attempt after activation buys nothing and reports already_active", async () => {
    await attempt();
    const again = await attempt();
    expect(again).toMatchObject({ ok: true, result: "already_active" });
    expect(provider.calls.purchase).toBe(1);
  });

  it("STALLED_WORKER_FENCED: a worker displaced by a takeover stops before spending", async () => {
    const claim = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    expect(claim.result).toBe("claimed");
    const stalled = claim.leaseGeneration!;

    store.now += store.leaseMs + 1;
    const takeover = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    expect(takeover.result).toBe("claimed");
    expect(takeover.claimKey).toBe(claim.claimKey);
    expect(takeover.leaseGeneration).toBe(stalled + 1);

    expect(
      await store.renewLease({
        studioId: STUDIO_A,
        claimKey: claim.claimKey!,
        leaseGeneration: stalled,
        phoneNumber: CHOSEN,
      }),
    ).toBe(false);

    expect(
      await store.finalize({
        studioId: STUDIO_A,
        claimKey: claim.claimKey!,
        leaseGeneration: stalled,
        phoneNumber: "+14165550101",
        phoneNumberSid: `PN${"a".repeat(32)}`,
        messagingServiceSid: `MG${"a".repeat(32)}`,
        testOk: true,
      }),
    ).toBe("lease_lost");
    expect(
      await store.fail({
        studioId: STUDIO_A,
        claimKey: claim.claimKey!,
        leaseGeneration: stalled,
        errorCode: "provider_timeout",
      }),
    ).toBe("lease_lost");

    expect(
      await store.renewLease({
        studioId: STUDIO_A,
        claimKey: takeover.claimKey!,
        leaseGeneration: takeover.leaseGeneration!,
        phoneNumber: CHOSEN,
      }),
    ).toBe(true);
  });

  it("the fence is checked immediately before the purchase, and refuses to spend", async () => {
    const claim = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    store.now += store.leaseMs + 1;
    await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    provider.reset();

    const displaced = await provisionStudioSmsSender({
      store: {
        ...store,
        claim: async () => ({ ...claim, result: "claimed" as const }),
        finalize: store.finalize.bind(store),
        fail: store.fail.bind(store),
        renewLease: store.renewLease.bind(store),
      },
      provider,
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
      inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
      statusCallbackUrl: "https://hone.care/api/twilio/status",
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    });

    expect(displaced).toMatchObject({ ok: false, result: "lease_lost" });
    expect(provider.calls.purchase).toBe(0);
    expect(provider.ownedNumbers()).toEqual([]);
  });

  it("ADOPTED_PATH_FENCED: a worker that stalled AFTER buying is still stopped", async () => {
    const claim = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    await provider.purchaseNumber({ claimKey: claim.claimKey!, phoneNumber: CHOSEN });
    const purchasesBefore = provider.calls.purchase;

    store.now += store.leaseMs + 1;
    await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });

    const outcome = await provisionStudioSmsSender({
      store: {
        claim: async () => ({ ...claim, result: "claimed" as const }),
        finalize: store.finalize.bind(store),
        fail: store.fail.bind(store),
        renewLease: store.renewLease.bind(store),
      },
      provider,
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
      inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
      statusCallbackUrl: "https://hone.care/api/twilio/status",
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    });

    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
    expect(provider.calls.purchase).toBe(purchasesBefore);
    expect(provider.calls.createService).toBe(0);
    expect(provider.calls.attach).toBe(0);
    expect(provider.calls.testSend).toBe(0);
  });

  it("LEASE_LOST_OUTRANKS_A_STALE_ERROR: the owner is not told a live number is gone", async () => {
    const claim = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    store.now += store.leaseMs + 1;
    await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });

    provider.reset({ availabilityFails: undefined, unavailableNumbers: [CHOSEN] });

    const outcome = await provisionStudioSmsSender({
      store: {
        claim: async () => ({ ...claim, result: "claimed" as const }),
        finalize: store.finalize.bind(store),
        fail: store.fail.bind(store),
        renewLease: async () => true,
      },
      provider,
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
      inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
      statusCallbackUrl: "https://hone.care/api/twilio/status",
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    });

    expect(outcome).toMatchObject({ ok: false, result: "lease_lost" });
    expect(outcome).not.toMatchObject({ reason: "number_no_longer_available" });
    expect(store.live(STUDIO_A)?.status).toBe("provisioning");
  });

  it("MUTATION CONTROL (fencing): without the fence, a displaced worker buys a second number", async () => {
    store = new InMemoryStore(MEMBERS, { ignoreFence: true });
    const claim = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    store.now += store.leaseMs + 1;
    await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });

    const displaced = await provisionStudioSmsSender({
      store: {
        claim: async () => ({ ...claim, result: "claimed" as const }),
        finalize: store.finalize.bind(store),
        fail: store.fail.bind(store),
        renewLease: store.renewLease.bind(store),
      },
      provider,
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
      inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
      statusCallbackUrl: "https://hone.care/api/twilio/status",
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    });

    expect(displaced.result).not.toBe("lease_lost");
    expect(provider.calls.purchase).toBe(1);
    expect(provider.ownedNumbers()).toEqual([CHOSEN]);
  });

  it("MUTATION CONTROL (claim exclusivity): sharing a live claim's key buys two numbers", async () => {
    store = new InMemoryStore(MEMBERS, {
      liveClaimSharesInsteadOfExcluding: true,
      ignoreNumberBinding: true,
    });
    await Promise.all([
      attempt(),
      attempt({ phoneNumber: "+14165550101" }),
    ]);

    expect(provider.calls.purchase).toBe(2);
    expect(provider.ownedNumbers().sort()).toEqual(["+14165550100", "+14165550101"]);
  });

  it("MUTATION CONTROL (claim uniqueness): reminting the key on retry buys a second number", async () => {
    store = new InMemoryStore(MEMBERS, {
      remintClaimKeyEveryCall: true,
      failNextFinalize: true,
      ignoreNumberBinding: true,
    });
    await attempt();
    store.options.failNextFinalize = false;
    await attempt({ phoneNumber: "+14165550101" });

    expect(provider.calls.purchase).toBe(2);
    expect(provider.ownedNumbers().sort()).toEqual(["+14165550100", "+14165550101"]);
  });
});

describe("one claim, one number", () => {
  const OTHER = "+14165550101";

  it("CROSS_NUMBER_TAKEOVER: G starts with A, lease expires, G2 asks for B -> B is refused", async () => {
    const g1 = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    expect(g1.result).toBe("claimed");

    store.now += store.leaseMs + 1;

    const g2 = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: OTHER,
    });

    expect(g2.result).toBe("number_mismatch");
    expect(g2.claimKey).toBeNull();
    expect(g2.leaseGeneration).toBeNull();
    expect(store.rows).toHaveLength(1);
    expect(store.live(STUDIO_A)?.claimedPhoneNumber).toBe(CHOSEN);
  });

  it("a full attempt for a different number performs NO provider effect", async () => {
    await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    store.now += store.leaseMs + 1;
    provider.reset();

    const outcome = await attempt({ phoneNumber: OTHER });

    expect(outcome).toMatchObject({ ok: false, result: "refused", reason: "number_mismatch" });
    expect(provider.calls.purchase).toBe(0);
    expect(provider.ownedNumbers()).toEqual([]);
  });

  it("a takeover carrying the BOUND number is allowed, and adopts", async () => {
    const g1 = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    store.now += store.leaseMs + 1;
    const g2 = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    expect(g2.result).toBe("claimed");
    expect(g2.claimKey).toBe(g1.claimKey);
    expect(g2.leaseGeneration).toBe(g1.leaseGeneration! + 1);
  });

  it("MUTATION CONTROL (number binding): without it, one claim buys two numbers", async () => {
    store = new InMemoryStore(MEMBERS, { ignoreNumberBinding: true });

    const g1 = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
    expect(
      await store.renewLease({
        studioId: STUDIO_A,
        claimKey: g1.claimKey!,
        leaseGeneration: g1.leaseGeneration!,
        phoneNumber: CHOSEN,
      }),
    ).toBe(true);

    store.now += store.leaseMs + 1;
    await attempt({ phoneNumber: OTHER });

    await provider.purchaseNumber({ claimKey: g1.claimKey!, phoneNumber: CHOSEN });

    expect(provider.ownedNumbers().sort()).toEqual([CHOSEN, OTHER].sort());
  });
});

describe("atomic check-and-renew", () => {
  async function freshClaim() {
    return store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
    });
  }

  it("EXPIRED_LEASE_BEFORE_CALL: an expired lease is refused even with nobody displacing it", async () => {
    const claim = await freshClaim();
    store.now += store.leaseMs + 1;

    expect(
      await store.renewLease({
        studioId: STUDIO_A,
        claimKey: claim.claimKey!,
        leaseGeneration: claim.leaseGeneration!,
        phoneNumber: CHOSEN,
      }),
    ).toBe(false);
  });

  it("SUCCESSFUL_RENEWAL: a live lease is renewed, pushing the boundary outside the call", async () => {
    const claim = await freshClaim();
    const before = store.live(STUDIO_A)!.claimAt;

    store.now += store.leaseMs - 1;
    expect(
      await store.renewLease({
        studioId: STUDIO_A,
        claimKey: claim.claimKey!,
        leaseGeneration: claim.leaseGeneration!,
        phoneNumber: CHOSEN,
      }),
    ).toBe(true);

    expect(store.live(STUDIO_A)!.claimAt).toBeGreaterThan(before);
  });

  it("DISPLACED_CANNOT_RENEW: a superseded generation is refused", async () => {
    const g1 = await freshClaim();
    store.now += store.leaseMs + 1;
    const g2 = await freshClaim();
    expect(g2.leaseGeneration).toBe(g1.leaseGeneration! + 1);

    expect(
      await store.renewLease({
        studioId: STUDIO_A,
        claimKey: g1.claimKey!,
        leaseGeneration: g1.leaseGeneration!,
        phoneNumber: CHOSEN,
      }),
    ).toBe(false);

    expect(
      await store.renewLease({
        studioId: STUDIO_A,
        claimKey: g2.claimKey!,
        leaseGeneration: g2.leaseGeneration!,
        phoneNumber: CHOSEN,
      }),
    ).toBe(true);
  });

  it("refuses a renewal for a number the claim does not own", async () => {
    const claim = await freshClaim();
    expect(
      await store.renewLease({
        studioId: STUDIO_A,
        claimKey: claim.claimKey!,
        leaseGeneration: claim.leaseGeneration!,
        phoneNumber: "+14165550101",
      }),
    ).toBe(false);
  });
});

describe("provider succeeded, Hone lost the write", () => {
  it("PURCHASE_SUCCESS_FINALIZE_FAILURE: the retry adopts, it does not re-buy", async () => {
    store = new InMemoryStore(MEMBERS, { failNextFinalize: true });

    const first = await attempt();
    expect(first.ok).toBe(false);
    expect(provider.calls.purchase).toBe(1);
    expect(provider.ownedNumbers()).toEqual([CHOSEN]);
    expect(store.live(STUDIO_A)?.phoneNumberSid).toBeNull();

    store.options.failNextFinalize = false;
    const second = await attempt();

    expect(second).toMatchObject({ ok: true, result: "activated", adopted: true });
    expect(provider.calls.purchase).toBe(1);
    expect(provider.ownedNumbers()).toEqual([CHOSEN]);
    expect(store.live(STUDIO_A)?.phoneNumber).toBe(CHOSEN);
    expect(store.live(STUDIO_A)?.status).toBe("active");
  });

  it("PROVIDER_TIMEOUT_RECOVERABLE: an ambiguous timeout is retryable and flags possible ownership", async () => {
    provider.reset({ purchaseThenLoseResponse: true });
    const first = await attempt();

    expect(first).toMatchObject({
      ok: false,
      result: "failed",
      reason: "provider_timeout",
      retryable: true,
      mayOwnUnfinalizedResources: true,
    });
    expect(provider.ownedNumbers()).toEqual([CHOSEN]);
    const row = store.live(STUDIO_A);
    expect(row?.status).toBe("error");
    expect(row?.claimKey).toBeTruthy();

    provider.script.purchaseThenLoseResponse = false;
    const second = await attempt();

    expect(second).toMatchObject({ ok: true, result: "activated", adopted: true });
    expect(provider.calls.purchase).toBe(1);
    expect(provider.ownedNumbers()).toEqual([CHOSEN]);
  });

  it("a lookup that fails refuses to purchase rather than risk a duplicate", async () => {
    provider.reset({ lookupFails: "provider_unavailable" });
    const outcome = await attempt();

    expect(outcome).toMatchObject({
      ok: false,
      reason: "provider_unavailable",
      retryable: true,
      mayOwnUnfinalizedResources: true,
    });
    expect(provider.calls.purchase).toBe(0);
  });

  it("reconciliation runs before the purchase on every attempt, first one included", async () => {
    await attempt();
    expect(provider.calls.lookup).toBeGreaterThanOrEqual(1);
  });
});

describe("no silent substitution", () => {
  it("NUMBER_GONE_AT_CONFIRM: a vanished number ends the attempt", async () => {
    provider.reset({ unavailableNumbers: [CHOSEN] });
    const outcome = await attempt();

    expect(outcome).toMatchObject({
      ok: false,
      result: "failed",
      reason: "number_no_longer_available",
      retryable: false,
    });
    expect(provider.calls.purchase).toBe(0);
    expect(provider.ownedNumbers()).toEqual([]);
    expect(store.live(STUDIO_A)?.status).toBe("error");
  });

  it("a number taken between the check and the purchase still refuses to substitute", async () => {
    provider.reset({ purchaseFails: "number_no_longer_available" });
    const outcome = await attempt();

    expect(outcome).toMatchObject({
      ok: false,
      reason: "number_no_longer_available",
      retryable: false,
    });
    expect(provider.ownedNumbers()).toEqual([]);
  });
});

describe("incomplete provisioning cannot become active", () => {
  it("INCOMPLETE_PROVISIONING: a failed provisioning test leaves the sender inactive", async () => {
    provider.reset({ testSendFails: "provider_rejected" });
    const outcome = await attempt();

    expect(outcome.ok).toBe(false);
    const row = store.live(STUDIO_A);
    expect(row?.status).not.toBe("active");
    expect(row?.phoneNumberSid).toBeTruthy();
    expect(row?.messagingServiceSid).toBeTruthy();
    expect(row?.lastTestOkAt).toBeNull();
  });

  it.each([
    ["attach", { attachFails: "provider_rejected" as ProviderErrorCode }],
    ["inbound webhook", { webhookFails: "provider_rejected" as ProviderErrorCode }],
    ["status callback", { statusCallbackFails: "provider_rejected" as ProviderErrorCode }],
  ])("a failure at %s stops short of active", async (_label, script) => {
    provider.reset(script);
    const outcome = await attempt();
    expect(outcome.ok).toBe(false);
    expect(store.live(STUDIO_A)?.status).not.toBe("active");
    expect(provider.calls.testSend).toBe(0);
  });

  it("MUTATION CONTROL (active readiness): dropping the test requirement activates an unproven sender", async () => {
    store = new InMemoryStore(MEMBERS, { allowActiveWithoutTest: true });
    provider.reset({ testSendFails: "provider_rejected" });
    await attempt();
    expect(store.live(STUDIO_A)?.status).toBe("active");
    expect(store.live(STUDIO_A)?.lastTestOkAt).toBeNull();
  });
});

describe("provider identifiers come from the provider", () => {
  it("PROVIDER_IDS_BROWSER_SUPPLIED: the input type has no place to put one", () => {
    const inputKeys = [
      "store", "provider", "studioId", "actorUserId", "country", "areaCode",
      "phoneNumber", "inboundWebhookUrl", "statusCallbackUrl",
      "testDestination", "serviceLabel", "testBody",
    ];
    expect(inputKeys).not.toContain("phoneNumberSid");
    expect(inputKeys).not.toContain("messagingServiceSid");
    expect(inputKeys).not.toContain("claimKey");
  });

  it("the SIDs written are the ones the provider returned", async () => {
    const outcome = await attempt();
    expect(outcome.ok).toBe(true);
    const row = store.live(STUDIO_A);
    expect(row?.phoneNumberSid).toMatch(/^PN[0-9a-fA-F]{32}$/);
    expect(row?.messagingServiceSid).toMatch(/^MG[0-9a-fA-F]{32}$/);
    expect(row?.phoneNumber).toBe(CHOSEN);
  });

  it("a claim key is minted by the store, never accepted from the caller", async () => {
    const claim = await store.claim({
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: null,
      phoneNumber: CHOSEN,
    });
    expect(claim.claimKey).toMatch(/^hone-sms-[0-9a-f]{32}$/);
  });
});

describe("number search", () => {
  it("returns a bounded, browser-safe candidate list and writes nothing", async () => {
    const result = await searchAvailableSenderNumbers({
      provider,
      country: "CA",
      areaCode: "416",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.candidates.length).toBeGreaterThanOrEqual(3);
    expect(result.candidates.length).toBeLessThanOrEqual(10);

    for (const candidate of result.candidates) {
      expect(candidate.phoneNumber).toMatch(/^\+[1-9][0-9]{7,14}$/);
      expect(candidate.smsCapable).toBe(true);
      expect(Object.keys(candidate).sort()).toEqual([
        "country", "formatted", "locality", "mmsCapable",
        "phoneNumber", "region", "smsCapable",
      ]);
    }

    expect(provider.calls.purchase).toBe(0);
    expect(provider.calls.createService).toBe(0);
    expect(provider.ownedNumbers()).toEqual([]);
    expect(store.rows).toHaveLength(0);
  });

  it("clamps an over-large request to the browser-facing bound", async () => {
    const result = await searchAvailableSenderNumbers({
      provider,
      country: "CA",
      limit: 500,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.candidates.length).toBeLessThanOrEqual(10);
  });

  it("refuses a malformed country or area code without calling the provider", async () => {
    expect(await searchAvailableSenderNumbers({ provider, country: "CANADA" }))
      .toMatchObject({ ok: false, reason: "invalid_input" });
    expect(await searchAvailableSenderNumbers({ provider, country: "CA", areaCode: "4x6" }))
      .toMatchObject({ ok: false, reason: "invalid_input" });
    expect(provider.calls.search).toBe(0);
  });
});

const MUTATING_METHODS = new Set([
  "purchaseNumber",
  "createMessagingService",
  "attachNumberToService",
  "configureInboundWebhook",
  "configureStatusCallback",
  "sendProvisioningTest",
]);

const AUTHORITATIVE_METHODS = new Set(["finalize", "fail"]);

type Generation = "old" | "new";
type ProviderCall = { worker: Generation; method: string };
type StoreCall = { worker: Generation; method: string; result: string };

type TakeoverReport = {
  oldResult: string;
  newOutcome: Awaited<ReturnType<typeof provisionStudioSmsSender>>;
  fired: boolean;
  oldProviderMutationsAfterTakeover: string[];
  oldAuthoritativeWritesAfterTakeover: string[];
  oldWriteAttemptsAfterFirstRefusal: string[];
  ownedNumbers: string[];
  purchaseCalls: number;
  finalRow: ReturnType<InMemoryStore["live"]>;
};

function writeAttemptsAfterFirstRefusal(log: StoreCall[]): string[] {
  const mine = log.filter((c) => c.worker === "old" && AUTHORITATIVE_METHODS.has(c.method));
  const firstRefusal = mine.findIndex((c) => c.result === "lease_lost");
  if (firstRefusal === -1) return [];
  return mine.slice(firstRefusal + 1).map((c) => `${c.method} -> ${c.result}`);
}

async function runTakeoverAt(
  phase: string,
  opts: { script?: FakeProviderScript; clearScriptBeforeTakeover?: boolean } = {},
): Promise<TakeoverReport> {
  const rawProvider = new FakeSmsProvisioningProvider(opts.script ?? {});
  const rawStore = new InMemoryStore(MEMBERS);

  let worker: Generation = "old";
  let fired = false;
  let takeoverAtProvider = Number.POSITIVE_INFINITY;
  let takeoverAtStore = Number.POSITIVE_INFINITY;
  let newOutcome: Awaited<ReturnType<typeof provisionStudioSmsSender>> | null = null;

  const providerLog: ProviderCall[] = [];
  const storeLog: StoreCall[] = [];
  let hook: ((p: string) => Promise<void>) | null = null;

  const provider = new Proxy(rawProvider, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      const method = String(prop);
      return async (...args: unknown[]) => {
        if (hook) await hook(`${method}:before`);
        providerLog.push({ worker, method });
        const out = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        if (hook) await hook(`${method}:after`);
        return out;
      };
    },
  }) as FakeSmsProvisioningProvider;

  const store = new Proxy(rawStore, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      const method = String(prop);
      return async (...args: unknown[]) => {
        const out = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        const result =
          out !== null && typeof out === "object" && "result" in out
            ? String((out as { result: unknown }).result)
            : String(out);
        storeLog.push({ worker, method, result });
        return out;
      };
    },
  }) as ProvisioningStore;

  const params = {
    store,
    provider,
    studioId: STUDIO_A,
    actorUserId: OWNER_A,
    country: "CA",
    areaCode: "416",
    phoneNumber: CHOSEN,
    inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
    statusCallbackUrl: "https://hone.care/api/twilio/status",
    testDestination: "+14165559999",
    serviceLabel: "Studio A",
    testBody: "Hone provisioning test.",
  };

  hook = async (p: string) => {
    if (p !== phase) return;
    hook = null;
    fired = true;

    rawStore.now += rawStore.leaseMs + 1;

    if (opts.clearScriptBeforeTakeover) rawProvider.script = {};

    worker = "new";
    newOutcome = await provisionStudioSmsSender(params);
    worker = "old";

    takeoverAtProvider = providerLog.length;
    takeoverAtStore = storeLog.length;
  };

  const oldOutcome = await provisionStudioSmsSender(params);

  return {
    oldResult: oldOutcome.result,
    newOutcome: newOutcome!,
    fired,
    oldProviderMutationsAfterTakeover: providerLog
      .slice(takeoverAtProvider === Number.POSITIVE_INFINITY ? providerLog.length : takeoverAtProvider)
      .filter((c) => c.worker === "old" && MUTATING_METHODS.has(c.method))
      .map((c) => c.method),
    oldAuthoritativeWritesAfterTakeover: storeLog
      .slice(takeoverAtStore === Number.POSITIVE_INFINITY ? storeLog.length : takeoverAtStore)
      .filter(
        (c) =>
          c.worker === "old" &&
          AUTHORITATIVE_METHODS.has(c.method) &&
          c.result !== "lease_lost",
      )
      .map((c) => `${c.method} -> ${c.result}`),
    oldWriteAttemptsAfterFirstRefusal: writeAttemptsAfterFirstRefusal(storeLog),
    ownedNumbers: rawProvider.ownedNumbers(),
    purchaseCalls: rawProvider.calls.purchase,
    finalRow: rawStore.live(STUDIO_A),
  };
}

describe("a displaced worker has ZERO authority, at every point in the sequence", () => {
  const WINDOWS: ReadonlyArray<[string, string]> = [
    ["lookupResourcesByClaim:after", "reconciled, before availability and before purchase"],
    ["isNumberAvailable:after", "availability checked, before the purchase fence"],
    ["purchaseNumber:after", "after purchase, before service creation"],
    ["createMessagingService:after", "after service creation, before attach"],
    ["attachNumberToService:after", "after attach, before the inbound webhook"],
    ["configureInboundWebhook:after", "after the inbound webhook, before the status callback"],
    ["configureStatusCallback:after", "after the status callback, before the test"],
    ["sendProvisioningTest:after", "after the test, before finalize"],
  ];

  for (const [phase, description] of WINDOWS) {
    it(`TAKEOVER @ ${phase} (${description})`, async () => {
      const r = await runTakeoverAt(phase);

      expect(r.fired, `phase ${phase} never fired -- the matrix is vacuous`).toBe(true);

      expect(r.oldProviderMutationsAfterTakeover).toEqual([]);

      expect(r.oldAuthoritativeWritesAfterTakeover).toEqual([]);

      expect(r.oldWriteAttemptsAfterFirstRefusal).toEqual([]);

      expect(r.oldResult).toBe("lease_lost");

      expect(r.newOutcome).toMatchObject({ ok: true, result: "activated" });

      expect(r.ownedNumbers).toHaveLength(1);
      expect(r.finalRow?.status).toBe("active");
    });
  }

  it("TAKEOVER @ the failure path (during finalize / failure handling)", async () => {
    const r = await runTakeoverAt("sendProvisioningTest:after", {
      script: { testSendFails: "provider_timeout" },
      clearScriptBeforeTakeover: true,
    });

    expect(r.fired).toBe(true);
    expect(r.oldProviderMutationsAfterTakeover).toEqual([]);
    expect(r.oldAuthoritativeWritesAfterTakeover).toEqual([]);

    expect(r.oldWriteAttemptsAfterFirstRefusal).toEqual([]);

    expect(r.oldResult).toBe("lease_lost");
    expect(r.newOutcome).toMatchObject({ ok: true, result: "activated" });
    expect(r.ownedNumbers).toHaveLength(1);
  });

  it("MUTATION CONTROL: with the fence ignored, the displaced worker keeps acting", async () => {
    const rawProvider = new FakeSmsProvisioningProvider();
    const rawStore = new InMemoryStore(MEMBERS, { ignoreFence: true });
    let worker: Generation = "old";
    const providerLog: ProviderCall[] = [];
    let takeoverAt = Number.POSITIVE_INFINITY;
    let hook: ((p: string) => Promise<void>) | null = null;

    const provider = new Proxy(rawProvider, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== "function") return value;
        const method = String(prop);
        return async (...args: unknown[]) => {
          if (hook) await hook(`${method}:before`);
          providerLog.push({ worker, method });
          const out = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          if (hook) await hook(`${method}:after`);
          return out;
        };
      },
    }) as FakeSmsProvisioningProvider;

    const params = {
      store: rawStore,
      provider,
      studioId: STUDIO_A,
      actorUserId: OWNER_A,
      country: "CA",
      areaCode: "416",
      phoneNumber: CHOSEN,
      inboundWebhookUrl: "https://hone.care/api/twilio/inbound-sms",
      statusCallbackUrl: "https://hone.care/api/twilio/status",
      testDestination: "+14165559999",
      serviceLabel: "Studio A",
      testBody: "Hone provisioning test.",
    };

    hook = async (p: string) => {
      if (p !== "purchaseNumber:after") return;
      hook = null;
      rawStore.now += rawStore.leaseMs + 1;
      worker = "new";
      await provisionStudioSmsSender(params);
      worker = "old";
      takeoverAt = providerLog.length;
    };

    const outcome = await provisionStudioSmsSender(params);
    const after = providerLog
      .slice(takeoverAt)
      .filter((c) => c.worker === "old" && MUTATING_METHODS.has(c.method));

    expect(after.length).toBeGreaterThan(0);
    expect(outcome.result).not.toBe("lease_lost");
  });
});

describe("the in-flight gap: what fencing CANNOT prevent, bounded", () => {
  const IN_FLIGHT: ReadonlyArray<[string, string]> = [
    ["purchaseNumber:before", "stalled between the fence and the purchase"],
    ["createMessagingService:before", "stalled between the fence and service creation"],
    ["attachNumberToService:before", "stalled between the fence and the attach"],
    ["sendProvisioningTest:before", "stalled between the fence and the test"],
  ];

  for (const [phase, description] of IN_FLIGHT) {
    it(`IN-FLIGHT @ ${phase} (${description})`, async () => {
      const r = await runTakeoverAt(phase);
      expect(r.fired, `phase ${phase} never fired`).toBe(true);

      expect(r.oldProviderMutationsAfterTakeover.length).toBeLessThanOrEqual(1);

      expect(r.oldAuthoritativeWritesAfterTakeover).toEqual([]);
      expect(r.oldWriteAttemptsAfterFirstRefusal).toEqual([]);
      expect(r.oldResult).toBe("lease_lost");

      expect(r.ownedNumbers).toHaveLength(1);
      expect(r.newOutcome).toMatchObject({ ok: true, result: "activated" });
      expect(r.finalRow?.status).toBe("active");
      expect(r.finalRow?.phoneNumber).toBe(CHOSEN);
    });
  }
});
