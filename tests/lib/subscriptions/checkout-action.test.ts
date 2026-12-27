import { POLICY_ACCEPTED } from "@/lib/legal/policy-acceptance";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginStudioCheckout } from "@/app/(auth)/no-access/checkout-action";
import { CHARGE_CONSENT_LABEL, CHARGE_CONSENT_VERSION, chargeConsentDetails, chargeConsentValue } from "@/lib/subscriptions/charge-consent";
import { COMMERCIAL_AGREEMENT } from "@/lib/subscriptions/policy-consent";
import {
  fakeBilling,
  price,
  SOLO_PRICE,
  STUDIO_PRICE,
  ENV_ON,
} from "./helpers/fake-billing-client";
import { namingPolicy, savedPolicy } from "./helpers/saved-policy";

const hooks = vi.hoisted(() => ({
  rpc: vi.fn(),
  consents: vi.fn(),
  user: vi.fn(),
  billing: vi.fn(),
  origin: vi.fn(() => "https://sandbox.example.test"),
  // The signed-in user's own reads (row security): receptionist rows and their one pending invitation. Default: neither.
  receptionistRows: vi.fn(),
  invitation: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error("redirect " + to);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: hooks.user },
    rpc: (fn: string) => (fn === "my_pending_invitation" ? hooks.invitation() : Promise.resolve({ data: null, error: { message: fn } })),
    from: () => {
      let activeOnly = false;
      const q = {
        select: () => q,
        eq: (column: string, value: unknown) => {
          if (column === "active") activeOnly = value === true;
          return q;
        },
        limit: async () => {
          const result = await hooks.receptionistRows();
          if (!activeOnly || !result.data) return result;
          return { ...result, data: result.data.filter((row: { active: boolean }) => row.active) };
        },
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ ...savedPolicy(), rpc: namingPolicy((fn: string, args: unknown) => (fn === "record_hone_checkout_consents" ? hooks.consents(args) : hooks.rpc(fn, args))) }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: hooks.origin }));
vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: hooks.billing,
}));

const user = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "owner@example.test",
  email_confirmed_at: "2026-01-01",
};
const checkoutUrl = "https://checkout.stripe.com/c/pay/test";
function attempt(plan = "solo") {
  return {
    id: "00000000-0000-4000-8000-000000000002",
    plan,
    country: "US",
    state: "open",
    created: Math.floor(Date.now() / 1000),
    email: user.email,
    session: null,
    url: null,
  };
}
function submit(plan = "solo") {
  const form = new FormData();
  form.set("plan", plan);
  form.set("studio", "Sandbox studio");
  form.set("owner", "Test owner");
  form.set("charge_consent", chargeConsentValue(plan as "solo" | "studio"));
  form.set("consent", POLICY_ACCEPTED);
  form.set("country", "US");
  return beginStudioCheckout(form);
}
beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  hooks.consents.mockResolvedValue({ data: true, error: null });
  hooks.user.mockResolvedValue({ data: { user } });
  hooks.origin.mockReturnValue("https://sandbox.example.test");
  hooks.receptionistRows.mockResolvedValue({ data: [], error: null });
  hooks.invitation.mockResolvedValue({ data: { status: "no_invitation" }, error: null });
});

// An active receptionist's direct submit is refused before any signup attempt or Stripe call.
// 0437 (AUD1878-06, Sam, 7 Dec): a studio's pending receptionist INVITATION no longer stops a purchase, because any owner
// can invite any address; tests/app/selfserve-invitation-and-page-review.test.ts pins that it is claimed.
it.each([
  ["an active receptionist row", () => hooks.receptionistRows.mockResolvedValue({ data: [{ id: "r1", active: true }], error: null })],
  ["a failed read", () => hooks.receptionistRows.mockResolvedValue({ data: null, error: { message: "x" } })],
])("refuses checkout for %s without claiming a signup", async (_label, arrange) => {
  arrange();
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  await expect(submit()).rejects.toThrow(/^redirect \/no-access$/);
  expect(hooks.rpc).not.toHaveBeenCalled();
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
});
afterEach(() => vi.unstubAllEnvs());

it("starts checkout for a former receptionist with no active membership", async () => {
  hooks.receptionistRows.mockResolvedValue({ data: [{ id: "r2", active: false }], error: null });
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockResolvedValueOnce({ data: attempt() }).mockResolvedValueOnce({ data: 1 }).mockResolvedValueOnce({ data: true });

  await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
  expect(hooks.rpc.mock.calls[0]?.[0]).toBe("claim_hone_signup");
  expect(stripe.calls.createCheckoutSession).toHaveLength(1);
});

// Codex P2 (#2112): several pending invitations and no membership is not a membership. The gate lets the purchase
// reach the signup command, which decides; the gate itself no longer refuses it.
it("several pending invitations reach the signup command instead of being sent to /no-access", async () => {
  hooks.invitation.mockResolvedValue({ data: { status: "ambiguous" }, error: null });
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockResolvedValue({ data: null, error: { message: "stop after the claim" } });
  await submit().catch(() => undefined);
  expect(hooks.rpc.mock.calls[0]?.[0]).toBe("claim_hone_signup");
});

