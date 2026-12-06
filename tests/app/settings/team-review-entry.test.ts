import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
describe("behaviour of the real Team page, by role (queries mocked, page and components real)", () => {
  afterEach(() => { vi.resetModules(); vi.doUnmock("@/lib/supabase/queries"); });
  const load = async (role: string, reminder: boolean) => {
    vi.resetModules();
    const getPractitionersForStudio = vi.fn(async () => [{ id: "p-1", display_name: "Solo", email: "solo@example.test", role: "owner", active: true }]);
    const shouldShowReviewLink = vi.fn(async () => reminder);
    vi.doMock("@/lib/supabase/queries", () => ({
      requirePractitionerWithStudio: async () => ({ practitioner: { id: "p-1", role }, studio: { id: "studio-synthetic" } }),
      getPractitionersForStudio,
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: async () => ({
        from: () => {
          const chain: Record<string, unknown> = {};
          const done = { data: [], error: null };
          for (const k of ["select", "eq", "order"]) chain[k] = () => chain;
          chain.then = (resolve: (v: typeof done) => unknown) => resolve(done);
          return chain;
        },
      }),
    }));
    vi.doMock("@/lib/appointments/review-link", () => ({ shouldShowReviewLink }));
    vi.doMock("../../../app/(app)/settings/team/actions", () => ({ removePractitionerAction: vi.fn(), revokeInvitationAction: vi.fn() }));
    const { default: Page } = await import("../../../app/(app)/settings/team/page");
    return { html: renderToStaticMarkup(await Page()), getPractitionersForStudio, shouldShowReviewLink };
  };
  const QUIET = 'data-testid="team-review-assignments-quiet"';
  const REMINDER = 'data-testid="team-review-assignments"';
  it("owner with something to review: the quiet entry is STILL shown, and the reminder appears in addition", async () => {
    const { html } = await load("owner", true);
    expect(html).toContain(QUIET);
    expect(html).toContain(REMINDER);
  });
  for (const role of ["receptionist", "practitioner"]) {
    for (const reminder of [false, true]) {
    }
  }
});
