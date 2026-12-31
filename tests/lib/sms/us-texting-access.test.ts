import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { LEGACY, US_STUDIO_ACCOUNT, US_SUB_SID } from "../../fixtures/twilio-accounts";
import { usOwnerAccess, matchesUsSetup, type UsSetupAccess } from "@/lib/sms/us-texting-access";
import { studioMaySetUpTexts } from "@/lib/sms/studio-allowlist";
import { createProvisioningStore } from "@/lib/sms/provisioning-store";
import { ensureStudioSubaccount } from "@/lib/sms/studio-subaccount";
import { accountForSetup } from "@/lib/sms/studio-twilio";

vi.unmock("@/lib/sms/studio-allowlist");
const studioId = "11111111-1111-4111-8111-111111111111";
const ownerUserId = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";
const actor = { studioId, userId: ownerUserId, studioCreatedAt: "2001-01-01" };
const pilot = { HONE_SMS_PROVISIONING_FAKE: "allow", HONE_SMS_OWN_NUMBER_STUDIOS: other };

function rpcFixture(...answers: unknown[]) {
  const rpc = vi.fn<(name: string, args: unknown) => Promise<{ data: unknown; error: null }>>(
    async () => ({ data: answers.shift(), error: null }),
  );
  return { admin: { rpc } as unknown as SupabaseClient, rpc };
}
async function approved(admin: SupabaseClient, stage: "setup" | "correction" = "setup") {
  const gate = await usOwnerAccess(admin, studioId, ownerUserId, stage);
  if (gate.kind !== "managed") throw new Error("expected managed access");
  return gate.access;
}

describe("US number authority", () => {
  it.each(["paid", "sponsored"])("only the exact signed-in %s owner and studio qualify without a legacy invite", async (plan) => {
    const { admin, rpc } = rpcFixture(plan);
    const usAccess = await approved(admin);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("us_texting_entitlement", {
      p_studio_id: studioId, p_stage: "setup", p_owner_user_id: ownerUserId,
    });
    expect(studioMaySetUpTexts(actor, pilot)).toBe(false);
    expect(studioMaySetUpTexts({ ...actor, usAccess }, pilot)).toBe(true);
    expect(studioMaySetUpTexts({ ...actor, studioId: other, usAccess }, pilot)).toBe(false);
    expect(studioMaySetUpTexts({ ...actor, userId: other, usAccess }, pilot)).toBe(false);
    expect(studioMaySetUpTexts({ ...actor, studioId: other, usAccess: { ...usAccess } }, pilot)).toBe(false);
    expect(matchesUsSetup({ ...usAccess }, studioId, ownerUserId)).toBe(false);
    expect(Object.isFrozen(usAccess)).toBe(true);
  });

  it.each([null, "unknown", "sponsor_revoked", "sponsor_expired", "billing_review", "no_plan", "not_owner", "out_of_scope", "paused"])(
    "cannot turn %s into legacy access or sponsorship",
    async (result) => {
      const { admin } = rpcFixture(result);
      expect(await usOwnerAccess(admin, studioId, ownerUserId, "setup")).toMatchObject({ kind: "denied" });
    },
  );

  it("keeps funding, purchase and filing separate and honors a withdrawal between checks", async () => {
    const { admin, rpc } = rpcFixture("legacy", "sponsored", "sponsor_revoked", "legacy", "paid", "billing_review", "paid");
    expect(await usOwnerAccess(admin, studioId, ownerUserId, "setup")).toEqual({ kind: "legacy" });
    const first = await approved(admin);
    expect(await first.recheck("filing")).toBe("no_plan");
    expect(await first.recheck("purchase")).toBe("no_plan");
    expect(await first.recheck("purchase")).toBe("unreadable");
    const later = await approved(admin, "correction");
    expect(matchesUsSetup(later, studioId, ownerUserId)).toBe(false);
    expect(await later.recheck("setup")).toBe("no_plan");
    expect(await later.recheck("purchase")).toBe("no_plan");
    expect(await later.recheck("filing")).toBe("no_plan");
    expect(await later.recheck("correction")).toBe("ok");
    expect(rpc.mock.calls.map(([, p]) => (p as { p_stage: string }).p_stage)).toEqual([
      "setup", "setup", "purchase", "purchase", "correction", "filing", "correction",
    ]);
  });

  it("binds a definitive refusal to the issued access and exact claim generation", async () => {
    const { admin, rpc } = rpcFixture("sponsored", true, false, null);
    const access = await approved(admin);
    const proof = { studioId, claimKey: "fictional", leaseGeneration: 3, httpStatus: 400, refusalCode: 21422 };
    const persist = createProvisioningStore(admin, US_STUDIO_ACCOUNT, access).recordRefusal!;
    expect(await persist({ ...proof, studioId: other })).toBe(false);
    expect(await createProvisioningStore(admin, LEGACY, access).recordRefusal!(proof)).toBe(false);
    expect(await createProvisioningStore(admin, US_STUDIO_ACCOUNT, { ...access }).recordRefusal!(proof)).toBe(false);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(await persist(proof)).toBe(true);
    expect(rpc).toHaveBeenLastCalledWith("record_us_number_purchase_refusal", {
      p_studio_id: studioId, p_claim_key: "fictional", p_lease_generation: 3, p_http_status: 400, p_refusal_code: 21422,
    });
    expect(await persist(proof)).toBe(false);
    expect(await persist(proof)).toBe(false);
  });

  it("never passes the legacy exception at the locked purchase handoff or accepts a different account", async () => {
    const { admin, rpc } = rpcFixture("sponsored", [{ answer: "allowed", bought_today: 1, held_now: 2 }]);
    const access = await approved(admin);
    const buy = { studioId, claimKey: "fictional", leaseGeneration: 3 };
    for (const [account, key, id] of [
      [LEGACY, access, studioId],
      [US_STUDIO_ACCOUNT, { ...access }, studioId],
      [US_STUDIO_ACCOUNT, access, other],
    ] as const) {
      expect((await createProvisioningStore(admin, account, key).allowPurchase({ ...buy, studioId: id })).answer).toBe("unreadable");
    }
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(await createProvisioningStore(admin, US_STUDIO_ACCOUNT, access).allowPurchase(buy)).toEqual({
      answer: "allowed", boughtToday: 1, heldNow: 2,
    });
    expect(rpc).toHaveBeenLastCalledWith("allow_studio_number_purchase", {
      p_studio_id: studioId, p_claim_key: "fictional", p_lease_generation: 3, p_needs_no_plan: false,
    });
  });
});