// Codex P2 4817689370 (#1878): a paid owner accepts the current Terms of Service and Privacy Policy, as an invited owner
// does on the acceptance page. The box is unchecked by default; without it nothing is claimed and Stripe is never called.
// With it, the purchase command records the server's current versions (0430); the browser sends none.
it.each([
  ["no acceptance field", null],
  ["an empty value", ""],
  ["false", "false"],
  ["a value the box never sends", "yes"],
])("refuses a purchase without the current-policies acceptance (%s)", async (_label, value) => {
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  const form = new FormData();
  form.set("plan", "solo");
  form.set("charge_consent", chargeConsentValue("solo"));
  if (value !== null) form.set("consent", value);
  await expect(beginStudioCheckout(form)).rejects.toThrow(/^redirect \/no-access\?reason=checkout-consent&plan=solo$/);
  expect(hooks.rpc).not.toHaveBeenCalled();
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
});

// The monthly charge has its own box, apart from the Terms. Its value names the words and the plan it was shown for.
it.each([
  ["no charge box", null],
  ["the Terms box's own value", "on"],
  ["the box of the other plan", chargeConsentValue("studio")],
  ["a box with earlier words", "2026-01-01.solo"],
])("refuses a purchase without the charge authorization for this plan (%s)", async (_label, value) => {
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  const form = new FormData();
  form.set("plan", "solo");
  form.set("consent", POLICY_ACCEPTED);
  form.set("country", "US");
  if (value !== null) form.set("charge_consent", value);
  await expect(beginStudioCheckout(form)).rejects.toThrow(/^redirect \/no-access\?reason=checkout-charge&plan=solo&country=US$/);
  expect(hooks.rpc).not.toHaveBeenCalled();
  expect(hooks.consents).not.toHaveBeenCalled();
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
});

it.each([["solo", SOLO_PRICE, 4900], ["studio", STUDIO_PRICE, 9900]] as const)(
  "saves what the owner agreed to for %s before Stripe is asked",
  async (plan, id, amount) => {
    const stripe = fakeBilling({ prices: { [id]: price({ id, unit_amount: amount }) }, checkoutUrl });
    hooks.billing.mockReturnValue(stripe);
    hooks.rpc.mockResolvedValueOnce({ data: attempt(plan) }).mockResolvedValueOnce({ data: 1 }).mockResolvedValueOnce({ data: true });
    hooks.consents.mockImplementation(async () => {
      expect(stripe.calls.createCheckoutSession).toHaveLength(0);
      return { data: true, error: null };
    });
    await expect(submit(plan)).rejects.toThrow("redirect " + checkoutUrl);
    expect(hooks.consents.mock.calls).toEqual([[{
      p_attempt: attempt().id, p_user: user.id, p_restart: null, p_plan: plan, p_price_minor: amount, p_price_currency: "usd",
      p_charge_version: CHARGE_CONSENT_VERSION, p_charge_text: [COMMERCIAL_AGREEMENT, CHARGE_CONSENT_LABEL, chargeConsentDetails(plan)].join(" "),
    }]]);
  },
);

it.each([
  ["the database has no such command yet", { data: null, error: { code: "PGRST202" } }],
  ["the purchase is not this owner's open one", { data: false, error: null }],
])("opens no Checkout when the consent is not saved: %s", async (_label, answer) => {
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockResolvedValue({ data: { ...attempt(), url: checkoutUrl, session: "cs_test" } });
  hooks.consents.mockResolvedValue(answer);
  await expect(submit()).rejects.toThrow("reason=checkout-unavailable");
  expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual(["claim_hone_signup"]);
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
});

it("no policy version of the browser's own is passed on", async () => {
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockResolvedValueOnce({ data: attempt() }).mockResolvedValueOnce({ data: 1 }).mockResolvedValueOnce({ data: true });
  const form = new FormData();
  form.set("plan", "solo");
  form.set("charge_consent", chargeConsentValue("solo"));
  form.set("consent", POLICY_ACCEPTED);
  form.set("country", "US");
  form.set("terms_version", "1999-01-01");
  await expect(beginStudioCheckout(form)).rejects.toThrow("redirect " + checkoutUrl);
  expect(hooks.rpc.mock.calls[0]).toEqual(["claim_hone_signup", expect.not.objectContaining({ terms_version: expect.anything() })]);
  expect(Object.keys(hooks.rpc.mock.calls[0][1]).sort()).toEqual(["p_country", "p_owner", "p_plan", "p_studio", "p_user"]);
});

