import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHARGE_CONSENT_LABEL } from "@/lib/subscriptions/charge-consent";
import { COMMERCIAL_AGREEMENT } from "@/lib/subscriptions/policy-consent";

// /no-access with self-serve checkout on (HON-70, Sam's rules of 6 Dec 2026).
//  1. A receptionist always follows their Front Desk journey and is NEVER offered owner signup or payment, whatever the state of their
//     receptionist row (active, ended, refused). A pending receptionist invitation no longer blocks (Sam, 7 Dec, AUD1878-06; see below).
//     A user with no studio still gets the form.
//     The page reads only the signed-in user's own rows: studio_receptionists (self select, 0216) and my_pending_invitation() (0141).
//  2. 0424 binds a first payment to the studio the operator already made for this owner (a pending OWNER invitation). The owner has no
//     membership until they accept it, so the page stops "confirming" and sends them to /accept-invitation.
// Synthetic users and studios only.

class Redirected extends Error {}
type Row = { id: string; user_id: string; active: boolean };
const S = vi.hoisted(() => ({
  rows: [] as Row[],
  invitation: { status: "no_invitation" } as Record<string, unknown>,
  readFails: false,
  paid: false,
  paidAsked: [] as string[],
  closedStudio: null as string | null,
  memberships: [] as { studioId: string; studioName: string; role: string }[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  useRouter: () => ({ refresh: () => {} }),
}));
vi.mock("@/lib/supabase/queries", () => ({ listActiveStudioMemberships: async () => S.memberships }));
vi.mock("@/app/(auth)/no-access/actions", () => ({ signOutFromGate: async () => {}, switchStudioAction: async () => {} }));
vi.mock("@/app/(auth)/no-access/checkout-action", () => ({ beginStudioCheckout: async () => {} }));
vi.mock("@/components/billing/payment-confirmation", () => ({ PaymentConfirmation: () => "PAYMENT-CONFIRMATION-POLLING" }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: { p_email: string }) => {
      if (fn === "closed_studio_of_person") return { data: (args as unknown as { p_user: string }).p_user === "u1" ? S.closedStudio : null, error: null };
      if (fn !== "hone_owner_signup_state") return { data: null, error: { message: `unexpected ${fn}` } };
      S.paidAsked.push(args.p_email);
      return { data: { owned_studios: 1, open_attempt: false, held_attempt: false, paid_attempt: S.paid }, error: null };
    },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "u1", email: "owner-1@example.test", email_confirmed_at: "2026-12-06T00:00:00Z" } } }),
    },
    rpc: async (fn: string) =>
      fn === "my_pending_invitation"
        ? S.readFails
          ? { data: null, error: { message: "x" } }
          : { data: S.invitation, error: null }
        : { data: null, error: { message: `unexpected ${fn}` } },
    from: (table: string) => {
      let rows = table === "studio_receptionists" ? S.rows.filter((r) => r.user_id === "u1") : [];
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          rows = rows.filter((r) => (r as Record<string, unknown>)[c] === v);
          return q;
        },
        limit: async () => (S.readFails ? { data: null, error: { message: "x" } } : { data: rows, error: null }),
      };
      return q;
    },
  }),
}));

import NoAccessPage from "@/app/(auth)/no-access/page";
const textOf = (html: string): string => {
  let previous = "";
  let text = html;
  while (text !== previous) {
    previous = text;
    text = text.replace(/<[^>]*>/g, "");
  }
  return text;
};

const render = async (params: Record<string, string> = {}) =>
  renderToStaticMarkup(await NoAccessPage({ searchParams: Promise.resolve(params) }));
const PURCHASE = /Review your subscription|Continue to Stripe/;
const row = (active: boolean): Row => ({ id: "r1", user_id: "u1", active });

