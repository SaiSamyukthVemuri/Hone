import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as calendar } from "@/app/api/calendar/change-fingerprint/route";
import { GET as notifications } from "@/app/api/notifications/summary/route";

const h = vi.hoisted(() => ({
  verified: true, stamp: "11111111-1111-4111-8111-111111111111", calls: vi.fn(), domain: vi.fn(),
}));
vi.mock("@/lib/supabase/selected-studio", () => ({ readSelectedStudioId: async () => null }));
vi.mock("@/lib/studio/page-studio-stamp", () => ({ readPageStudioStamp: async () => h.stamp }));
vi.mock("@/lib/calendar/change-probe-read", () => ({ readCalendarFingerprint: async () => { h.domain(); return "ok"; } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: "test-token" } } }),
      getUser: async (token?: string) => {
        h.calls(token);
        return { data: { user: h.verified ? { id: "user" } : null } };
      },
    },
    from(table: string) {
      if (table !== "practitioners") h.domain();
      const q: Record<string, unknown> = {};
      for (const key of ["select", "eq", "is", "order", "limit", "not", "or"]) q[key] = () => q;
      q.then = (resolve: (result: unknown) => void) => resolve({
        error: null, count: 0,
        data: table === "practitioners" ? [{ id: "33333333-3333-4333-8333-333333333333", role: "owner", studio: { id: "11111111-1111-4111-8111-111111111111", timezone: "UTC" } }] : [],
      });
      return q;
    },
  }),
}));

beforeEach(() => {
  h.calls.mockClear();
  h.domain.mockClear();
  h.verified = true;
  h.stamp = "11111111-1111-4111-8111-111111111111";
});

for (const [name, poll] of [
  ["calendar", () => calendar(new NextRequest("http://localhost/api/calendar/change-fingerprint?view=day&anchor=2026-12-26"))],
  ["notifications", notifications],
] as const) {
  it(name + " verifies the token once per poll and rejects a revoked session on the next poll", async () => {
    expect((await poll()).status).toBe(200);
    expect(h.domain).toHaveBeenCalledOnce();
    expect(h.calls.mock.calls).toEqual([["test-token"]]);
    h.verified = false;
    expect((await poll()).status).toBe(401);
    expect(h.domain).toHaveBeenCalledOnce();
    expect(h.calls).toHaveBeenCalledTimes(2);
  });

  it(name + " refuses a stale studio before reading any domain data", async () => {
    h.stamp = "22222222-2222-4222-8222-222222222222";
    expect((await poll()).status).toBe(403);
    expect(h.domain).not.toHaveBeenCalled();
  });
}