it.each([
  ["solo", SOLO_PRICE, 4900],
  ["studio", STUDIO_PRICE, 9900],
] as const)(
  "binds the verified owner and the %s price before redirecting to checkout",
  async (plan, id, amount) => {
    const a = attempt(plan);
    const stripe = fakeBilling({
      prices: { [id]: price({ id, unit_amount: amount }) },
      checkoutUrl,
    });
    hooks.billing.mockReturnValue(stripe);
    hooks.rpc
      .mockResolvedValueOnce({ data: a })
      .mockResolvedValueOnce({ data: 1 })
      .mockResolvedValueOnce({ data: true });
    await expect(submit(plan)).rejects.toThrow("redirect " + checkoutUrl);
    expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual([
      "claim_hone_signup",
      "claim_hone_checkout_generation",
      "bind_hone_checkout",
    ]);
    expect(stripe.calls.createCheckoutSession).toHaveLength(1);
    expect(stripe.calls.createCheckoutSession[0]).toMatchObject({
      priceId: id,
      customerEmail: user.email,
      clientReferenceId: user.id,
      attemptId: a.id,
      generation: 1,
      metadata: {
        hone_plan: plan,
        hone_attempt_id: a.id,
        hone_user_id: user.id,
      },
    });
  },
);

it("with no webhook signing secret, claims nothing and sends no one to an existing checkout", async () => {
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "");
  hooks.billing.mockReturnValue(fakeBilling());
  hooks.rpc.mockResolvedValue({ data: { ...attempt(), url: checkoutUrl, session: "cs_test" } });
  await expect(submit()).rejects.toThrow(/^redirect \/no-access$/);
  expect(hooks.rpc).not.toHaveBeenCalled();
});

it("reuses a bound checkout and starts no other plan while Stripe still reports it open", async () => {
  const stripe = fakeBilling({ prior: { id: "cs_test", status: "open", url: checkoutUrl, expires_at: Math.floor(Date.now() / 1000) + 20 * 60 } });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockResolvedValue({
    data: { ...attempt(), url: checkoutUrl, session: "cs_test" },
  });
  await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
  await expect(submit("studio")).rejects.toThrow("reason=checkout-close&plan=studio&country=US");
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
});

// Past 31 minutes an UNBOUND attempt is reconciled while this request holds the generation lease: the lookup made under it decides,
// and the expiry passes the request's own generation (0387), so no request can open a session between that lookup and the expiry.
it.each(["complete", "expired"] as const)(
  "reconciles an interrupted checkout reported as %s",
  async (status) => {
    const a = { ...attempt(), created: Math.floor(Date.now() / 1000) - 3600 };
    const findAttemptSession = vi
      .fn()
      .mockResolvedValue({ id: "cs_old", status });
    hooks.billing.mockReturnValue({ findAttemptSession });
    hooks.rpc.mockImplementation(async (fn: string) =>
      fn === "claim_hone_signup" ? { data: a } : fn === "claim_hone_checkout_generation" ? { data: 3 } : { data: true });
    await expect(submit()).rejects.toThrow(
      status === "complete" ? "confirming-payment" : "checkout-expired",
    );
    expect(findAttemptSession).toHaveBeenCalledWith(a);
    expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual(
      status === "complete"
        ? ["claim_hone_signup", "claim_hone_checkout_generation", "release_hone_checkout_generation"]
        : ["claim_hone_signup", "claim_hone_checkout_generation", "expire_hone_checkout"],
    );
    if (status === "expired")
      expect(hooks.rpc.mock.calls[2][1]).toEqual({ p_attempt: a.id, p_user: user.id, p_session: "cs_old", p_generation: 3 });
  },
);

// A BOUND attempt has exactly one session, the bound one, so it is reconciled by that session alone, with no lease.
it("expires a bound attempt whose session Stripe reports expired, without a lease", async () => {
  const a = { ...attempt(), created: Math.floor(Date.now() / 1000) - 3600, session: "cs_bound", url: checkoutUrl };
  hooks.billing.mockReturnValue({ findAttemptSession: vi.fn().mockResolvedValue({ id: "cs_bound", status: "expired" }) });
  hooks.rpc.mockImplementation(async (fn: string) => (fn === "claim_hone_signup" ? { data: a } : { data: true }));
  await expect(submit()).rejects.toThrow("checkout-expired");
  expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual(["claim_hone_signup", "expire_hone_checkout"]);
  expect(hooks.rpc.mock.calls[1][1]).toMatchObject({ p_session: "cs_bound", p_generation: null });
});

