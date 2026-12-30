import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
const ANN_ID = "00000000-0000-4000-8000-0000000000a2";
const STUDIO_ID = "00000000-0000-4000-8000-0000000000s1";

const ctx = vi.hoisted(() => ({ rpc: [] as Record<string, unknown>[], rpcData: "ok" as unknown, rpcError: null as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

describe("removePractitionerAction: the server refuses while future appointments remain", () => {
  beforeEach(() => {
    vi.resetModules();
    ctx.rpc.length = 0;
    ctx.rpcData = "ok";
    ctx.rpcError = null;
    vi.doMock("@/lib/supabase/queries", () => ({
      getCurrentPractitionerWithStudio: async () => ({
        practitioner: { id: OWNER_ID, role: "owner", active: true, display_name: "Olive", email: null },
        studio: { id: STUDIO_ID, name: "Synthetic Studio" },
      }),
    }));
    vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
    vi.doMock("@/lib/supabase/admin-server", () => ({
      createAdminClient: () => ({
        rpc: async (name: string, args: Record<string, unknown>) => {
          ctx.rpc.push({ name, ...args });
          return { data: ctx.rpcData, error: ctx.rpcError };
        },
      }),
    }));
  });
  afterEach(() => {
    vi.doUnmock("@/lib/supabase/queries");
    vi.doUnmock("@/lib/supabase/server");
    vi.doUnmock("@/lib/supabase/admin-server");
  });
  const run = async () => {
    const { removePractitionerAction } = await import("@/app/(app)/settings/team/actions");
    const f = new FormData();
    f.set("id", ANN_ID);
    return removePractitionerAction(f);
  };

  it("has_future_appointments comes back as a plain refusal the dialog can show, never a thrown error", async () => {
    ctx.rpcData = "has_future_appointments";
    const out = await run();
    expect(out).toEqual({
      ok: false,
      error: "This practitioner still has upcoming appointments. Reassign or cancel them first, then remove them.",
    });
    expect(ctx.rpc).toHaveLength(1);
    expect(ctx.rpc[0]).toMatchObject({ name: "set_practitioner_active_locked", p_target_practitioner_id: ANN_ID, p_active: false });
  });
  it("success is ok", async () => {
    expect(await run()).toEqual({ ok: true });
  });
  it("the other refusals are plain sentences too", async () => {
    ctx.rpcData = "cannot_modify_owner";
    expect(await run()).toEqual({ ok: false, error: "The studio owner cannot be removed." });
    ctx.rpcData = "invalid_practitioner";
    expect(await run()).toEqual({ ok: false, error: "Practitioner not found in this studio." });
    ctx.rpcData = null;
    ctx.rpcError = { code: "XX000" };
    expect(await run()).toEqual({ ok: false, error: "Could not remove the practitioner. Please try again." });
  });
});

describe("Team page: the count of future appointments comes before any removal", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("@/lib/supabase/queries");
    vi.doUnmock("@/lib/supabase/server");
    vi.doUnmock("@/lib/appointments/review-link");
    vi.doUnmock("@/lib/appointments/upcoming-count");
    vi.doUnmock("@/lib/team-seats/front-desk-rollout");
    vi.doUnmock("@/lib/settings/nav-registry");
  });
  const load = async (count: number | null) => {
    vi.resetModules();
    vi.doMock("@/lib/supabase/queries", () => ({
      requirePractitionerWithStudio: async () => ({ practitioner: { id: OWNER_ID, role: "owner" }, studio: { id: STUDIO_ID } }),
      getPractitionersForStudio: async () => [
        { id: OWNER_ID, display_name: "Olive", email: "olive@example.test", role: "owner", active: true },
        { id: ANN_ID, display_name: "Ann", email: "ann@example.test", role: "practitioner", active: true },
      ],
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
    vi.doMock("@/lib/appointments/review-link", () => ({ shouldShowReviewLink: async () => false }));
    vi.doMock("@/lib/team-seats/front-desk-rollout", () => ({ readReceptionistInvites: async () => false }));
    const countUpcomingByPractitioner = vi.fn(async (_s: string, ids: string[]) => new Map(ids.map((id) => [id, count])));
    vi.doMock("@/lib/appointments/upcoming-count", () => ({ countUpcomingByPractitioner }));
    const { default: Page } = await import("../../../app/(app)/settings/team/page");
    const html = renderToStaticMarkup(await Page());
    for (const staff of ["owner", "practitioner"]) {
      expect(getSettingsNavigation).toHaveBeenCalledWith(staff, { id: STUDIO_ID });
    }
    return { html, countUpcomingByPractitioner };
  };

  it("with upcoming appointments: the count and a review link are shown, and Remove is not offered", async () => {
    const { html, countUpcomingByPractitioner } = await load(2);
    expect(countUpcomingByPractitioner).toHaveBeenCalledWith(STUDIO_ID, [ANN_ID]);
    expect(html).toContain('data-testid="team-upcoming-count"');
    expect(html).toContain("2 upcoming appointments");
    expect(html).toContain(`href="/calendar/check-practitioner?practitioner=${ANN_ID}"`);
    expect(html).toContain("Review and reassign");
    expect(html).not.toContain('aria-label="Remove Ann"');
  });
  it("one appointment reads in the singular", async () => {
    const { html } = await load(1);
    expect(html).toContain("1 upcoming appointment<");
  });
  it("with none: Remove is offered and no count is shown", async () => {
    const { html } = await load(0);
    expect(html).toContain('aria-label="Remove Ann"');
    expect(html).not.toContain('data-testid="team-upcoming-count"');
  });
  it("when the count cannot be read: Remove is still offered, because the server refuses anyway", async () => {
    const { html } = await load(null);
    expect(html).toContain('aria-label="Remove Ann"');
    expect(html).not.toContain('data-testid="team-upcoming-count"');
  });
  it("copy has no em dash", async () => {
    const { html } = await load(3);
    expect(html).not.toContain("—");
  });
});

describe("Review page filtered to one practitioner: every upcoming appointment, reassignable in place", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("@/lib/supabase/queries");
    vi.doUnmock("@/lib/supabase/server");
  });
  const future = (days: number) => new Date(Date.now() + days * 864e5).toISOString();
  const load = async (param: string | undefined, appts: Record<string, unknown>[]) => {
    vi.resetModules();
    const filters: unknown[][] = [];
    vi.doMock("@/lib/supabase/queries", () => ({
      requirePractitionerWithStudio: async () => ({ practitioner: { id: OWNER_ID, role: "owner" }, studio: { id: STUDIO_ID } }),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: async () => ({
        from: (table: string) => {
          const chain: Record<string, unknown> = {};
          const data =
            table === "practitioners"
              ? [
                  { id: OWNER_ID, role: "owner", active: true, display_name: "Olive", email: null },
                  { id: ANN_ID, role: "practitioner", active: true, display_name: "Ann", email: null },
                ]
              : appts;
          for (const k of ["select", "order", "range", "limit"]) chain[k] = () => chain;
          for (const k of ["eq", "gt"]) chain[k] = (c: string, v: unknown) => { filters.push([table, k, c, v]); return chain; };
          chain.then = (resolve: (v: unknown) => unknown) => resolve({ data, error: null });
          return chain;
        },
      }),
    }));
    const { default: Page } = await import("../../../app/(app)/calendar/check-practitioner/page");
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve(param ? { practitioner: param } : {}) }));
    return { html, filters };
  };
  const row = (id: string, startsAt: string, sessions: unknown[] = []) => ({
    id, starts_at: startsAt, practitioner_id: ANN_ID, created_by_practitioner_id: ANN_ID,
    client: { name: "Synthetic Client" }, service: { name: "Synthetic Service" }, sessions,
  });

  it("lists the practitioner's future confirmed appointments with a reassign control, scoped to the studio and that person", async () => {
    const { html, filters } = await load(ANN_ID, [row("a-1", future(2)), row("a-2", future(4))]);
    expect(html).toContain('data-testid="removal-review"');
    expect(html).toContain("Ann");
    expect(html.match(/data-testid="removal-review-item"/g)).toHaveLength(2);
    expect(html.match(/data-testid="check-practitioner-select"/g)).toHaveLength(2);
    expect(filters).toContainEqual(["appointments", "eq", "studio_id", STUDIO_ID]);
    expect(filters).toContainEqual(["appointments", "eq", "practitioner_id", ANN_ID]);
    expect(filters).toContainEqual(["appointments", "eq", "status", "confirmed"]);
    expect(filters.some((f) => f[0] === "appointments" && f[1] === "gt" && f[2] === "starts_at")).toBe(true);
  });
  it("the person being removed is not offered as the new practitioner", async () => {
    const { html } = await load(ANN_ID, [row("a-1", future(2))]);
    expect(html).not.toContain(`value="${ANN_ID}"`);
    expect(html).toContain(`value="${OWNER_ID}"`);
  });
  it("an appointment with treatment recorded links to the appointment instead of a reassign control", async () => {
    const { html } = await load(ANN_ID, [row("a-3", future(2), [{ performed_by_practitioner_id: ANN_ID, started_at: future(-1), deleted_at: null }])]);
    expect(html).not.toContain('data-testid="check-practitioner-select"');
    expect(html).toContain('href="/calendar/a-3"');
  });
  it("with nothing left, it says removal can go ahead and links back to the team", async () => {
    const { html } = await load(ANN_ID, []);
    expect(html).toContain('data-testid="removal-review-empty"');
    expect(html).toContain('href="/settings/team#practitioners"');
  });
  it("an unknown or malformed id falls back to the normal review", async () => {
    expect((await load("not-a-uuid", [])).html).not.toContain('data-testid="removal-review"');
    expect((await load("00000000-0000-4000-8000-0000000000ff", [])).html).not.toContain('data-testid="removal-review"');
  });
});
