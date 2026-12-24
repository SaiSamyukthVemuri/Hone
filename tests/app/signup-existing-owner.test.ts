import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Sam (6 Dec): choosing a plan while signed in must never silently send an existing owner back to their studio. The
// owner gets an explicit choice: open the studio they have, or change its plan (the subscription change flow, with the
// chosen plan carried through). Nothing changes until they confirm there. Synthetic users and studios only.

class Redirected extends Error {}
type Membership = { studioId: string; studioName: string; role: "owner" | "practitioner" | "receptionist" };
const S = vi.hoisted(() => ({
  user: { id: "u1", email: "owner-1@example.test" } as { id: string; email: string } | null,
  memberships: [] as Membership[],
  billing: {} as Record<string, { plan: "solo" | "studio"; status: string } | null>,
  selected: [] as string[],
  ownerRows: [] as { studio_id: string; role: string }[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  notFound: () => {
    throw new Redirected("404");
  },
}));
vi.mock("@/lib/supabase/queries", () => ({ listActiveStudioMemberships: async () => S.memberships }));
vi.mock("@/lib/subscriptions/owner-billing", () => ({
  readOwnerBilling: async (studioId: string) => ({ billing: S.billing[studioId] ?? null, error: false }),
}));
vi.mock("@/lib/supabase/selected-studio", () => ({
  setSelectedStudioId: async (id: string) => {
    S.selected.push(id);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: S.user } }) },
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          filters[c] = v;
          return q;
        },
        maybeSingle: async () => {
          if (table !== "practitioners" || filters.user_id !== S.user?.id || filters.active !== true) return { data: null, error: null };
          const row = S.ownerRows.find((r) => r.studio_id === filters.studio_id && r.role === filters.role);
          return { data: row ? { id: "p1" } : null, error: null };
        },
      };
      return q;
    },
  }),
}));

import SignupPage from "@/app/signup/page";
import { openOwnedStudio } from "@/app/signup/existing-actions";

const render = async (params: Record<string, string>) =>
  renderToStaticMarkup(await SignupPage({ searchParams: Promise.resolve(params) }));
const redirectOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof Redirected) return e.message;
    throw e;
  }
  return null;
};
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  S.user = { id: "u1", email: "owner-1@example.test" };
  S.memberships = [];
  S.billing = {};
  S.selected = [];
  S.ownerRows = [];
});
afterEach(() => vi.unstubAllEnvs());

