import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-83. A receptionist's own studio_receptionists row stays readable to them while their
// studio is suspended (the self-select policy does not go through is_studio_member), so the
// desk guard drops suspended studios itself, from the 0412 my_suspended_studios() answer.
// The database refuses every desk projection for that studio as well (receptionist_actor_id).

class Redirected extends Error {}
const state: {
  rows: unknown[];
  suspended: { data: unknown; error: unknown };
  selected: string | null;
} = { rows: [], suspended: { data: [], error: null }, selected: null };

vi.mock("server-only", () => ({}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Redirected("404"); },
  redirect: (to: string) => { throw new Redirected(to); },
}));
vi.mock("@/lib/supabase/selected-studio", () => ({ readSelectedStudioId: async () => state.selected }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    rpc: async (fn: string) => (fn === "my_suspended_studios" ? state.suspended : { data: null, error: { code: "unexpected" } }),
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: state.rows, error: null }).then(res);
      return q;
    },
  }),
}));

import { requireReceptionistWithStudio } from "@/lib/desk/guard";

const where = async () => requireReceptionistWithStudio().then((v) => v.studioId, (e: Error) => e.message);
beforeEach(() => {
  state.rows = [];
  state.suspended = { data: [], error: null };
  state.selected = null;
  vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
});

describe("desk guard and suspension", () => {
  it("a receptionist of ONE suspended studio is refused (/no-access, which reads the reason itself)", async () => {
    state.rows = [{ id: "r1", studio_id: "s1", display_name: "Desk" }];
    state.suspended = { data: [{ studio_id: "s1", studio_name: "Studio One" }], error: null };
    expect(await where()).toBe("/no-access");
  });

  it("a receptionist of a suspended AND an active studio reaches the active one, whatever the cookie says", async () => {
    state.rows = [
      { id: "r1", studio_id: "s1", display_name: "Desk" },
      { id: "r2", studio_id: "s2", display_name: "Desk" },
    ];
    state.suspended = { data: [{ studio_id: "s1", studio_name: "Studio One" }], error: null };
    state.selected = "s1";
    expect(await where()).toBe("s2");
  });

  it("before 0412 applies (the function does not exist) nothing is suspended", async () => {
    state.rows = [{ id: "r1", studio_id: "s1", display_name: "Desk" }];
    state.suspended = { data: null, error: { code: "PGRST202" } };
    expect(await where()).toBe("s1");
  });

  it("any other failed suspension read is loud, never access", async () => {
    state.rows = [{ id: "r1", studio_id: "s1", display_name: "Desk" }];
    state.suspended = { data: null, error: { code: "57014" } };
    await expect(requireReceptionistWithStudio()).rejects.toThrow(/suspension/i);
  });
});
