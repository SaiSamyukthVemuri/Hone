import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const ANN = "00000000-0000-4000-8000-0000000000a2";
const STUDIO = "studio-1";
type Visit = { studio_id: string; practitioner_id: string; status: string; starts_at: string };
const state = vi.hoisted(() => ({
  visits: [] as unknown[],
  read: "ok" as "ok" | "error" | "no-count",
  rpc: vi.fn(),
}));

const db = vi.hoisted(() => ({
  rpc: state.rpc,
  from(table: string) {
    let rows = table === "appointments" ? (state.visits as Record<string, string>[]) : [];
    const chain = {
      select: () => chain,
      order: () => chain,
      eq: (k: string, v: string) => { rows = rows.filter((r) => r[k] === v); return chain; },
      gt: (k: string, v: string) => { rows = rows.filter((r) => r[k]! > v); return chain; },
      then: (resolve: (v: unknown) => unknown) =>
        resolve(
          table === "appointments" && state.read !== "ok"
            ? { data: null, count: null, error: state.read === "error" ? { code: "XX000" } : null }
            : { data: rows, count: rows.length, error: null },
        ),
    };
    return chain;
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => db }));
vi.mock("@/lib/supabase/queries", () => {
  const me = async () => ({ practitioner: { id: OWNER, role: "owner", display_name: "Olive" }, studio: { id: STUDIO, name: "Studio" } });
  return {
    getCurrentPractitionerWithStudio: me,
    requirePractitionerWithStudio: me,
    getPractitionersForStudio: async () => [
      { id: OWNER, display_name: "Olive", email: "olive@example.test", role: "owner", active: true },
      { id: ANN, display_name: "Ann", email: "ann@example.test", role: "practitioner", active: true },
    ],
  };
});
vi.mock("@/lib/appointments/review-link", () => ({ shouldShowReviewLink: async () => false }));
vi.mock("@/lib/subscriptions/owner-team-seats", () => ({ getOwnerTeamSeats: async () => null }));
vi.mock("@/lib/team-seats/front-desk-rollout", () => ({ readReceptionistInvites: async () => false }));

const { removePractitionerAction } = await import("@/app/(app)/settings/team/actions");
const { default: TeamPage } = await import("@/app/(app)/settings/team/page");

const visit = (over: Partial<Visit> = {}): Visit => ({
  studio_id: STUDIO, practitioner_id: ANN, status: "confirmed", starts_at: "2099-01-01T10:00:00.000Z", ...over,
});
const unrelated = [
  visit({ starts_at: "2020-01-01T10:00:00.000Z" }),
  visit({ status: "cancelled" }),
  visit({ practitioner_id: OWNER }),
  visit({ studio_id: "another-studio" }),
];
const remove = (confirmed?: string) => {
  const fd = new FormData();
  fd.set("id", ANN);
  if (confirmed !== undefined) fd.set("confirmed_upcoming", confirmed);
  return removePractitionerAction(fd);
};
const page = async () => renderToStaticMarkup(await TeamPage());
const REMOVE = 'aria-label="Remove Ann"';

beforeEach(() => {
  state.visits = [...unrelated];
  state.read = "ok";
  state.rpc.mockReset().mockResolvedValue({ data: "ok", error: null });
});

describe("removePractitionerAction", () => {
  it("removes someone whose only visits are past, cancelled, someone else's or another studio's", async () => {
    await remove();
    expect(state.rpc).toHaveBeenCalledExactlyOnceWith("set_practitioner_active_locked", {
      p_studio_id: STUDIO, p_actor_practitioner_id: OWNER, p_target_practitioner_id: ANN, p_active: false,
    });
  });

  it.each(["2", "3"])("removes someone with upcoming visits once the owner confirmed at least that many (%s)", async (confirmed) => {
    state.visits = [...unrelated, visit(), visit()];
    await remove(confirmed);
    expect(state.rpc).toHaveBeenCalledOnce();
  });

  it.each([undefined, "0", "1", "many"])("removes nobody when more visits exist than the owner confirmed (%s)", async (confirmed) => {
    state.visits = [...unrelated, visit(), visit()];
    expect(await remove(confirmed)).toEqual({ ok: false, error: expect.stringContaining("now has 2 upcoming appointments") });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it.each(["error", "no-count"] as const)("refuses when the visits cannot be counted (%s)", async (read) => {
    state.read = read;
    expect(await remove("5")).toEqual({ ok: false, error: expect.stringContaining("couldn't check for upcoming appointments") });
    expect(state.rpc).not.toHaveBeenCalled();
  });
});

describe("Team page", () => {
  it("offers Remove when there are no upcoming visits", async () => {
    const html = await page();
    expect(html).toContain(REMOVE);
    expect(html).not.toContain("team-upcoming-count");
  });

  it("shows the count, a link to the list and what stays booked, and still offers Remove", async () => {
    state.visits = [...unrelated, visit()];
    const html = await page();
    expect(html).toContain("1 upcoming appointment<");
    expect(html).toContain(`href="/calendar/check-practitioner?practitioner=${ANN}"`);
    expect(html).toContain("these stay booked with them until you reassign or cancel them");
    expect(html).toContain(REMOVE);
  });

  it("says the count is unknown instead of offering Remove", async () => {
    state.read = "error";
    const html = await page();
    expect(html).toContain("team-upcoming-unknown");
    expect(html).not.toContain(REMOVE);
  });
});
