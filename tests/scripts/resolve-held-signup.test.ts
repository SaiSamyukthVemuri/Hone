import { describe, expect, it, vi } from "vitest";
import { BILLING_STRIPE_API_VERSION } from "@/lib/subscriptions/billing-client";
// prettier-ignore
// @ts-expect-error - .mjs utility ships without type declarations
import { STRIPE_API_VERSION, billingLivemodeFromKey, parseArgs, resolveHeldSignup, scheduledEnd } from "../../scripts/billing/resolve-held-signup.mjs";

// D-S1. A cancellation scheduled or completed at Stripe while a purchase is HELD is refused by the recorders (the
// attempt is not yet paid). Resolving the hold must replay the subscription's latest state, or Hone shows Active.

const ATTEMPT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const STUDIO = "33333333-3333-4333-8333-333333333333";
const READ_AT = "2026-12-07T12:00:00.000Z";
const PERIOD_END = 1_800_000_000;

type Sub = {
  id: string; status: string; customer: string; livemode: boolean; cancel_at: number | null;
  cancel_at_period_end: boolean; metadata: Record<string, string>; items: { current_period_end: number | null }[];
};

function sub(over: Partial<Sub> = {}): Sub {
  return {
    id: "sub_held", status: "active", customer: "cus_held", livemode: false, cancel_at: null,
    cancel_at_period_end: false, metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER },
    items: [{ current_period_end: PERIOD_END }], ...over,
  };
}

function deps(current: Sub, outcome = "provisioned") {
  return {
    resolve: vi.fn(async () => outcome),
    retrieveSubscription: vi.fn(async () => current),
    findSubscription: vi.fn(async () => [current]),
    recordCancellation: vi.fn<(cmd: Record<string, unknown>) => Promise<boolean>>(async () => true),
    recordSchedule: vi.fn<(cmd: Record<string, unknown>) => Promise<boolean>>(async () => true),
    now: () => "2026-12-07T12:00:00.500Z",
  };
}

const bind = { attempt: ATTEMPT, action: "bind", studio: STUDIO, actor: "ops", subscription: "sub_held" };

