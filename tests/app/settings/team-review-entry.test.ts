import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
const team = readFileSync("app/(app)/settings/team/page.tsx", "utf8");
const review = readFileSync("app/(app)/calendar/check-practitioner/page.tsx", "utf8");
describe("the Settings entry to the assignment review", () => {
  it("is reachable only through the owner-only Team page: non-owners are stopped before anything renders", () => {
    const guard = team.indexOf('if (practitioner.role !== "owner")');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(team.indexOf("team-review-assignments-quiet"));
    expect(team).toMatch(/Only studio owners can manage the team\./);
  });
});
describe("authorization is unchanged (a source pin)", () => {
  it("the review page still resolves the practitioner and answers 404 to everyone but an owner", () => {
    expect(review).toContain("requirePractitionerWithStudio()");
    expect(review).toContain('if (practitioner.role !== "owner") notFound();');
    expect(review.indexOf("requirePractitionerWithStudio()")).toBeLessThan(review.indexOf('if (practitioner.role !== "owner") notFound();'));
  });
});
describe("behaviour of the real Team page, by role (queries mocked, page and components real)", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("@/lib/supabase/queries");
    vi.doUnmock("@/lib/settings/nav-registry");
  });
  const load = async (role: string, reminder: boolean, frontDesk: "available" | "off" | "unknown" = "available", seats: object | null = null) => {
    vi.resetModules();
    const getPractitionersForStudio = vi.fn(async () => [{ id: "p-1", display_name: "Solo", email: "solo@example.test", role: "owner", active: true }]);
    const shouldShowReviewLink = vi.fn(async () => reminder);
    vi.doMock("@/lib/supabase/queries", () => ({
      requirePractitionerWithStudio: async () => ({ practitioner: { id: "p-1", role }, studio: { id: "studio-synthetic" } }),
      getPractitionersForStudio,
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: async () => ({
        rpc: async () => ({ data: null, error: null }),
        from: () => {
          const chain: Record<string, unknown> = {};
          const done = { data: [], error: null };
          for (const k of ["select", "eq", "order"]) chain[k] = () => chain;
          chain.then = (resolve: (v: typeof done) => unknown) => resolve(done);
          return chain;
        },
      }),
    }));
    // The Team page also queries both roles' Settings links. Keep the
    // real access computation, supply the two studio-scoped query results.
    const getSettingsNavigation = vi.fn(async (role: string) => ({
      items: role === "owner" ? [{ id: "team", group: "studio", label: "Team" }] : [],
    }));
    vi.doMock("@/lib/settings/nav-registry", () => ({ getSettingsNavigation }));
    vi.doMock("@/lib/appointments/review-link", () => ({ shouldShowReviewLink }));
    vi.doMock("@/lib/team-seats/front-desk-rollout", () => ({ readReceptionistInvites: async () => frontDesk }));
    vi.doMock("@/lib/subscriptions/owner-team-seats", () => ({ getOwnerTeamSeats: async () => seats }));
    vi.doMock("../../../app/(app)/settings/team/actions", () => ({ removePractitionerAction: vi.fn(), revokeInvitationAction: vi.fn() }));
    const { default: Page } = await import("../../../app/(app)/settings/team/page");
    const html = renderToStaticMarkup(await Page());
    if (role === "owner") {
      for (const staff of ["owner", "practitioner"]) {
        expect(getSettingsNavigation).toHaveBeenCalledWith(staff, { id: "studio-synthetic" });
      }
    } else expect(getSettingsNavigation).not.toHaveBeenCalled();
    return { html, getPractitionersForStudio, shouldShowReviewLink };
  };
  const QUIET = 'data-testid="team-review-assignments-quiet"';
  const REMINDER = 'data-testid="team-review-assignments"';
  const links = (html: string) => html.match(/href="\/calendar\/check-practitioner"/g)?.length ?? 0;
  it("owner with something to review: one link, the reminder that says why", async () => {
    const { html } = await load("owner", true);
    expect(html).toContain(REMINDER);
    expect(links(html)).toBe(1);
  });
  it("owner with nothing to review: one link, the quiet entry", async () => {
    const { html } = await load("owner", false);
    expect(html).toContain(QUIET);
    expect(links(html)).toBe(1);
  });
  const INVITE_STEP = "Invite a receptionist above";
  it("front desk off for the studio: the page says so once and gives no step that cannot be done", async () => {
    const { html } = await load("owner", false, "off");
    expect(html).toContain("switched on for this studio yet");
    expect(html).not.toContain(INVITE_STEP);
  });
  it("no receptionist seat in the plan: the page gives no invite step either", async () => {
    const seats = { plan: "solo", practitioner_used: 1, practitioner_limit: 1, receptionist_used: 0, receptionist_limit: 0 };
    const { html } = await load("owner", false, "available", seats);
    expect(html).toContain("Receptionists are not included in Solo.");
    expect(html).not.toContain(INVITE_STEP);
  });
  for (const state of ["available", "unknown"] as const) {
    it(`front desk ${state}: the page says how to invite a receptionist`, async () => {
      expect((await load("owner", false, state)).html).toContain(INVITE_STEP);
    });
  }
  for (const role of ["receptionist", "practitioner"]) {
    for (const reminder of [false, true]) {
      it(`${role} (reminder condition ${reminder}): sees neither link, is told owners only, and nothing about the team is read`, async () => {
        const { html, getPractitionersForStudio, shouldShowReviewLink } = await load(role, reminder);
        expect(html).not.toContain(QUIET);
        expect(html).not.toContain(REMINDER);
        expect(html).not.toContain("/calendar/check-practitioner");
        expect(html).toContain("Only studio owners can manage the team.");
        expect(getPractitionersForStudio).not.toHaveBeenCalled();
        expect(shouldShowReviewLink).not.toHaveBeenCalled();
      });
    }
  }
});
