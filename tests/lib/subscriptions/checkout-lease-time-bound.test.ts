import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-70 lease invariant, residual 1 (OPS review of LEASE-INVARIANT.md): a request that holds the checkout lease must not be able
// to outlive it. The lease is two minutes (0387 claim/expire, 0389's restart fence). Two ceilings bound a holder, and each is tied
// here to the lease so a change on either side goes red:
//   * the billing Stripe client's own worst case for one call: timeout x (1 + retries) plus the longest wait stripe-node honours;
//   * the function ceiling (maxDuration) of the pages whose server actions create or expire a session.
const options: Record<string, unknown>[] = [];
const list = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    checkout = { sessions: { list, retrieve: vi.fn() } };
    constructor(_key: string, opts: Record<string, unknown>) {
      options.push(opts);
    }
  },
}));

import {
  BILLING_STRIPE_MAX_NETWORK_RETRIES,
  BILLING_STRIPE_TIMEOUT_MS,
  STRIPE_NODE_MAX_RETRY_WAIT_SECONDS,
  billingStripeWorstCaseCallMs,
  createBillingStripeClient,
} from "@/lib/subscriptions/billing-client";
import { CHECKOUT_LEASE_SECONDS } from "@/lib/subscriptions/checkout-session";

const REPO = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(REPO, p), "utf8");
const ENV = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit", HONE_BILLING_WEBHOOK_SECRET: "whsec_unit" } as const;
const PAGES = ["app/(auth)/no-access/page.tsx", "app/(app)/settings/subscription/page.tsx", "app/signup/page.tsx"];

beforeEach(() => {
  options.length = 0;
  list.mockReset();
});

describe("no checkout lease holder can outlive the lease", () => {
  it("the lease length is the one the database enforces (0387 claim and expiry, 0389 restart fence)", () => {
    expect(CHECKOUT_LEASE_SECONDS).toBe(120);
    const m0387 = read("supabase/migrations/0387_sandbox_subscription_signup.sql");
    const body = (name: string, sql: string) => sql.slice(sql.indexOf("create function public." + name), sql.indexOf("$$;", sql.indexOf("create function public." + name)));
    for (const fn of ["claim_hone_checkout_generation", "expire_hone_checkout"]) {
      expect(body(fn, m0387).match(/interval '(\d+) minutes'/g)).toEqual(["interval '2 minutes'"]);
    }
    const restart = body("claim_hone_restart", read("supabase/migrations/0389_subscription_self_service.sql"));
    expect(restart.match(/interval '(\d+) minutes'/g)).toEqual(["interval '2 minutes'"]);
  });

  it("the billing Stripe client is built with an explicit timeout and retry count", () => {
    createBillingStripeClient(ENV);
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({ timeout: BILLING_STRIPE_TIMEOUT_MS, maxNetworkRetries: BILLING_STRIPE_MAX_NETWORK_RETRIES });
  });

  it("one Stripe call's worst case (every attempt timing out, the longest honoured wait between them) is well under the lease", () => {
    expect(billingStripeWorstCaseCallMs()).toBe(
      BILLING_STRIPE_TIMEOUT_MS * (1 + BILLING_STRIPE_MAX_NETWORK_RETRIES) + BILLING_STRIPE_MAX_NETWORK_RETRIES * STRIPE_NODE_MAX_RETRY_WAIT_SECONDS * 1000,
    );
    expect(billingStripeWorstCaseCallMs()).toBeLessThan(CHECKOUT_LEASE_SECONDS * 1000);
  });

  it("the waits assumed are stripe-node's own: it honours Retry-After up to 60 s and backs off at most 5 s", () => {
    // Pinned against the installed SDK, so an upgrade that lengthens either goes red here rather than silently past the lease.
    expect(read("node_modules/stripe/cjs/RequestSender.js")).toMatch(/const MAX_RETRY_AFTER_WAIT = 60;/);
    expect(read("node_modules/stripe/cjs/stripe.core.js")).toMatch(/const MAX_NETWORK_RETRY_DELAY_SEC = 5;/);
    expect(STRIPE_NODE_MAX_RETRY_WAIT_SECONDS).toBe(60);
  });

  it.each(PAGES)("%s caps its server actions' run time below the lease and inside the restart fence", (page) => {
    const m = read(page).match(/^export const maxDuration = (\d+);$/m);
    expect(m).not.toBeNull();
    const seconds = Number(m![1]);
    expect(seconds).toBeLessThanOrEqual(60);
    // Restart: a create is sent only by a request that started within 60 s of the intent's claim, and the intent is replaced only
    // at 120 s or later, so the request must have ended before the replacement can be claimed.
    expect(60 + seconds).toBeLessThan(CHECKOUT_LEASE_SECONDS);
  });

  it("the server actions that create or expire a session are invoked only from those pages", () => {
    const { execSync } = require("node:child_process") as typeof import("node:child_process");
    const users = (name: string) =>
      execSync(`grep -rlw ${name} app components lib || true`, { cwd: REPO, encoding: "utf8" }).split("\n").filter(Boolean).sort();
    expect(users("beginStudioCheckout")).toEqual(["app/(auth)/no-access/checkout-action.ts", "app/(auth)/no-access/page.tsx"]);
    expect(users("restartSubscription")).toEqual(["app/(app)/settings/subscription/actions.ts", "app/(app)/settings/subscription/page.tsx"]);
    // An existing owner's "create another studio" checkout (#1878) runs under /signup's ceiling: only its form calls the action,
    // and that form is rendered by /signup alone (asserted next).
    expect(users("beginAnotherStudioCheckout")).toEqual([
      "app/(auth)/no-access/checkout-action.ts", "app/signup/ExistingStudioChoice.tsx",
    ]);
    // The action's file names the component only in a comment; the component is rendered by /signup alone.
    expect(users("ExistingStudioChoice").filter((f) => f !== "app/(auth)/no-access/checkout-action.ts")).toEqual([
      "app/signup/ExistingStudioChoice.tsx", "app/signup/page.tsx",
    ]);
  });
});

describe("the restart lookup is bounded to the studio's own Stripe customer", () => {
  it("lists only the customer's sessions when the intent names one, and still has no upper time bound", async () => {
    list.mockImplementation(() => (async function* () {})());
    const client = createBillingStripeClient(ENV);
    await client.findAttemptSession({ id: "intent-1", created: 1_800_000_000, session: null, customer: "cus_studio" });
    expect(list).toHaveBeenCalledWith({ created: { gte: 1_800_000_000 - 60 }, customer: "cus_studio", limit: 100 });
    await client.findAttemptSession({ id: "attempt-1", created: 1_800_000_000, session: null });
    expect(list).toHaveBeenLastCalledWith({ created: { gte: 1_800_000_000 - 60 }, limit: 100 });
  });
});