beforeEach(() => {
  S.rows = [];
  S.invitation = { status: "no_invitation" };
  S.readFails = false;
  S.paid = false;
  S.paidAsked = [];
  S.closedStudio = null;
  S.memberships = [];
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("with self-serve checkout on, an active receptionist never sees the paid-signup form", () => {
  it("an active receptionist with the desk on: no form, and the way into the desk", async () => {
    S.rows = [row(true)];
    const html = await render({ plan: "solo" });
    expect(html).not.toMatch(PURCHASE);
    expect(html).toMatch(/href="\/desk"/);
  });

  it("an active receptionist with the desk flag off: no form", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    S.rows = [row(true)];
    const html = await render({ plan: "studio" });
    expect(html).not.toMatch(PURCHASE);
    expect(html).toContain("front desk account");
  });

  it("a former receptionist can buy their own studio without regaining front-desk access", async () => {
    S.rows = [row(false)];
    const html = await render({ plan: "solo" });
    expect(html).toMatch(PURCHASE);
    expect(html).not.toContain('href="/desk"');
  });

  // Sam, 7 Dec (AUD1878-06): a pending invitation does not block a purchase; buying cancels it (0437). Any owner can
  // invite any address, so an invitation alone is not proof of an active receptionist membership.
  it("a pending receptionist invitation: the form, with a note that buying cancels the invitation", async () => {
    S.invitation = { status: "ok", role: "receptionist", studio_name: "Twin Studio" };
    const html = await render({ plan: "solo" });
    expect(html).toMatch(PURCHASE);
    expect(html).toContain("front desk invitation from a studio; buying your own studio cancels it");
  });

  it("several pending invitations, one of which may be a receptionist's: the form, and the signup command decides", async () => {
    S.invitation = { status: "ambiguous" };
    expect(await render({ plan: "solo" })).toMatch(PURCHASE);
  });

  it("a failed read never opens the form", async () => {
    S.readFails = true;
    expect(await render({ plan: "solo" })).not.toMatch(PURCHASE);
  });

  it("a user with no studio, no receptionist row and no invitation still gets the form", async () => {
    const html = await render({ plan: "solo" });
    expect(html).toMatch(/Review your subscription/);
    expect(html).toMatch(/aria-current="step"[^>]*>.*?Review/);
    expect(html).toContain("Continue to Stripe");
    expect(S.paidAsked).toEqual([]);
  });

  // Codex P2 4817689370: the purchase form asks for the current policies exactly as the owner invitation does.
  it("the purchase form has the unchecked, required current-policies box, with the acceptance page's wording and links", async () => {
    const html = await render({ plan: "solo" });
    const form = html.slice(html.lastIndexOf("<form", html.indexOf("Continue to Stripe")), html.indexOf("Continue to Stripe"));
    const box = form.match(/<input[^>]*name="consent"[^>]*>/)?.[0] ?? "";
    expect(box).toMatch(/type="checkbox"/);
    expect(box).toMatch(/required/);
    expect(box).not.toMatch(/checked/);
    expect(textOf(form)).toContain(COMMERCIAL_AGREEMENT.replace("'", "&#x27;"));
    expect(form).toContain('href="/terms"');
    expect(form).toContain('href="/privacy"');
  });

  it.each([["solo", "$49", "Solo", "$99"], ["studio", "$99", "Studio", "$49"]])(
    "the monthly charge has its own unchecked, required box for the chosen plan only (%s)", async (plan, amount, label, other) => {
      const html = await render({ plan });
      const form = html.slice(html.lastIndexOf("<form", html.indexOf("Continue to Stripe")), html.indexOf("Continue to Stripe"));
      const box = form.match(/<input[^>]*name="charge_consent"[^>]*>/)?.[0] ?? "";
      expect(box).toMatch(/type="checkbox"/);
      expect(box).toMatch(/required/);
      expect(box).not.toMatch(/checked/);
      // The summary stands above the two agreements, in the order and the words that are saved with them.
      const words = textOf(form.replace(/<(?:dt|h2|legend)[^>]*>[^<]*(?:<!-- -->[^<]*)*<\/(?:dt|h2|legend)>/g, "").replace(/<\/dd>/g, " "));
      const saved = words.slice(words.indexOf("Today you pay"));
      expect(saved.replace(" ".repeat(2), " ")).toBe(
          `Today you pay ${amount} USD for the first month of the ${label} plan, plus applicable taxes. Stripe shows the taxes and the total before you pay. ` +
          `Your subscription renews one month after you pay and then every month, at ${amount} USD a month plus applicable taxes, until you cancel. ` +
          "You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period. " + COMMERCIAL_AGREEMENT.replace("'", "&#x27;") + CHARGE_CONSENT_LABEL,
      );
      expect(form).toContain(`id="${box.match(/aria-describedby="([^"]+)"/)?.[1]}"`);
      expect(words).not.toContain(other);
    });

  it("asks for no charge before a plan is chosen, and says why a purchase was refused", async () => {
    expect(await render()).not.toContain('name="charge_consent"');
    expect(await render({ plan: "solo", reason: "checkout-charge" })).toContain("Please confirm the monthly charge for your plan.");
  });

  // HON-89 (Sam, 7 Dec): the studio's country is a required choice with no default and no guess from location.
  it("the purchase form asks Canada or United States, required, with neither chosen", async () => {
    const html = await render({ plan: "solo" });
    const form = html.slice(html.lastIndexOf("<form", html.indexOf("Continue to Stripe")), html.indexOf("Continue to Stripe"));
    const radios = form.match(/<input[^>]*name="country"[^>]*>/g) ?? [];
    expect(radios.map((r) => r.match(/value="([^"]*)"/)?.[1])).toEqual(["CA", "US"]);
    for (const r of radios) {
      expect(r).toMatch(/type="radio"/);
      expect(r).toMatch(/required/);
      expect(r).not.toMatch(/checked/);
    }
    const text = form.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Where is your studio?");
    expect(text).not.toContain("Your clients");
    // The plan step names USD on both prices before the owner confirms, for Canadian and US studios alike.
    const plans = html.slice(html.lastIndexOf("<form", html.indexOf("Continue to Stripe")), html.indexOf("Continue to Stripe")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(plans).toContain("Hone Solo");
    expect(plans).toContain("$49 USD/month");
    expect(plans).not.toContain("CAD/month");
  });

  it("a purchase refused for a missing country says why", async () => {
    const html = await render({ plan: "solo", reason: "checkout-country" });
    expect(html).toContain("Choose whether your studio is in Canada or the United States.");
  });

  it("a purchase refused for a missing acceptance says why", async () => {
    const html = await render({ plan: "solo", reason: "checkout-consent" });
    expect(html).toContain("Please confirm that you may subscribe for this business and that you agree to the current Terms of Service.");
  });
});

describe("a payment bound to the studio the operator made first (0424): the page stops waiting", () => {
  it("paid, no membership, a pending OWNER invitation: the studio is ready, go to /accept-invitation", async () => {
    S.invitation = { status: "ok", role: "owner", studio_name: "Twin Operator Studio" };
    S.paid = true;
    const html = await render({ reason: "confirming-payment" });
    expect(html).toContain("Your studio is ready");
    expect(html).toContain("Twin Operator Studio");
    expect(html).toMatch(/href="\/accept-invitation"/);
    expect(html).not.toContain("Confirming your payment");
    expect(html).not.toContain("PAYMENT-CONFIRMATION-POLLING");
    expect(html).not.toMatch(PURCHASE);
    // The service-role read is asked about the signed-in user's own verified email only.
    expect(S.paidAsked).toEqual(["owner-1@example.test"]);
  });

  it("the same without the confirming reason (a later visit): still the ready state, never the form", async () => {
    S.invitation = { status: "ok", role: "owner", studio_name: "Twin Operator Studio" };
    S.paid = true;
    const html = await render();
    expect(html).toContain("Your studio is ready");
    expect(html).not.toMatch(PURCHASE);
  });

  it("an owner invitation but no paid purchase yet: confirming as before", async () => {
    S.invitation = { status: "ok", role: "owner", studio_name: "Twin Operator Studio" };
    const html = await render({ reason: "confirming-payment" });
    expect(html).toContain("Confirming your payment");
    expect(html).toContain("PAYMENT-CONFIRMATION-POLLING");
    expect(html).not.toContain("Your studio is ready");
  });

  it("no owner invitation: confirming as before, and the paid state is not read", async () => {
    S.paid = true;
    const html = await render({ reason: "confirming-payment" });
    expect(html).toContain("Confirming your payment");
    expect(S.paidAsked).toEqual([]);
  });
});

// Sam (6 Dec): an owner who chose a plan (for example, signing in from /signup?plan=studio) is never returned to their
// studio silently: the plan sends them to the explicit choice on /signup. Without a plan, membership still means /dashboard.
describe("an existing owner arriving with a plan", () => {
  const redirectOf = async (params: Record<string, string>) => {
    try {
      await render(params);
    } catch (e) {
      if (e instanceof Redirected) return e.message;
      throw e;
    }
    return null;
  };
  it("goes to the explicit choice with the plan, not to the dashboard", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Solo Studio", role: "owner" }];
    expect(await redirectOf({ plan: "studio" })).toBe("/signup?plan=studio");
    S.memberships.push({ studioId: "s2", studioName: "Twin Other", role: "practitioner" });
    expect(await redirectOf({ plan: "solo" })).toBe("/signup?plan=solo");
  });
  it("keeps today's routing without a plan, or for a member who owns no studio", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Solo Studio", role: "owner" }];
    expect(await redirectOf({})).toBe("/dashboard");
    S.memberships = [{ studioId: "s3", studioName: "Twin Other", role: "practitioner" }];
    expect(await redirectOf({ plan: "studio" })).toBe("/dashboard");
  });
});

// Sam (6 Dec): the purchase step asks only for the plan; the studio details come after payment, in onboarding.
describe("the purchase form", () => {
  it("asks for no names and keeps the plan from the pricing page, with one small way to change it", async () => {
    const html = await render({ plan: "studio" });
    expect(html).toContain("Continue to Stripe");
    expect(html).not.toMatch(/name="owner"|name="studio"/);
    expect(html.match(/<input[^>]*name="plan"[^>]*>/g)).toEqual(['<input type="hidden" name="plan" value="studio"/>']);
    expect(html).toContain("Change plan");
    expect(html).toContain("You add your studio details after you pay.");
  });

  it("offers both plans when the link names none", async () => {
    const plans = (await render()).match(/<input[^>]*name="plan"[^>]*>/g) ?? [];
    expect(plans.map((p) => p.match(/value="([^"]*)"/)?.[1])).toEqual(["solo", "studio"]);
    expect(plans.join()).not.toContain("checked");
  });

  it.each([["CA", "Your clients pay in CAD. Hone bills you in USD."], ["US", "Your clients and your Hone subscription use USD."]])("keeps the country after a refusal and explains it (%s)", async (country, sentence) => {
    const html = await render({ plan: "solo", country, reason: "checkout-close" });
    expect(html).toMatch(new RegExp(`<input[^>]*(?:checked=""[^>]*value="${country}"|value="${country}"[^>]*checked="")`));
    expect(textOf(html)).toContain(sentence);
    expect(html).toContain("so we opened no new one");
  });

  it("says each thing once", async () => {
    const html = await render({ plan: "solo", country: "CA" });
    const sentences = textOf(html.replace(/<\/(?:p|dd|dt|h1|h2|span|legend|li)>/g, "\n")).split(/\n|(?<=\.) /).map((s) => s.trim()).filter((s) => s.length > 12);
    expect(sentences.filter((s, i) => sentences.indexOf(s) !== i)).toEqual([]);
  });

  it("shows step 3 while Stripe confirms the payment, with no form", async () => {
    const html = await render({ plan: "solo", reason: "confirming-payment" });
    expect(html).toMatch(/aria-current="step"[^>]*>.*?Payment/);
    expect(html).toContain("PAYMENT-CONFIRMATION-POLLING");
    expect(html).not.toContain('name="charge_consent"');
  });
});

// Twin, 7 Dec: an account the operator invited as an owner (a pending OWNER invitation, nothing paid) that submits the purchase
// form is refused by claim_hone_signup (state 'ineligible', reason=another-ineligible). The page used to return the same form
// with no message at all. It must say why, and send an invited owner to their invitation instead of leaving them stuck.
describe("a purchase refused because the account may not buy a new studio (reason=another-ineligible)", () => {
  it("an invited owner is told why and sent to accept their invitation", async () => {
    S.invitation = { status: "ok", role: "owner", studio_name: "Twin Operator Studio" };
    const html = await render({ plan: "solo", reason: "another-ineligible" });
    expect(html).toMatch(/<p role="alert"[^>]*>[^<]*invitation to Twin Operator Studio[^<]*<\/p>/);
    expect(html).toMatch(/href="\/accept-invitation"[^>]*>Accept your invitation</);
  });

  it("any other refused account is told it can't start a new studio and whom to contact, with no invitation link", async () => {
    const html = await render({ plan: "solo", reason: "another-ineligible" });
    expect(html).toMatch(/<p role="alert"[^>]*>This account can’t start a new studio\. Email hello@hone\.care\.<\/p>/);
    expect(html).not.toContain('href="/accept-invitation"');
  });
});

// Controlled live acceptance: with public signup off, the signed-in user's own email decides. A listed buyer gets the
// purchase form with the mandatory Canada/United States choice; anyone else gets today's invite-only page, byte for byte.
describe("with public signup off and a buyer list", () => {
  const offToday = async () => {
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false");
    vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", "");
    return render({ plan: "solo" });
  };

  it("a listed buyer (any case) gets the purchase form with the country choice", async () => {
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false");
    vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", "Owner-1@Example.test");
    const html = await render({ plan: "solo" });
    expect(html).toMatch(PURCHASE);
    expect(html).toContain('name="country" value="CA"');
    expect(html).toContain('name="country" value="US"');
  });

  it.each([
    ["an unlisted buyer", "someone-else@example.test"],
    ["a malformed list", "owner-1@example.test,*"],
  ])("%s sees today's invite-only page unchanged", async (_label, list) => {
    const today = await offToday();
    expect(today).toContain("Hone is currently invite-only");
    vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", list);
    expect(await render({ plan: "solo" })).toBe(today);
  });

  it("with only the billing runtime flag on, a buyer sees today's invite-only page unchanged", async () => {
    const today = await offToday();
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    expect(await render({ plan: "solo" })).toBe(today);
  });
});

describe("a studio that Hone closed", () => {
  it("tells its people that access is paused, and offers no purchase", async () => {
    S.closedStudio = "Paused Studio";
    const html = await render({ plan: "solo" });
    expect(html).toContain("This studio is closed for now");
    expect(html).toContain("Hone has paused access to Paused Studio.");
    expect(html).not.toMatch(PURCHASE);
  });
  it("says so also to a former receptionist, before the front desk text", async () => {
    S.rows = [row(false)];
    S.closedStudio = "Paused Studio";
    expect(await render()).toContain("Its records are kept.");
  });
});