// A first payment that was refused, refunded and canceled in Stripe: Stripe's answer reopens the purchase, never the buyer's page.
describe("a finished Checkout", () => {
  const paid = (age: number) => ({ ...attempt(), created: Math.floor(Date.now() / 1000) - age, session: "cs_bound", url: checkoutUrl });
  const setup = (age: number, purchaseEnded: boolean, expired = true) => {
    const stripe = fakeBilling({ prior: { id: "cs_bound", status: "complete", url: null, expires_at: 0, purchaseEnded } as never });
    hooks.billing.mockReturnValue(stripe);
    hooks.rpc.mockImplementation(async (fn: string) => ({ data: fn === "claim_hone_signup" ? paid(age) : expired }));
    return stripe;
  };
  const commands = () => hooks.rpc.mock.calls.map((c) => c[0]);

  it.each([60, 3600])("whose subscription has ended lets the buyer choose again, %is after it began, on either plan", async (age) => {
    for (const plan of ["solo", "studio"]) {
      hooks.rpc.mockClear();
      const stripe = setup(age, true);
      await expect(submit(plan)).rejects.toThrow("reason=checkout-expired&plan=" + plan);
      expect(commands()).toEqual(["claim_hone_signup", "expire_hone_checkout"]);
      expect(hooks.rpc.mock.calls[1][1]).toEqual({ p_attempt: attempt().id, p_user: user.id, p_session: "cs_bound", p_generation: null });
      expect(stripe.calls.createCheckoutSession).toHaveLength(0);
    }
  });

  it.each([60, 3600])("whose subscription is live, unpaid or still processing stays closed, %is after it began", async (age) => {
    const stripe = setup(age, false);
    await expect(submit()).rejects.toThrow("reason=confirming-payment");
    expect(commands()).toEqual(["claim_hone_signup"]);
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("the second of two presses is told the same, not that a payment is being confirmed", async () => {
    setup(3600, true, false);
    await expect(submit()).rejects.toThrow("reason=checkout-expired");
  });

  it("stays closed when Stripe does not answer", async () => {
    const stripe = setup(3600, true);
    Object.assign(stripe, { findAttemptSession: vi.fn().mockRejectedValue(new Error("away")) });
    await expect(submit()).rejects.toThrow("reason=checkout-unavailable");
    expect(commands()).toEqual(["claim_hone_signup"]);
  });
});

it("refuses an unverified account before reserving a purchase or opening Checkout", async () => {
  hooks.user.mockResolvedValue({
    data: { user: { ...user, email_confirmed_at: null } },
  });
  await expect(submit()).rejects.toThrow("redirect /login");
  expect(hooks.rpc).not.toHaveBeenCalled();
  expect(hooks.billing).not.toHaveBeenCalled();
});

it("measures the session's expiry from the retry, not from the claim (Stripe's 30 minute minimum)", async () => {
  const now = Math.floor(Date.now() / 1000);
  const a = { ...attempt(), created: now - 120 }; // the retry arrives two minutes after the claim
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockResolvedValueOnce({ data: a }).mockResolvedValueOnce({ data: 2 }).mockResolvedValueOnce({ data: true });
  await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
  const { expiresAt } = stripe.calls.createCheckoutSession[0];
  expect(expiresAt).toBeGreaterThanOrEqual(now + 30 * 60 + 60);
  expect(expiresAt).toBeGreaterThan(a.created + 31 * 60);
});

it("reuses an unbound session Stripe still has open instead of opening a second one", async () => {
  const now = Math.floor(Date.now() / 1000);
  const stripe = fakeBilling({ prior: { id: "cs_prior", status: "open", url: checkoutUrl, expires_at: now + 20 * 60 } });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockResolvedValueOnce({ data: { ...attempt(), created: now - 600 } }).mockResolvedValueOnce({ data: true });
  await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  expect(hooks.rpc.mock.calls[1]).toEqual(["bind_hone_checkout", expect.objectContaining({ p_session: "cs_prior" })]);
});

it("two overlapping submissions open ONE Stripe session: the loser gets no generation and is sent to confirming", async () => {
  // The database hands the generation out atomically: the first claim gets 1, a claim while that one is live gets null.
  let handed = 0;
  const bound: string[] = [];
  hooks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "claim_hone_signup") return { data: attempt() };
    if (fn === "claim_hone_checkout_generation") return { data: ++handed === 1 ? 1 : null };
    if (fn === "bind_hone_checkout") { bound.push(String(args.p_session)); return { data: bound.length === 1 }; }
    return { data: null };
  });
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  const outcomes = await Promise.all([submit(), submit()].map((p) => p.then(() => "returned", (e: Error) => e.message)));
  expect(stripe.calls.createCheckoutSession).toHaveLength(1);
  expect(stripe.calls.createCheckoutSession[0]).toMatchObject({ generation: 1 });
  expect(outcomes.filter((o) => o === "redirect " + checkoutUrl)).toHaveLength(1);
  expect(outcomes.filter((o) => String(o).includes("confirming-payment"))).toHaveLength(1);
});