describe("/signup for a signed-in account", () => {
  it("a Solo owner who picks Studio gets an explicit choice, never a silent return to their studio", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Solo Studio", role: "owner" }];
    S.billing.s1 = { plan: "solo", status: "active" };
    const html = await render({ plan: "studio" });
    expect(html).toContain("You already have a Hone studio");
    expect(html.replace(/<!-- -->/g, "")).toContain("You chose the Studio plan, $99 USD/month.");
    expect(html).toContain("Open Twin Solo Studio");
    expect(html).toContain("Change Twin Solo Studio to Studio");
    // Both choices name the studio and carry the selected plan to the action.
    expect(html).toMatch(/name="studio_id" value="s1"/);
    expect(html).toMatch(/name="plan" value="studio"/);
    expect(html).toMatch(/name="next" value="dashboard"/);
    expect(html).toMatch(/name="next" value="plan"/);
  });

  it("an owner already on the chosen plan is told so and is not offered a plan change", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Studio", role: "owner" }];
    S.billing.s1 = { plan: "studio", status: "active" };
    const html = await render({ plan: "studio" });
    expect(html).toContain("Twin Studio is already on the Studio plan.");
    expect(html).not.toMatch(/name="next" value="plan"/);
    expect(html).toContain("Open Twin Studio");
  });

  it("a studio without a subscription can take the plan itself, and its owner reads that nothing is lost", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Pilot Studio", role: "owner" }];
    const html = await render({ plan: "studio" });
    expect(html).toContain("Choose the Studio plan for Twin Pilot Studio");
    expect(html).toContain("Its clients, team and records stay.");
    expect(html).toMatch(/name="next" value="plan"/);
  });

  it("a subscription that is not active sends the owner to manage it rather than to a tier change", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Solo Studio", role: "owner" }];
    S.billing.s1 = { plan: "solo", status: "past_due" };
    const html = await render({ plan: "studio" });
    expect(html).not.toMatch(/name="next" value="plan"/);
    // Managing it goes through the ownership-checked selection for THIS studio, never a bare link that opens whichever
    // studio happens to be selected (#1878, Codex P2 4818792937).
    expect(html).not.toContain('href="/settings/subscription"');
    expect(html).toMatch(/name="studio_id" value="s1"\/><input type="hidden" name="plan" value="studio"\/><input type="hidden" name="next" value="subscription"\/>/);
    expect(html).toContain("Manage Twin Solo Studio’s subscription");
  });

  it("lists every studio the account owns", async () => {
    S.memberships = [
      { studioId: "s1", studioName: "Twin Studio One", role: "owner" },
      { studioId: "s2", studioName: "Twin Studio Two", role: "owner" },
      { studioId: "s3", studioName: "Twin Elsewhere", role: "practitioner" },
    ];
    S.billing.s1 = { plan: "solo", status: "active" };
    S.billing.s2 = { plan: "studio", status: "active" };
    const html = await render({ plan: "studio" });
    expect(html).toContain("Open Twin Studio One");
    expect(html).toContain("Open Twin Studio Two");
    expect(html).not.toContain("Twin Elsewhere");
  });

  it("an account that owns no studio continues to the purchase page with the plan, as before", async () => {
    expect(await redirectOf(render({ plan: "studio" }))).toBe("/no-access?plan=studio");
    S.memberships = [{ studioId: "s3", studioName: "Twin Elsewhere", role: "practitioner" }];
    expect(await redirectOf(render({ plan: "solo" }))).toBe("/no-access?plan=solo");
  });

  it("a returning sign-in goes to the dashboard; a signed-in visit with no plan goes to pricing", async () => {
    expect(await redirectOf(render({ returning: "1" }))).toBe("/dashboard");
    expect(await redirectOf(render({}))).toBe("/pricing");
  });

  it("signed out with no plan shows the form with the plan choice open", async () => {
    S.user = null;
    const html = await render({});
    expect(html).toContain("Start your studio");
    expect(html).toMatch(/type="radio"[^>]*value="solo"/);
    expect(html).toMatch(/type="radio"[^>]*value="studio"/);
  });
});

