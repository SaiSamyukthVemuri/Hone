import { beforeEach, expect, it, vi } from "vitest";

// Codex P2 (billing-client.ts:278): the lookup for an attempt's unbound Checkout session searched only sessions created up to
// attempt.created + 1860 s. A retry that started just before the attempt turned 31 minutes old can create its session after that,
// and an interrupted bind then left that payable session invisible: the caller read the empty answer as "nothing to recover" and
// expired the attempt or opened another. This drives the real client against a Stripe list that applies the `created` filter.
type Session = { id: string; created: number; status: string; metadata: Record<string, string>; subscription?: string };
const store: Session[] = [];
const list = vi.fn((params: { created?: { gte?: number; lte?: number } }) => {
  const { gte = -Infinity, lte = Infinity } = params.created ?? {};
  const matching = store.filter((s) => s.created >= gte && s.created <= lte).sort((a, b) => b.created - a.created);
  return (async function* () {
    yield* matching;
  })();
});
const retrieve = vi.fn(async (id: string) => store.find((s) => s.id === id));
const subscription = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    on() {}
    checkout = { sessions: { list, retrieve } };
    subscriptions = { retrieve: subscription };
  },
}));

import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";

const ENV = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit", HONE_BILLING_WEBHOOK_SECRET: "whsec_unit" } as const;
const ATTEMPT = "00000000-0000-4000-8000-000000000002";
const CREATED = 1_800_000_000;

beforeEach(() => {
  store.length = 0;
  list.mockClear();
  subscription.mockReset();
});

it.each([0, 1859, 1865, 3600])("finds the attempt's unbound session created %is after the attempt", async (offset) => {
  store.push({ id: "cs_other", created: CREATED + offset, status: "open", metadata: { hone_attempt_id: "someone-else" } });
  store.push({ id: "cs_late", created: CREATED + offset, status: "open", metadata: { hone_attempt_id: ATTEMPT } });
  const found = await createBillingStripeClient(ENV).findAttemptSession({ id: ATTEMPT, created: CREATED, session: null });
  expect(found?.id).toBe("cs_late");
});

it("returns the attempt's newest session when an earlier generation's session has expired", async () => {
  store.push({ id: "cs_gen_1", created: CREATED + 10, status: "expired", metadata: { hone_attempt_id: ATTEMPT } });
  store.push({ id: "cs_gen_2", created: CREATED + 1900, status: "open", metadata: { hone_attempt_id: ATTEMPT } });
  const found = await createBillingStripeClient(ENV).findAttemptSession({ id: ATTEMPT, created: CREATED, session: null });
  expect(found?.id).toBe("cs_gen_2");
});

it("still ignores sessions created before the attempt existed", async () => {
  store.push({ id: "cs_before", created: CREATED - 3600, status: "open", metadata: { hone_attempt_id: ATTEMPT } });
  const found = await createBillingStripeClient(ENV).findAttemptSession({ id: ATTEMPT, created: CREATED, session: null });
  expect(found).toBeNull();
});

// A finished Checkout keeps its purchase closed until Stripe says that the subscription it made is over for good.
const paidSession = { id: "cs_paid", created: CREATED + 5, status: "complete", subscription: "sub_first", metadata: { hone_attempt_id: ATTEMPT } };
it.each([
  ["canceled", true], ["incomplete_expired", true],
  ["active", false], ["trialing", false], ["past_due", false], ["unpaid", false], ["incomplete", false], ["paused", false],
])("a finished Checkout whose subscription is %s: the purchase has ended is %s, bound or found", async (status, ended) => {
  store.push(paidSession);
  subscription.mockResolvedValue({ id: "sub_first", status });
  for (const session of ["cs_paid", null]) {
    expect(await createBillingStripeClient(ENV).findAttemptSession({ id: ATTEMPT, created: CREATED, session })).toMatchObject({ id: "cs_paid", purchaseEnded: ended });
  }
  expect(subscription.mock.calls).toEqual([["sub_first"], ["sub_first"]]);
});

it("an unfinished Checkout, or one without a subscription, has not ended, and an unread subscription is an error, not an answer", async () => {
  store.push({ ...paidSession, subscription: undefined }, { ...paidSession, id: "cs_open", status: "open" });
  for (const session of ["cs_paid", "cs_open"]) {
    expect(await createBillingStripeClient(ENV).findAttemptSession({ id: ATTEMPT, created: CREATED, session })).toMatchObject({ purchaseEnded: false });
  }
  expect(subscription).not.toHaveBeenCalled();
  store.splice(0, 2, paidSession);
  subscription.mockRejectedValue(new Error("away"));
  await expect(createBillingStripeClient(ENV).findAttemptSession({ id: ATTEMPT, created: CREATED, session: "cs_paid" })).rejects.toThrow("away");
});