it("a Stripe request is keyed by the claimed generation, never by a clock value two requests can share", async () => {
  const src = (await import("node:fs")).readFileSync("lib/subscriptions/billing-client.ts", "utf8");
  expect(src).toMatch(/hone-signup-" \+ params\.attemptId \+ "-" \+ \(params\.generation \?\? params\.expiresAt\)/);
  const action = (await import("node:fs")).readFileSync("app/(auth)/no-access/checkout-action.ts", "utf8");
  // the generation is claimed before the session is created
  expect(action.indexOf("claim_hone_checkout_generation")).toBeGreaterThan(-1);
  expect(action.indexOf("claim_hone_checkout_generation")).toBeLessThan(action.indexOf("createSubscriptionCheckout({"));
});

// Codex P2 (checkout-action.ts): a request that took the two-minute lease and then failed left the owner's immediate retry with no
// generation and no session. The lease is now handed back on every failure after the claim, and only then.
const released = () => hooks.rpc.mock.calls.filter((c) => c[0] === "release_hone_checkout_generation");
function leaseRpc(extra: Record<string, unknown> = {}) {
  hooks.rpc.mockImplementation(async (fn: string) => {
    if (fn === "claim_hone_signup") return { data: attempt() };
    if (fn === "claim_hone_checkout_generation") return { data: 1 };
    if (fn in extra) return extra[fn];
    return { data: true };
  });
}

it("hands the lease back when price retrieval fails, so an immediate retry can claim a generation", async () => {
  leaseRpc();
  hooks.billing.mockReturnValue(fakeBilling({ prices: {}, checkoutUrl }));
  await expect(submit()).rejects.toThrow("reason=checkout-unavailable");
  expect(released()).toEqual([["release_hone_checkout_generation", { p_attempt: attempt().id, p_user: user.id, p_generation: 1 }]]);
});

it("hands the lease back when Stripe refuses to create the session", async () => {
  leaseRpc();
  hooks.billing.mockReturnValue(fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, createError: new Error("stripe down") }));
  await expect(submit()).rejects.toThrow("reason=checkout-unavailable");
  expect(released()).toHaveLength(1);
  expect(released()[0][1]).toMatchObject({ p_generation: 1 });
});

it("hands the lease back when binding the created session fails", async () => {
  leaseRpc({ bind_hone_checkout: { error: { message: "db" } } });
  hooks.billing.mockReturnValue(fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl }));
  await expect(submit()).rejects.toThrow("reason=checkout-unavailable");
  expect(released()).toHaveLength(1);
});

it("keeps the lease when the session was created and bound, and when this request never held it", async () => {
  leaseRpc();
  hooks.billing.mockReturnValue(fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl }));
  await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
  expect(released()).toHaveLength(0);
  hooks.rpc.mockReset();
  hooks.rpc.mockImplementation(async (fn: string) => (fn === "claim_hone_signup" ? { data: attempt() } : fn === "claim_hone_checkout_generation" ? { data: null } : { data: true }));
  hooks.billing.mockReturnValue(fakeBilling({ prices: {}, checkoutUrl }));
  await expect(submit()).rejects.toThrow("confirming-payment");
  expect(released()).toHaveLength(0);
});

// Codex P2 (checkout-action.ts:85): an interrupted create/bind can leave an unbound session at Stripe. When the lookup for it
// fails, that session's state is unknown, so the request must fail closed instead of claiming a generation and opening another.
it("fails closed when the lookup for an unbound earlier session fails, opening no second session", async () => {
  leaseRpc();
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  Object.assign(stripe, { findAttemptSession: vi.fn().mockRejectedValue(new Error("stripe lookup timed out")) });
  hooks.billing.mockReturnValue(stripe);
  await expect(submit()).rejects.toThrow("reason=checkout-unavailable");
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual(["claim_hone_signup"]);
});

// Codex P2 (0387 expire_hone_checkout): just past the 31-minute boundary a submission can find no session while another request
// holds a live generation lease and is creating one. The database refuses that expiry; the action must then send the owner to
// wait on the in-flight request, never report the checkout as expired.
it("a refused expiry (another request holds the generation lease) waits on that request instead of reporting expiry", async () => {
  const a = { ...attempt(), created: Math.floor(Date.now() / 1000) - 31 * 60 - 5 };
  const findAttemptSession = vi.fn().mockResolvedValue(null);
  hooks.billing.mockReturnValue({ findAttemptSession });
  // The other request holds the lease: this one gets no generation, so it neither looks up nor expires.
  hooks.rpc.mockResolvedValueOnce({ data: a }).mockResolvedValueOnce({ data: null });
  await expect(submit()).rejects.toThrow("reason=confirming-payment");
  expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual(["claim_hone_signup", "claim_hone_checkout_generation"]);
  expect(findAttemptSession).not.toHaveBeenCalled();
});

// Codex P2 (checkout-action.ts:94): Stripe created a session but binding was interrupted, and the retry arrives while that unbound
// session has under a minute left. It is too short to hand to the owner, but it can still be paid, so no second payable session may
// be opened beside it: the retry claims no generation, creates nothing, and asks the owner to try again once it has expired.
it.each([1, 30, 60])("opens no second session while an unbound earlier one is still payable with %is left", async (left) => {
  const now = Math.floor(Date.now() / 1000);
  const stripe = fakeBilling({
    prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) },
    checkoutUrl,
    prior: { id: "cs_prior", status: "open", url: checkoutUrl, expires_at: now + left },
  });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockImplementation(async (fn: string) =>
    fn === "claim_hone_signup" ? { data: { ...attempt(), created: now - 600 } } : fn === "claim_hone_checkout_generation" ? { data: 1 } : { data: true });
  await expect(submit()).rejects.toThrow("reason=checkout-unavailable");
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual(["claim_hone_signup"]);
});