describe("a studio subaccount is not created by browsing or posting a number", () => {
  it("selection and recovery read the single active account, without creating one", async () => {
    const account = { state: "active", studio_id: studioId, account_sid: US_SUB_SID };
    const { admin, rpc } = rpcFixture("paid", [], [account, account], [{ ...account, studio_id: other }], [{ ...account, state: "suspended" }], [account]);
    const access = await approved(admin);
    const ask = (handle: UsSetupAccess) => accountForSetup({
      admin, studioId, holdsNumber: false, kind: "fake",
      managed: { access: handle, ownerUserId, search: false, authorize: async () => true },
    });
    expect((await ask({ ...access })).ok).toBe(false);
    for (let i = 0; i < 4; i++) expect((await ask(access)).ok).toBe(false);
    expect(await ask(access)).toEqual({ ok: true, account: US_STUDIO_ACCOUNT });
    expect(rpc.mock.calls.slice(1)).toEqual(Array(5).fill(["studio_twilio_account", { p_studio_id: studioId, p_account_sid: null }]));
  });

  it("a withdrawal during the account lookup blocks creation and leaves an earlier account recoverable", async () => {
    const attempt = [{ result: "make", reference: "synthetic" }];
    const { admin, rpc } = rpcFixture(attempt, attempt, "saved");
    const findByReference = vi.fn().mockResolvedValueOnce({ ok: true, accountSids: [] })
      .mockResolvedValueOnce({ ok: true, accountSids: [US_SUB_SID] });
    const provider = { findByReference, create: vi.fn() };
    const authorize = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect((await ensureStudioSubaccount({ admin, provider, studioId, authorize })).ok).toBe(false);
    expect(await ensureStudioSubaccount({ admin, provider, studioId, authorize })).toEqual({ ok: true, account: US_STUDIO_ACCOUNT });
    expect(provider.create).not.toHaveBeenCalled();
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["begin_studio_twilio_account", "begin_studio_twilio_account", "save_studio_twilio_account"]);
  });
});
