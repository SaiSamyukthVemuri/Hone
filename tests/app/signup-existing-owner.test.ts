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

  it("a studio whose plan Hone arranged (no self-serve subscription) points the owner to support instead", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Pilot Studio", role: "owner" }];
    const html = await render({ plan: "studio" });
    expect(html).toContain("hello@hone.care");
    expect(html).not.toMatch(/name="next" value="plan"/);
  });

  it("a subscription that is not active sends the owner to manage it rather than to a tier change", async () => {
    S.memberships = [{ studioId: "s1", studioName: "Twin Solo Studio", role: "owner" }];
    S.billing.s1 = { plan: "solo", status: "past_due" };
    const html = await render({ plan: "studio" });
    expect(html).not.toMatch(/name="next" value="plan"/);
    expect(html).toContain('href="/settings/subscription"');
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