it("opens a new session once Stripe reports the unbound earlier one expired", async () => {
  const now = Math.floor(Date.now() / 1000);
  const stripe = fakeBilling({
    prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) },
    checkoutUrl,
    prior: { id: "cs_prior", status: "expired", url: null, expires_at: now - 5 },
  });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockImplementation(async (fn: string) =>
    fn === "claim_hone_signup" ? { data: { ...attempt(), created: now - 600 } } : fn === "claim_hone_checkout_generation" ? { data: 2 } : { data: true });
  await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
  expect(stripe.calls.createCheckoutSession).toHaveLength(1);
  expect(stripe.calls.createCheckoutSession[0]).toMatchObject({ generation: 2 });
});

// Codex P2 (checkout-action.ts:69): a session created by a late retry can still be payable after the attempt passes 31 minutes.
// A submission for the OTHER tier must not be handed that session: it would buy, and provision, a tier the owner did not pick.
it("never hands an older attempt's open session to a submission for the other tier", async () => {
  const now = Math.floor(Date.now() / 1000);
  const stripe = fakeBilling({
    prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }), [STUDIO_PRICE]: price({ id: STUDIO_PRICE, unit_amount: 9900 }) },
    checkoutUrl,
    prior: { id: "cs_prior", status: "open", url: checkoutUrl, expires_at: now + 20 * 60 },
  });
  hooks.billing.mockReturnValue(stripe);
  hooks.rpc.mockImplementation(async (fn: string) =>
    fn === "claim_hone_signup" ? { data: { ...attempt("solo"), created: now - 32 * 60 } } : fn === "claim_hone_checkout_generation" ? { data: 2 } : { data: true });
  await expect(submit("studio")).rejects.toThrow("reason=checkout-open");
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  expect(hooks.rpc.mock.calls.map((c) => c[0])).not.toContain("expire_hone_checkout");
  // The same tier is still handed its own open session.
  await expect(submit("solo")).rejects.toThrow("redirect " + checkoutUrl);
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
});

// A stateful model of ONE attempt row (0387 claim/bind/expire, 0407 release) and of the Stripe sessions carrying its id, so two
// submissions can be interleaved. Every session the model holds is payable until it expires; the invariant under test is that at
// most one is ever open for the attempt, and that the attempt is never expired while one of its sessions can still be paid.
function attemptModel() {
  const nowS = () => Math.floor(Date.now() / 1000);
  const row = { generation: 0, claimedAt: null as number | null, session: null as string | null, url: null as string | null, state: "open" };
  const sessions: { id: string; status: string; url: string; expires_at: number; generation?: number }[] = [];
  const newest = () => (sessions.length ? { ...sessions[sessions.length - 1] } : null);
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    const leased = row.claimedAt !== null && nowS() - row.claimedAt < 120;
    switch (fn) {
      case "claim_hone_checkout_generation":
        if (row.state !== "open" || row.session || leased) return { data: null };
        row.generation += 1;
        row.claimedAt = nowS();
        return { data: row.generation };
      case "release_hone_checkout_generation":
        if (row.state !== "open" || row.session || row.claimedAt === null || args.p_generation !== row.generation) return { data: false };
        row.claimedAt = null;
        return { data: true };
      case "bind_hone_checkout":
        if (row.state !== "open" || (row.session !== null && row.session !== args.p_session)) return { data: false };
        row.session = args.p_session as string;
        row.url = args.p_url as string;
        return { data: true };
      case "expire_hone_checkout":
        // 0387: a live lease blocks expiry unless it is the caller's own generation.
        if (row.state !== "open" || (row.session !== null && row.session !== args.p_session)) return { data: false };
        if (row.session === null && leased && args.p_generation !== row.generation) return { data: false };
        row.state = "expired";
        row.claimedAt = null;
        return { data: true };
      default:
        throw new Error("unexpected rpc " + fn);
    }
  });
  // One Stripe client per request. `staleFirstLookup` holds the request's FIRST lookup answer (taken when it is called) until
  // released, modelling a lookup that returns before another request's session exists. `loseResponse` creates the session at
  // Stripe and then fails, as a dropped connection does.
  function client(opt: { staleFirstLookup?: Promise<void>; duringFirstLookup?: () => Promise<unknown>; loseResponse?: boolean } = {}) {
    let lookups = 0;
    const base = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) } });
    return Object.assign(base, {
      findAttemptSession: vi.fn(async () => {
        const snapshot = newest();
        lookups += 1;
        if (lookups === 1 && opt.staleFirstLookup) await opt.staleFirstLookup;
        if (lookups === 1 && opt.duringFirstLookup) await opt.duringFirstLookup();
        return snapshot as never;
      }),
      createCheckoutSession: vi.fn(async (params: { generation?: number; expiresAt: number }) => {
        const id = "cs_gen_" + params.generation;
        sessions.push({ id, status: "open", url: "https://checkout.stripe.test/c/" + id, expires_at: params.expiresAt, generation: params.generation });
        if (opt.loseResponse) throw new Error("connection reset after Stripe created the session");
        return { id, url: "https://checkout.stripe.test/c/" + id };
      }),
    });
  }
  // The invariant: at most one payable session for the attempt, and none once the attempt is expired.
  function assertOnePaymentPath() {
    const payable = sessions.filter((x) => x.status === "open" && x.expires_at > nowS());
    expect(payable.length).toBeLessThanOrEqual(1);
    if (row.state === "expired") expect(payable).toHaveLength(0);
  }
  return { row, sessions, rpc, client, assertOnePaymentPath };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

