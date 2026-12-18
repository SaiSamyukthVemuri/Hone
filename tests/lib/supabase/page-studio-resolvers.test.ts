import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-185: every staff resolver refuses a server action stamped for another studio than the session
// selects, before the action body (and so any write) runs.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

class Redirected extends Error {}
const state: {
  selected: string | null;
  arrivedSelection: string | null;
  stamp: string | null;
  action: boolean;
  practitionerRows: unknown[];
  receptionistRows: unknown[];
  tables: string[];
} = { selected: null, arrivedSelection: null, stamp: null, action: true, practitionerRows: [], receptionistRows: [], tables: [] };

vi.mock("server-only", () => ({}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Redirected("404"); },
  redirect: (to: string) => { throw new Redirected(to); },
}));
vi.mock("next/headers", () => ({
  headers: async () => {
    const h = new Headers();
    if (state.stamp !== null) h.set("x-hone-page-studio", state.stamp);
    if (state.action) h.set("next-action", "abc123");
    if (state.arrivedSelection !== null) h.set("cookie", `sb=x; hone_selected_studio=${state.arrivedSelection}`);
    return h;
  },
  cookies: async () => ({ get: (name: string) => (name === "hone_selected_studio" && state.selected !== null ? { value: state.selected } : undefined) }),
}));
vi.mock("@/lib/supabase/selected-studio", () => ({
  SELECTED_STUDIO_COOKIE: "hone_selected_studio",
  readSelectedStudioId: async () => state.selected,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: "t", user: { id: "u1" } } } }),
      getUser: async () => ({ data: { user: { id: "u1" } } }),
    },
    rpc: async () => ({ data: (state.receptionistRows as { studio_id: string }[]).map((row) => row.studio_id), error: null }),
    from: (table: string) => {
      state.tables.push(table);
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.then = (res: (v: unknown) => unknown) =>
        Promise.resolve({ data: table === "studio_receptionists" ? state.receptionistRows : state.practitionerRows, error: null }).then(res);
      return q;
    },
  }),
}));

import { getCurrentPractitionerWithStudio, requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { requireReceptionistWithStudio } from "@/lib/desk/guard";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { resolveWritingIdentity } from "@/lib/supabase/writing-identity";

const practitioner = (studioId: string, name: string) => ({
  id: `p-${studioId}`, user_id: "u1", studio_id: studioId, role: "owner", active: true, studio: { id: studioId, name },
});
const receptionist = (studioId: string) => ({ id: `r-${studioId}`, studio_id: studioId, display_name: "Desk" });

async function refusal(run: () => Promise<unknown>): Promise<IdentityRefusalError | string> {
  try {
    await run();
    return "allowed";
  } catch (error) {
    return error instanceof IdentityRefusalError ? error : String((error as Error).message);
  }
}

beforeEach(() => {
  state.selected = B;
  state.arrivedSelection = B;
  state.stamp = A;
  state.action = true;
  state.practitionerRows = [practitioner(A, "Studio A"), practitioner(B, "Studio B")];
  state.receptionistRows = [receptionist(A), receptionist(B)];
  state.tables = [];
  vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
});

describe("a server action from a tab rendered for studio A, after the session switched to B", () => {
  it("getCurrentPractitionerWithStudio refuses with studio-switched, naming B, and reads only identity", async () => {
    const r = await refusal(() => getCurrentPractitionerWithStudio());
    expect(r).toBeInstanceOf(IdentityRefusalError);
    expect((r as IdentityRefusalError).kind).toBe("studio-switched");
    expect((r as IdentityRefusalError).sessionStudioName).toBe("Studio B");
    expect(state.tables.every((t) => t === "practitioners")).toBe(true);
  });

  it("requirePractitionerWithStudio refuses the same way", async () => {
    const r = await refusal(() => requirePractitionerWithStudio());
    expect((r as IdentityRefusalError).kind).toBe("studio-switched");
  });

  it("requireReceptionistWithStudio refuses the same way", async () => {
    const r = await refusal(() => requireReceptionistWithStudio());
    expect((r as IdentityRefusalError).kind).toBe("studio-switched");
    expect(state.tables).toEqual(["studio_receptionists"]);
  });

  it("resolveWritingIdentity returns the switched message instead of throwing", async () => {
    expect(await resolveWritingIdentity()).toEqual({
      ok: false,
      code: "rejected",
      error: "You switched to Studio B in another tab, so nothing was saved here.",
    });
  });

  it("an explicit page studio (a CSV export link) is compared the same way", async () => {
    state.action = false;
    expect(((await refusal(() => getCurrentPractitionerWithStudio({ pageStudioId: A }))) as IdentityRefusalError).kind).toBe("studio-switched");
    expect(await refusal(() => getCurrentPractitionerWithStudio({ pageStudioId: B }))).toBe("allowed");
    expect(await refusal(() => getCurrentPractitionerWithStudio({ pageStudioId: null }))).toBe("allowed");
  });
});

describe("controls: what is still allowed", () => {
  it("a stamp that matches the session is allowed, and resolves the session's studio", async () => {
    state.stamp = B;
    expect((await getCurrentPractitionerWithStudio()).studio.id).toBe(B);
    expect((await requireReceptionistWithStudio()).studioId).toBe(B);
  });

  it("no stamp (JavaScript off) is allowed", async () => {
    state.stamp = null;
    expect(await refusal(() => getCurrentPractitionerWithStudio())).toBe("allowed");
    expect(await refusal(() => requireReceptionistWithStudio())).toBe("allowed");
  });

  it("a request that is not a server action is not checked (Next forwards an action's redirect as a GET with the stamp)", async () => {
    state.action = false;
    expect(await refusal(() => requirePractitionerWithStudio())).toBe("allowed");
  });

  it("an action that switched the studio itself is not stale (the selection changed during this request)", async () => {
    state.arrivedSelection = A;
    expect(await refusal(() => requirePractitionerWithStudio())).toBe("allowed");
  });

  it("the session's studio is always the one resolved: the stamp never chooses it", async () => {
    state.stamp = B;
    state.selected = B;
    expect((await getCurrentPractitionerWithStudio({ pageStudioId: B })).studio.id).toBe(B);
  });
});