// Sam (6 Dec, #1878): the third explicit path, creating ANOTHER studio, is intentional only: a confirmation the owner must
// tick, and a request token minted for this rendering of the choice, so a double submit or a return reuses one purchase.
describe("/signup: create another studio", () => {
  // HON-89 (Sam, 7 Dec): the new studio's country is asked every time, with no default; it sets the client currency.
  it("asks Canada or United States for the new studio, required and with neither chosen", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Solo Studio", role: "owner" }];
    const html = await render({ plan: "solo" });
    const another = html.slice(html.indexOf("Create another studio"), html.indexOf("Continue to payment for a new studio"));
    const radios = another.match(/<input[^>]*name="country"[^>]*>/g) ?? [];
    expect(radios.map((r) => r.match(/value="([^"]*)"/)?.[1])).toEqual(["CA", "US"]);
    for (const r of radios) {
      expect(r).toMatch(/type="radio"/);
      expect(r).toMatch(/required/);
      expect(r).not.toMatch(/checked/);
    }
    const text = another.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Where is your studio?");
    expect(text).toContain("Canada Your clients are charged in CAD.");
    expect(text).toContain("United States Your clients are charged in USD.");
  });
  const UUID = /name="request" value="([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})"/;
  it("offers a separate, confirmed path with its own request token and the chosen plan", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Solo Studio", role: "owner" }];
    S.billing.s1 = { plan: "solo", status: "active" };
    const html = await render({ plan: "studio" });
    expect(html).toContain("Create another studio");
    const tick = html.match(/<input[^>]*type="checkbox"[^>]*>/)![0];
    for (const attr of ['name="confirm_another"', 'value="yes"', 'required=""']) expect(tick).toContain(attr);
    expect(html).toContain("I want a separate, additional studio on the Studio plan, with its own subscription.");
    expect(html).toContain("Continue to payment for a new studio");
    expect(html.match(UUID)).not.toBeNull();
    const another = html.slice(html.indexOf("Create another studio"));
    expect(another).toMatch(/name="plan" value="studio"/);
    // A new token per rendering: the same purchase is reused only within one rendering of the choice.
    const again = await render({ plan: "studio" });
    expect(again.match(UUID)![1]).not.toBe(html.match(UUID)![1]);
  });

  it.each([
    ["another-confirm", "Tick the confirmation to create another studio."],
    ["another-ineligible", "This account can’t start another studio. Email hello@hone.care."],
    ["confirming-payment", "We’re confirming your payment. Your new studio appears here once it’s ready; refresh to check."],
    ["checkout-open", "You already have an open checkout for another plan or country. Resume it or try again after it expires."],
    ["checkout-unavailable", "Checkout is temporarily unavailable. Please try again."],
    ["checkout-expired", "Your previous checkout has ended. Choose your plan again."],
    ["checkout-country", "Choose whether your studio is in Canada or the United States."],
  ])("explains the %s return on the choice", async (reason, text) => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Studio", role: "owner" }];
    const html = await render({ plan: "solo", reason });
    expect(html).toContain(text);
  });

  it("an unknown reason shows nothing extra", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Studio", role: "owner" }];
    expect(await render({ plan: "solo", reason: "<script>" })).not.toContain("&lt;script&gt;");
  });
});

describe("openOwnedStudio", () => {
  it("selects an owned studio and opens its dashboard", async () => {
    S.ownerRows = [{ studio_id: "s1", role: "owner" }];
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s1", next: "dashboard", plan: "studio" })))).toBe("/dashboard");
    expect(S.selected).toEqual(["s1"]);
  });

  it("carries the chosen plan into the subscription change flow", async () => {
    S.ownerRows = [{ studio_id: "s1", role: "owner" }];
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s1", next: "plan", plan: "studio" })))).toBe(
      "/settings/subscription?plan=studio",
    );
  });

  it("an owner of A and B, with A selected, who manages B's subscription lands on B's subscription", async () => {
    S.ownerRows = [{ studio_id: "s1", role: "owner" }, { studio_id: "s2", role: "owner" }];
    S.selected = ["s1"];
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s2", next: "subscription", plan: "studio" })))).toBe("/settings/subscription");
    expect(S.selected.at(-1)).toBe("s2");
  });

  it("refuses to manage the subscription of a studio the account does not own, and leaves the selection alone", async () => {
    S.ownerRows = [{ studio_id: "s1", role: "owner" }, { studio_id: "s2", role: "practitioner" }];
    S.selected = ["s1"];
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s2", next: "subscription", plan: "studio" })))).toBe("/signup?plan=studio");
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s9", next: "subscription", plan: "solo" })))).toBe("/signup?plan=solo");
    expect(S.selected).toEqual(["s1"]);
  });

  it("refuses a studio the account does not own, and never sets the selection", async () => {
    S.ownerRows = [{ studio_id: "s1", role: "practitioner" }];
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s1", next: "plan", plan: "studio" })))).toBe("/signup?plan=studio");
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s9", next: "dashboard", plan: "solo" })))).toBe("/signup?plan=solo");
    expect(S.selected).toEqual([]);
  });

  it("ignores an unknown plan or destination", async () => {
    S.ownerRows = [{ studio_id: "s1", role: "owner" }];
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s1", next: "plan", plan: "enterprise" })))).toBe("/dashboard");
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s1", next: "https://evil.example", plan: "solo" })))).toBe("/dashboard");
  });

  it("sends a signed-out request to sign in", async () => {
    S.user = null;
    expect(await redirectOf(openOwnedStudio(form({ studio_id: "s1", next: "dashboard", plan: "solo" })))).toBe("/login");
  });
});