async function settle(p: Promise<unknown>) {
  return p.then(() => "returned", (e: Error) => e.message);
}

// Codex P2 (checkout-action.ts:105): request B's lookup goes stale while request A creates a session, loses Stripe's response and
// hands its lease back. B then claims generation 2. It must look again while holding the lease, and find A's session, instead of
// trusting the empty answer it got before the lease and opening a second payable session.
it("a lookup made before the lease cannot authorize a second session: B finds A's lost-response session after claiming", async () => {
  const m = attemptModel();
  const created = Math.floor(Date.now() / 1000) - 60;
  hooks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) =>
    fn === "claim_hone_signup" ? { data: { ...attempt(), created, session: m.row.session, url: m.row.url } } : m.rpc(fn, args));
  const gate = deferred();
  const clientB = m.client({ staleFirstLookup: gate.promise });
  const clientA = m.client({ loseResponse: true });
  hooks.billing.mockReturnValueOnce(clientB).mockReturnValueOnce(clientA);

  const b = settle(submit());
  await vi.waitFor(() => expect(clientB.findAttemptSession).toHaveBeenCalledTimes(1));
  expect(await settle(submit())).toContain("reason=checkout-unavailable");
  expect(m.sessions).toHaveLength(1);
  expect(m.row.claimedAt).toBeNull();
  gate.resolve();
  expect(await b).toBe("redirect https://checkout.stripe.test/c/cs_gen_1");
  expect(clientB.createCheckoutSession).not.toHaveBeenCalled();
  m.assertOnePaymentPath();
  expect(m.row.session).toBe("cs_gen_1");
});

// The same stale lookup on the far side of the 31-minute boundary: request A (which evaluated the attempt just before it turned 31
// minutes old) creates a session, loses Stripe's response and hands its lease back while request B (just after the boundary) is
// looking up. Trusting its empty answer, B would EXPIRE the attempt while A's session can still be paid, and the owner's next
// submission would open a second one under a new attempt. B now holds the lease across its lookup and its expiry, so A cannot
// create anything in between: A is sent to wait, B's lookup is current, and nothing payable survives the expiry.
it("a lost-response session and an expiry past 31 minutes never leave a payable session behind an expired attempt", async () => {
  const m = attemptModel();
  const created = Math.floor(Date.now() / 1000) - 31 * 60 + 2;
  let call = 0;
  hooks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn !== "claim_hone_signup") return m.rpc(fn, args);
    call += 1;
    // B evaluates the attempt after the boundary, A just before it.
    return { data: { ...attempt(), created: call === 1 ? created - 10 : created, session: m.row.session, url: m.row.url } };
  });
  const clientA = m.client({ loseResponse: true });
  let outcomeA = "";
  const clientB = m.client({ duringFirstLookup: async () => (outcomeA = await settle(submit())) });
  hooks.billing.mockReturnValueOnce(clientB).mockReturnValueOnce(clientA);

  const outcomeB = await settle(submit());
  expect(clientB.findAttemptSession).toHaveBeenCalled();
  m.assertOnePaymentPath();
  expect(clientB.createCheckoutSession).not.toHaveBeenCalled();
  // A could not take the lease B held, so it opened nothing and waits; B's current lookup found nothing and expired the attempt.
  expect(outcomeA).toContain("reason=confirming-payment");
  expect(m.sessions).toHaveLength(0);
  expect(outcomeB).toContain("reason=checkout-expired");
  expect(m.row.state).toBe("expired");
});

// After claiming the lease, the fresh lookup decides: a finished payment is confirmed, a session too close to expiry is waited on,
// and a failed lookup fails closed. Each hands the lease back and creates nothing.
it.each([
  ["complete", { id: "cs_prior", status: "complete", url: null, expires_at: 0 }, "reason=confirming-payment"],
  ["open with 30s left", { id: "cs_prior", status: "open", url: checkoutUrl, expires_at: 30 }, "reason=checkout-unavailable"],
  ["lookup failed", new Error("stripe lookup timed out"), "reason=checkout-unavailable"],
] as const)("after the lease, an earlier session that is %s stops the request from opening another", async (_label, later, expected) => {
  const now = Math.floor(Date.now() / 1000);
  hooks.rpc.mockImplementation(async (fn: string) =>
    fn === "claim_hone_signup" ? { data: attempt() } : fn === "claim_hone_checkout_generation" ? { data: 2 } : { data: true });
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  const lookup = vi.fn().mockResolvedValueOnce(null);
  if (later instanceof Error) lookup.mockRejectedValueOnce(later);
  else lookup.mockResolvedValueOnce({ ...later, expires_at: later.expires_at && now + later.expires_at });
  Object.assign(stripe, { findAttemptSession: lookup });
  hooks.billing.mockReturnValue(stripe);
  await expect(submit()).rejects.toThrow(expected);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  expect(released()).toEqual([["release_hone_checkout_generation", { p_attempt: attempt().id, p_user: user.id, p_generation: 2 }]]);
});