describe("resolving a held purchase replays the subscription's latest cancellation state", () => {
  it("a period-end cancel scheduled during the hold is recorded after bind", async () => {
    const d = deps(sub({ cancel_at_period_end: true }), "bound_existing");
    const r = await resolveHeldSignup(bind, d);
    expect(d.resolve).toHaveBeenCalledWith({ p_attempt: ATTEMPT, p_action: "bind", p_studio: STUDIO, p_actor: "ops" });
    expect(d.recordSchedule).toHaveBeenCalledWith({
      p_subscription: "sub_held", p_customer: "cus_held", p_attempt: ATTEMPT, p_user: USER,
      p_cancel_at: new Date(PERIOD_END * 1000).toISOString(), p_event_at: READ_AT,
    });
    expect(d.recordCancellation).not.toHaveBeenCalled();
    expect(r).toMatchObject({ outcome: "bound_existing", reconcile: "schedule_recorded", exitCode: 0 });
  });

  it("an explicit cancel_at scheduled during the hold is recorded after new_studio", async () => {
    const d = deps(sub({ cancel_at: PERIOD_END - 100 }));
    const r = await resolveHeldSignup({ ...bind, action: "new_studio", studio: null }, d);
    expect(d.resolve).toHaveBeenCalledWith({ p_attempt: ATTEMPT, p_action: "new_studio", p_studio: null, p_actor: "ops" });
    expect(d.recordSchedule.mock.calls[0]?.[0]?.p_cancel_at).toBe(new Date((PERIOD_END - 100) * 1000).toISOString());
    expect(r.exitCode).toBe(0);
  });

  it.each(["bind", "new_studio"])("blocks %s if Stripe canceled while held", async (action) => {
    const d = deps(sub({ status: "canceled" }));
    expect(await resolveHeldSignup({ ...bind, action }, d)).toMatchObject({ outcome: "subscription_canceled", exitCode: 2 });
    expect(d.resolve).not.toHaveBeenCalled();
  });

  it("a stale active search cannot override a canceled subscription", async () => {
    const d = deps(sub({ status: "canceled" }));
    d.findSubscription.mockResolvedValue([sub()]);
    expect(await resolveHeldSignup({ ...bind, subscription: undefined }, d)).toMatchObject({ outcome: "subscription_canceled" });
    expect(d.resolve).not.toHaveBeenCalled();
  });

  it("records cancellation between the precheck and resolution", async () => {
    const d = deps(sub({ status: "canceled" }));
    d.retrieveSubscription.mockResolvedValueOnce(sub());
    const r = await resolveHeldSignup(bind, d);
    expect(d.recordCancellation).toHaveBeenCalledWith({ p_subscription: "sub_held", p_customer: "cus_held", p_attempt: ATTEMPT, p_user: USER });
    expect(d.recordSchedule).not.toHaveBeenCalled();
    expect(r).toMatchObject({ reconcile: "canceled_recorded", exitCode: 0 });
  });

  it("with no cancellation at Stripe the replay records no schedule", async () => {
    const d = deps(sub());
    await resolveHeldSignup(bind, d);
    expect(d.recordSchedule.mock.calls[0]?.[0]?.p_cancel_at).toBeNull();
  });

  it("the replay reads Stripe after the resolution, not before", async () => {
    const order: string[] = [];
    const d = deps(sub({ cancel_at_period_end: true }));
    d.resolve.mockImplementation(async () => { order.push("resolve"); return "provisioned"; });
    d.retrieveSubscription.mockImplementation(async () => { order.push("retrieve"); return sub({ cancel_at_period_end: true }); });
    await resolveHeldSignup(bind, d);
    expect(order).toEqual(["retrieve", "resolve", "retrieve"]);
  });

  it("a recorder that refuses the replay fails the run", async () => {
    const d = deps(sub({ cancel_at_period_end: true }));
    d.recordSchedule.mockResolvedValue(false);
    expect(await resolveHeldSignup(bind, d)).toMatchObject({ reconcile: "unrecorded", exitCode: 1 });
  });

  it("reconcile-only replays without resolving again (a rerun after a crash between the two)", async () => {
    const d = deps(sub({ status: "canceled" }));
    const r = await resolveHeldSignup({ attempt: ATTEMPT, reconcileOnly: true, subscription: "sub_held" }, d);
    expect(d.resolve).not.toHaveBeenCalled();
    expect(d.recordCancellation).toHaveBeenCalledOnce();
    expect(r.exitCode).toBe(0);
  });
});

describe("nothing is replayed when the hold was not resolved to a studio", () => {
  it.each(["refused", "released"])("%s: no Stripe read after the RPC and no recorder call", async (outcome) => {
    const d = deps(sub(), outcome);
    const r = await resolveHeldSignup(bind, d);
    expect(d.retrieveSubscription).toHaveBeenCalledTimes(1);
    expect(d.recordCancellation).not.toHaveBeenCalled();
    expect(d.recordSchedule).not.toHaveBeenCalled();
    expect(r.exitCode).toBe(outcome === "released" ? 0 : 1);
  });

  it("release checks Stripe first and replays nothing", async () => {
    const d = { ...deps(sub({ status: "canceled" }), "released"), live: false, readReleasePayments: vi.fn(async () => [{ collected: 4900 }]) };
    const r = await resolveHeldSignup({ attempt: ATTEMPT, action: "release", actor: "ops" }, d);
    expect(d.findSubscription).toHaveBeenCalledTimes(1);
    expect(d.readReleasePayments).toHaveBeenCalledTimes(1);
    expect(d.recordCancellation).not.toHaveBeenCalled();
    expect(d.recordSchedule).not.toHaveBeenCalled();
    expect(r).toMatchObject({ outcome: "released", exitCode: 0 });
  });
});

