import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ calls: [] as unknown[][], result: { data: [] as unknown, error: null as unknown }, boom: false, user: { id: "u" } as { id: string } | null, warn: vi.fn() }));
vi.mock("@/lib/logging/safe-log", () => ({ safeLog: { warn: h.warn } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: h.user } }) },
    from: (table: string) => {
      h.calls.push(["from", table]);
      if (h.boom) throw new Error("synthetic client name");
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "order", "limit", "abortSignal"]) q[m] = (...a: unknown[]) => (h.calls.push([m, ...a]), q);
      q.then = (resolve: (v: unknown) => unknown) => resolve(h.result);
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => {
    if (!h.user) throw Object.assign(new Error("redirect"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    return ({ studio: { id: "studio" }, practitioner: { id: "me", role: "practitioner" } });
  },
}));
import { GET } from "@/app/api/sounds/treating/route";
import { isTreating, type OpenChart } from "@/lib/sounds/treating";

const NOW = Date.parse("2026-12-24T18:00:00Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const visit = (from: number, to: number, status = "confirmed"): OpenChart => ({ created_at: at(from), appointment_id: "a", appointments: { status, starts_at: at(from), ends_at: at(to) } });
const loose = (minutes: number): OpenChart => ({ created_at: at(minutes), appointment_id: null, appointments: null });

beforeEach(() => { h.calls = []; h.result = { data: [], error: null }; h.boom = false; h.user = { id: "u" }; h.warn.mockClear(); });

describe("isTreating", () => {
  it("needs an open chart; nothing else counts", () => expect(isTreating([], NOW)).toBe(false));
  it.each([
    ["during the visit", visit(-20, 40), true],
    ["running late", visit(-90, -29), true],
    ["the chart was forgotten", visit(-120, -31), false],
    ["started a little early", visit(29, 90), true],
    ["prepared the day before", visit(600, 660), false],
    ["the visit was checked out", visit(-20, 40, "completed"), false],
    ["the visit was cancelled", visit(-20, 40, "cancelled"), false],
    ["a visit that cannot be read", { created_at: at(-5), appointment_id: "a", appointments: null }, false],
    ["no visit, just started", loose(-5), true],
    ["no visit, long ago", loose(-91), false],
  ] as const)("%s", (_name, chart, expected) => expect(isTreating([chart as OpenChart], NOW)).toBe(expected));
});

describe("GET /api/sounds/treating", () => {
  it("asks only for this person's own unfinished charts in this studio, and answers one yes or no", async () => {
    h.result = { data: [{ created_at: new Date().toISOString(), appointment_id: null, appointments: null }], error: null };
    const res = await GET();
    expect(res.headers.get("Cache-Control")).toBe("no-store, private");
    expect(await res.json()).toEqual({ treating: true });
    for (const call of [["from", "sessions"], ["eq", "studio_id", "studio"], ["eq", "performed_by_practitioner_id", "me"], ["is", "deleted_at", null], ["is", "chart_completed_at", null]]) expect(h.calls).toContainEqual(call);
  });
  it("a failed read says no and logs no detail", async () => {
    h.result = { data: null, error: { code: "57014", message: "synthetic client name" } };
    expect(await (await GET()).json()).toEqual({ treating: false });
    h.boom = true;
    expect(await (await GET()).json()).toEqual({ treating: false });
    expect(h.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(h.warn.mock.calls)).not.toContain("synthetic client name");
  });
  it("refuses somebody who is not signed in without reading a chart", async () => {
    h.user = null;
    expect((await GET()).status).toBe(401);
    expect(h.calls).toEqual([]);
  });
});