// Generation 1 is the attempt's first claim: no earlier request ever held a generation, so no session can carry this attempt yet and
// the happy path makes no second Stripe lookup.
it("the first generation opens its session without a second lookup", async () => {
  leaseRpc();
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  const lookup = vi.fn().mockResolvedValue(null);
  Object.assign(stripe, { findAttemptSession: lookup });
  hooks.billing.mockReturnValue(stripe);
  await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(stripe.calls.createCheckoutSession).toHaveLength(1);
});

// Sam (6 Dec): plan, sign in, Stripe Checkout, THEN studio details in the existing onboarding. The purchase form sends only
// the plan; the attempt carries the account's own name and a starter studio name, both editable in the welcome step.
describe("names come from the account until onboarding", () => {
  const planOnly = (plan = "studio") => {
    const form = new FormData();
    form.set("plan", plan);
    form.set("charge_consent", chargeConsentValue(plan as "solo" | "studio"));
    form.set("consent", POLICY_ACCEPTED);
    form.set("country", "US");
    return beginStudioCheckout(form);
  };
  const claimArgs = () => hooks.rpc.mock.calls.find((c) => c[0] === "claim_hone_signup")?.[1];
  it("uses the account's full name and a starter studio name", async () => {
    hooks.user.mockResolvedValue({ data: { user: { ...user, user_metadata: { full_name: "Twin Owner" } } } });
    await expect(planOnly()).rejects.toThrow(/^redirect /);
    expect(claimArgs()).toMatchObject({ p_plan: "studio", p_owner: "Twin Owner", p_studio: "Twin Owner's studio" });
  });
  it("falls back to the email name, then to plain defaults, within 100 characters", async () => {
    await expect(planOnly("solo")).rejects.toThrow(/^redirect /);
    expect(claimArgs()).toMatchObject({ p_plan: "solo", p_owner: "owner", p_studio: "owner's studio" });
    hooks.rpc.mockReset();
    hooks.user.mockResolvedValue({ data: { user: { ...user, user_metadata: { name: "x".repeat(140) } } } });
    await expect(planOnly()).rejects.toThrow(/^redirect /);
    const args = claimArgs();
    expect(args.p_owner.length).toBeLessThanOrEqual(100);
    expect(args.p_studio.length).toBeLessThanOrEqual(100);
  });
  it("no longer refuses a form without names", async () => {
    await expect(planOnly()).rejects.not.toThrow(/checkout-input/);
  });
});

// Controlled live acceptance: with public signup off, only a listed buyer's VERIFIED session email reaches checkout.
describe("with public signup off and a buyer list", () => {
  beforeEach(() => vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false"));

  it("a listed buyer (any case) reaches real checkout with the chosen country", async () => {
    vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", " OWNER@example.test ,second@example.test");
    const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
    hooks.billing.mockReturnValue(stripe);
    hooks.rpc.mockResolvedValueOnce({ data: attempt() }).mockResolvedValueOnce({ data: 1 }).mockResolvedValueOnce({ data: true });
    await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
    expect(hooks.rpc.mock.calls[0]?.[0]).toBe("claim_hone_signup");
    expect(hooks.rpc.mock.calls[0]?.[1]).toMatchObject({ p_country: "US" });
    expect(stripe.calls.createCheckoutSession).toHaveLength(1);
  });

  it.each([
    ["an unlisted buyer", "second@example.test"],
    ["an empty list", ""],
    ["a malformed list", "owner@example.test,*"],
  ])("%s is sent to /no-access before any signup claim or Stripe call", async (_label, list) => {
    vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", list);
    const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
    hooks.billing.mockReturnValue(stripe);
    await expect(submit()).rejects.toThrow(/^redirect \/no-access$/);
    expect(hooks.rpc).not.toHaveBeenCalled();
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("with only the billing runtime flag on, every buyer is refused before any claim", async () => {
    vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", "");
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
    hooks.billing.mockReturnValue(stripe);
    await expect(submit()).rejects.toThrow(/^redirect \/no-access$/);
    expect(hooks.rpc).not.toHaveBeenCalled();
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("an unconfirmed listed email is refused", async () => {
    vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", user.email);
    hooks.user.mockResolvedValue({ data: { user: { ...user, email_confirmed_at: null } } });
    await expect(submit()).rejects.toThrow(/^redirect \/(login|no-access)$/);
    expect(hooks.rpc).not.toHaveBeenCalled();
  });
});