describe("the subscription must belong to the attempt before anything is written", () => {
  it.each([
    ["another attempt's subscription", sub({ metadata: { hone_attempt_id: STUDIO, hone_user_id: USER } })],
    ["a live-mode subscription under a test key", sub({ livemode: true })],
    ["a subscription with no user", sub({ metadata: { hone_attempt_id: ATTEMPT } })],
    ["a different subscription id", sub({ id: "sub_other" })],
  ])("%s: refused before the RPC", async (_label, wrong) => {
    const d = deps(wrong);
    const r = await resolveHeldSignup(bind, d);
    expect(d.resolve).not.toHaveBeenCalled();
    expect(d.recordSchedule).not.toHaveBeenCalled();
    expect(r).toMatchObject({ outcome: "subscription_mismatch", exitCode: 2 });
  });

  it("without --subscription it finds exactly one subscription by the attempt id", async () => {
    const d = deps(sub({ cancel_at_period_end: true }));
    const r = await resolveHeldSignup({ ...bind, subscription: undefined }, d);
    expect(d.findSubscription).toHaveBeenCalledWith(ATTEMPT);
    expect(r.exitCode).toBe(0);
  });

  it("zero or several matches by attempt id refuse before the RPC", async () => {
    for (const found of [[], [sub(), sub({ id: "sub_two" })]]) {
      const d = deps(sub());
      d.findSubscription.mockResolvedValue(found);
      const r = await resolveHeldSignup({ ...bind, subscription: undefined }, d);
      expect(d.resolve).not.toHaveBeenCalled();
      expect(r.exitCode).toBe(2);
    }
  });
});

describe("arguments and the Stripe end date", () => {
  it("parses a bind, a new_studio, a release and a reconcile-only run", () => {
    expect(parseArgs(["--attempt", ATTEMPT, "--action", "bind", "--studio", STUDIO, "--actor", "ops", "--subscription", "sub_x"]))
      .toEqual({ attempt: ATTEMPT, action: "bind", studio: STUDIO, actor: "ops", subscription: "sub_x", reconcileOnly: false });
    expect(parseArgs(["--attempt", ATTEMPT, "--action", "new_studio", "--actor", "ops"]))
      .toMatchObject({ action: "new_studio", studio: null });
    expect(parseArgs(["--attempt", ATTEMPT, "--reconcile-only"])).toMatchObject({ reconcileOnly: true });
  });

  it("refuses malformed arguments", () => {
    expect(() => parseArgs(["--attempt", "nope", "--action", "bind", "--studio", STUDIO, "--actor", "ops"])).toThrow();
    expect(() => parseArgs(["--attempt", ATTEMPT, "--action", "bind", "--actor", "ops"])).toThrow();
    expect(() => parseArgs(["--attempt", ATTEMPT, "--action", "new_studio", "--studio", STUDIO, "--actor", "ops"])).toThrow();
    expect(() => parseArgs(["--attempt", ATTEMPT, "--action", "drop", "--actor", "ops"])).toThrow();
    expect(() => parseArgs(["--attempt", ATTEMPT, "--action", "bind", "--studio", STUDIO])).toThrow();
  });

  it("reads the end date the way the webhook does", () => {
    expect(scheduledEnd(sub())).toBeNull();
    expect(scheduledEnd(sub({ cancel_at: 1000 }))).toBe(new Date(1_000_000).toISOString());
    expect(scheduledEnd(sub({ cancel_at_period_end: true }))).toBe(new Date(PERIOD_END * 1000).toISOString());
  });

  it("pins the app's Stripe API version", () => {
    expect(STRIPE_API_VERSION).toBe(BILLING_STRIPE_API_VERSION);
  });
});

describe("HON-249: the key decides the mode, and the subscription must be in it", () => {
  it("sk_test_ and rk_test_ are test, sk_live_ and rk_live_ are live, and anything else fails closed", () => {
    for (const key of ["sk_test_x", "rk_test_x"]) expect(billingLivemodeFromKey(key)).toBe(false);
    for (const key of ["sk_live_x", "rk_live_x"]) expect(billingLivemodeFromKey(key)).toBe(true);
    for (const bad of [undefined, "", "rk_x", "pk_live_x", "live"]) {
      expect(() => billingLivemodeFromKey(bad)).toThrow(/must be a Stripe server key/);
    }
  });
  it("under a live key a live subscription is resolved and replayed", async () => {
    const d = { ...deps(sub({ livemode: true, cancel_at_period_end: true }), "bound_existing"), live: true };
    const r = await resolveHeldSignup(bind, d);
    expect(d.resolve).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ reconcile: "schedule_recorded", exitCode: 0 });
  });
  it("under a live key a test subscription is refused before the RPC", async () => {
    const d = { ...deps(sub({ livemode: false })), live: true };
    const r = await resolveHeldSignup(bind, d);
    expect(d.resolve).not.toHaveBeenCalled();
    expect(r).toMatchObject({ outcome: "subscription_mismatch", exitCode: 2 });
  });
});
