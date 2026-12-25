import { beforeEach, describe, expect, it, vi } from "vitest";
import { compareMoneyWithStripe, FIRST_MONEY, ownBillingEvent, recordBillingEvent } from "@/lib/admin/business/record";

const TEST_ENV = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_x", HONE_BILLING_ACCOUNT_ID: "acct_1" };
const fact = { kind: "payment" } as never;
function database({ last = [] as { covers_to: string }[], fails = "" } = {}) {
  const saved: Record<string, unknown>[] = [];
  const rpc = vi.fn(async (name: string) => (name === fails ? { data: null, error: { code: "57014" } } : { data: 2, error: null }));
  const chain = { select: () => chain, eq: () => chain, order: () => chain, limit: async () => ({ data: last, error: null }), insert: async (row: Record<string, unknown>) => { saved.push(row); return { error: null }; } };
  return { admin: { rpc, from: () => chain } as never, rpc, saved };
}
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });

describe("an event from Stripe", () => {
  const client = (event: object) => ({ constructEvent: () => event }) as never;
  it("counts only for Hone's own account and the mode of this place", () => {
    expect(ownBillingEvent(client({ livemode: false }), "", "", TEST_ENV)).not.toBeNull();
    expect(ownBillingEvent(client({ livemode: false, account: "acct_1" }), "", "", TEST_ENV)).not.toBeNull();
    expect(ownBillingEvent(client({ livemode: false, account: "acct_studio" }), "", "", TEST_ENV)).toBeNull();
    expect(ownBillingEvent(client({ livemode: true }), "", "", TEST_ENV)).toBeNull();
  });
  it("is kept, and a failure of the record stays out of the answer to Stripe", async () => {
    const event = { livemode: false } as never;
    const { admin, rpc } = database();
    await recordBillingEvent(() => admin, { moneyFacts: async () => [fact] } as never, event);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["record_hone_money", "sync_hone_subscription_changes"]);
    const refused = database();
    await expect(recordBillingEvent(() => refused.admin, { moneyFacts: async () => { throw Object.assign(new Error("not allowed"), { statusCode: 403 }); } } as never, event)).resolves.toBeUndefined();
    expect(refused.saved).toMatchObject([{ live: false, ok: false, added: 0 }]);
    await expect(recordBillingEvent(() => { throw new Error("no database"); }, { moneyFacts: async () => [fact] } as never, event)).resolves.toBeUndefined();
  });
});

describe("a comparison with Stripe", () => {
  const reads = (facts = [[fact], [fact]]) => ({ moneySince: vi.fn(async (_: number, save: (f: never[]) => Promise<void>) => { for (const f of facts) await save(f); }) });
  it("starts at the first day of Hone's money, and later a while before the last good one", async () => {
    const first = database(), client = reads();
    expect(await compareMoneyWithStripe(first.admin, client as never, TEST_ENV)).toEqual({ ok: true, added: 4 });
    expect(client.moneySince.mock.calls[0]![0]).toBe(Date.parse(FIRST_MONEY) / 1000);
    expect(first.saved).toMatchObject([{ live: false, ok: true, added: 4, reason: null, covers_from: FIRST_MONEY }]);
    const later = database({ last: [{ covers_to: "2027-06-01T00:00:00.000Z" }] }), again = reads([]);
    await compareMoneyWithStripe(later.admin, again as never, TEST_ENV);
    expect(again.moneySince.mock.calls[0]![0]).toBe(Date.parse("2027-02-01T00:00:00.000Z") / 1000);
  });
  it("that breaks off is written down as failed, with what it had read", async () => {
    const { admin, saved } = database();
    const client = { moneySince: async (_: number, save: (f: never[]) => Promise<void>) => { await save([fact]); throw new Error("gone"); } };
    expect(await compareMoneyWithStripe(admin, client as never, TEST_ENV)).toEqual({ ok: false, added: 2 });
    expect(saved).toMatchObject([{ ok: false, added: 2 }]);
    expect(saved[0]!.reason).toBeTruthy();
    const broken = database({ fails: "record_hone_money" });
    expect(await compareMoneyWithStripe(broken.admin, reads() as never, TEST_ENV)).toEqual({ ok: false, added: 0 });
  });
});
