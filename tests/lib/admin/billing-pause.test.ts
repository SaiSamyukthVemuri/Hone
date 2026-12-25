import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Operator } from "@/lib/commercial/server";

const H = vi.hoisted(() => ({ calls: [] as unknown[][], updates: [] as unknown[][], stripe: "ok" as "ok" | "refused" | "silent", open: null as null | Record<string, unknown>, subs: [{ subscription: "sub_1", canceledAt: null }] as unknown[] | null }));
vi.mock("server-only", () => ({}));
vi.mock("stripe", () => {
  class StripeInvalidRequestError extends Error {}
  class Stripe {
    static errors = { StripeInvalidRequestError };
    subscriptions = { update: async (...args: unknown[]) => {
      H.updates.push(args);
      if (H.stripe === "refused") throw new StripeInvalidRequestError("no");
      if (H.stripe === "silent") throw new Error("socket");
      return { pause_collection: (args[1] as { pause_collection: unknown }).pause_collection || null };
    } };
  }
  return { default: Stripe };
});
vi.mock("@/lib/admin/console-reads", () => ({ readSubscriptions: async () => H.subs }));
vi.mock("@/lib/commercial/server", () => ({ runCommand: async (_o: unknown, name: string, args: { p_result?: string }) => { H.calls.push([name, args.p_result ?? null]); return name === "ask_billing_pause" ? { status: "asked", pause: "p1" } : { status: args.p_result }; } }));
const { pauseBilling, resumeBilling } = await import("@/lib/admin/billing-pause");
const chain = { select: () => chain, eq: () => chain, in: () => chain, maybeSingle: async () => ({ data: H.open, error: null }) };
const operator = { id: "op", email: "op@example.test", admin: { from: () => chain } } as unknown as Operator;
beforeEach(() => { Object.assign(H, { calls: [], updates: [], stripe: "ok", open: null, subs: [{ subscription: "sub_1", canceledAt: null }] }); vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_x"); vi.spyOn(console, "error").mockImplementation(() => undefined); });

describe("pausing the billing of a studio", () => {
  it("a live key never reaches Stripe", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_live_x");
    expect([await pauseBilling(operator, "s", "why"), await resumeBilling(operator, "s", "why")]).toEqual(["not_here", "not_here"]);
    expect([H.calls, H.updates]).toEqual([[], []]);
  });
  it("writes the wish down, asks Stripe to void what comes, then settles", async () => {
    expect(await pauseBilling(operator, "s", "why")).toBe("paused");
    expect(H.updates).toEqual([["sub_1", { pause_collection: { behavior: "void" } }, { idempotencyKey: "hone-pause-p1" }]]);
    expect(H.calls).toEqual([["ask_billing_pause", null], ["settle_billing_pause", "paused"]]);
  });
  it("no answer stays open for a second try with the same key, a refusal does not", async () => {
    H.stripe = "silent";
    expect(await pauseBilling(operator, "s", "why")).toBe("unknown");
    expect(H.calls).toEqual([["ask_billing_pause", null]]);
    H.stripe = "refused";
    expect(await pauseBilling(operator, "s", "why")).toBe("refused");
    expect(H.calls.at(-1)).toEqual(["settle_billing_pause", "failed"]);
  });
  it("a studio without a running subscription is not paused", async () => {
    for (const [subs, said] of [[[], "no_subscription"], [[{ subscription: "sub_1", canceledAt: "2026-12-01" }], "no_subscription"], [null, "failed"]] as const) { H.subs = subs as unknown[] | null; expect(await pauseBilling(operator, "s", "why")).toBe(said); }
    expect(H.updates).toEqual([]);
  });
  it("resumes, and stays resuming until Stripe says so", async () => {
    H.open = { id: "p1", subscription_id: "sub_1", state: "paused" };
    H.stripe = "silent";
    expect(await resumeBilling(operator, "s", "why")).toBe("unknown");
    expect(H.calls).toEqual([["settle_billing_pause", "resuming"]]);
    H.stripe = "ok";
    expect(await resumeBilling(operator, "s", "why")).toBe("resumed");
    expect(H.updates.at(-1)).toEqual(["sub_1", { pause_collection: "" }, { idempotencyKey: "hone-resume-p1" }]);
  });
});
