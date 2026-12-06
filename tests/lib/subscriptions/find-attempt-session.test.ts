import { beforeEach, expect, it, vi } from "vitest";

// Codex P2 (billing-client.ts:278): the lookup for an attempt's unbound Checkout session searched only sessions created up to
// attempt.created + 1860 s. A retry that started just before the attempt turned 31 minutes old can create its session after that,
// and an interrupted bind then left that payable session invisible: the caller read the empty answer as "nothing to recover" and
// expired the attempt or opened another. This drives the real client against a Stripe list that applies the `created` filter.
type Session = { id: string; created: number; status: string; metadata: Record<string, string> };
const store: Session[] = [];
const list = vi.fn((params: { created?: { gte?: number; lte?: number } }) => {
  const { gte = -Infinity, lte = Infinity } = params.created ?? {};
  const matching = store.filter((s) => s.created >= gte && s.created <= lte).sort((a, b) => b.created - a.created);
  return (async function* () {
    yield* matching;
  })();
});
const retrieve = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    checkout = { sessions: { list, retrieve } };
  },
}));

import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";

const ENV = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit", HONE_BILLING_WEBHOOK_SECRET: "whsec_unit" } as const;
const ATTEMPT = "00000000-0000-4000-8000-000000000002";
const CREATED = 1_800_000_000;

beforeEach(() => {
  store.length = 0;
  list.mockClear();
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
