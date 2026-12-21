import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #1878 (Codex P2 4818914158): the Welcome to Hone email names ONE studio. Its link must open THAT studio, not whichever
// studio the owner's browser has selected. GET /open-studio?studio=<id> selects the studio only for its active owner
// (read under RLS, the same check as the signup choice's openOwnedStudio) and then shows the Dashboard. Anyone else lands on
// the Dashboard with the selection unchanged. Synthetic ids only.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const S = vi.hoisted(() => ({
  user: { id: "u1" } as { id: string } | null,
  ownerRows: [] as { studio_id: string; role: string }[],
  readError: false,
  pending: null as { status: string } | null,
  pendingError: false,
  selected: [] as string[],
  reads: 0,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/supabase/selected-studio", () => ({
  setSelectedStudioId: async (id: string) => {
    S.selected.push(id);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: S.user } }) },
    rpc: async (fn: string) =>
      S.pendingError ? { data: null, error: { message: "unavailable" } } : { data: fn === "my_pending_invitation" ? S.pending : null, error: null },
    from: (table: string) => {
      const f: Record<string, unknown> = {};
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          f[c] = v;
          return q;
        },
        maybeSingle: async () => {
          S.reads += 1;
          if (S.readError) return { data: null, error: { message: "unavailable" } };
          if (table !== "practitioners" || f.user_id !== S.user?.id || f.active !== true) return { data: null, error: null };
          const row = S.ownerRows.find((r) => r.studio_id === f.studio_id && r.role === f.role);
          return { data: row ? { id: "p1" } : null, error: null };
        },
      };
      return q;
    },
  }),
}));

const { GET } = await import("@/app/(auth)/open-studio/route");
const open = async (query: string) => {
  try {
    await GET(new Request("https://twin.example.test/open-studio" + query));
  } catch (e) {
    const m = /^REDIRECT:(.*)$/.exec((e as Error).message);
    if (m) return m[1];
    throw e;
  }
  return null;
};

beforeEach(() => {
  S.user = { id: "u1" };
  S.ownerRows = [];
  S.readError = false;
  S.pending = null;
  S.pendingError = false;
  S.selected = ["seed"];
  S.selected.length = 0;
  S.reads = 0;
});

describe("GET /open-studio", () => {
  it("an owner of A and B, with A selected, follows B's welcome link and lands on B", async () => {
    S.ownerRows = [{ studio_id: A, role: "owner" }, { studio_id: B, role: "owner" }];
    S.selected.push(A);
    expect(await open("?studio=" + B)).toBe("/dashboard");
    expect(S.selected.at(-1)).toBe(B);
  });

  // #1878 (Codex P2 4819147929): a subscription email names its studio too, and opens THAT studio's subscription page.
  // `next` is an allowlist of exactly one page; the redirect is the allowlist's own constant, never the visitor's text.
  it("an owner of A and B, with A selected, follows B's billing email and lands on B's subscription page", async () => {
    S.ownerRows = [{ studio_id: A, role: "owner" }, { studio_id: B, role: "owner" }];
    S.selected.push(A);
    expect(await open(`?studio=${B}&next=/settings/subscription`)).toBe("/settings/subscription");
    expect(S.selected.at(-1)).toBe(B);
  });

  it.each([
    "/settings/subscription/x",
    "/settings/subscriptions",
    "//evil.example",
    "https://evil.example/settings/subscription",
    "/settings/waitlist",
    "/dashboard?x=1",
    "",
  ])("a bad next %j is dropped: the owner still opens B, on the Dashboard", async (next) => {
    S.ownerRows = [{ studio_id: B, role: "owner" }];
    expect(await open(`?studio=${B}&next=${encodeURIComponent(next)}`)).toBe("/dashboard");
    expect(S.selected).toEqual([B]);
  });

  it("a repeated next counts only its first value, and only as the allowlist's own page", async () => {
    S.ownerRows = [{ studio_id: B, role: "owner" }];
    expect(await open(`?studio=${B}&next=//evil.example&next=/settings/subscription`)).toBe("/dashboard");
    expect(await open(`?studio=${B}&next=/settings/subscription&next=//evil.example`)).toBe("/settings/subscription");
  });

  it("next takes effect only for the owner: a non-owner, a pending owner and a signed-out visitor get the default", async () => {
    S.ownerRows = [{ studio_id: A, role: "owner" }];
    S.selected.push(A);
    expect(await open(`?studio=${B}&next=/settings/subscription`)).toBe("/dashboard");
    S.pending = { status: "ok" };
    expect(await open(`?studio=${B}&next=/settings/subscription`)).toBe("/accept-invitation?studio=" + B);
    S.user = null;
    expect(await open(`?studio=${B}&next=/settings/subscription`)).toBe("/login");
    expect(S.selected).toEqual([A]);
  });

  it("a non-owner is refused: the Dashboard, with the selection unchanged", async () => {
    S.ownerRows = [{ studio_id: A, role: "owner" }, { studio_id: B, role: "practitioner" }];
    S.selected.push(A);
    expect(await open("?studio=" + B)).toBe("/dashboard");
    expect(S.selected).toEqual([A]);
  });

  it("an unknown or malformed id selects nothing, and a malformed one is never even looked up", async () => {
    S.ownerRows = [{ studio_id: A, role: "owner" }];
    expect(await open("?studio=33333333-3333-4333-8333-333333333333")).toBe("/dashboard");
    expect(S.reads).toBe(1);
    for (const q of ["", "?studio=", "?studio=not-a-uuid", "?studio=" + A + "x", "?studio=" + encodeURIComponent("https://evil.example")]) {
      expect(await open(q), q).toBe("/dashboard");
    }
    expect(S.reads).toBe(1);
    expect(S.selected).toEqual([]);
  });

  it("a failed ownership read is not ownership", async () => {
    S.ownerRows = [{ studio_id: B, role: "owner" }];
    S.readError = true;
    expect(await open("?studio=" + B)).toBe("/dashboard");
    expect(S.selected).toEqual([]);
  });

  it("an owner who has not accepted yet is sent to the acceptance page, carrying the studio for afterwards", async () => {
    S.pending = { status: "ok" };
    expect(await open("?studio=" + B)).toBe("/accept-invitation?studio=" + B);
    expect(S.selected).toEqual([]);
  });

  it("a failed invitation read is not an invitation: the Dashboard, nothing selected", async () => {
    S.pending = { status: "ok" };
    S.pendingError = true;
    expect(await open("?studio=" + B)).toBe("/dashboard");
    expect(S.selected).toEqual([]);
  });

  it("a signed-out visitor is sent to sign in", async () => {
    S.user = null;
    expect(await open("?studio=" + B)).toBe("/login");
    expect(S.selected).toEqual([]);
  });

  it("is reachable before a studio is chosen: the middleware exempts it from the studio gate, never from sign-in", () => {
    const mw = readFileSync(path.resolve(__dirname, "../../../lib/supabase/middleware.ts"), "utf8");
    expect(mw).toMatch(/pathname !== "\/open-studio"/);
    expect(mw).not.toMatch(/pathname\.startsWith\("\/open-studio/);
  });
});
