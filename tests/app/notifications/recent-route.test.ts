import { beforeEach, describe, expect, it, vi } from "vitest";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const STAFF = "33333333-3333-4333-8333-333333333333";
let calls: unknown[][] = [];
let user: { id: string } | null;
let role: string;
let result: { data: unknown; error: unknown };
let overdue: unknown;
function query() {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "order", "limit", "not", "or"]) q[m] = (...a: unknown[]) => (calls.push([m, ...a]), q);
  q.then = (resolve: (v: unknown) => unknown) => resolve(result);
  return q;
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user } }) }, from: () => query() }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => {
    if (!user) throw Object.assign(new Error("redirect"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    return ({ studio: { id: STUDIO, timezone: "UTC" }, practitioner: { id: STAFF, role } });
  },
}));
vi.mock("@/lib/notifications/disinfectant-alerts", () => ({ checkOverdueDisinfectantAlerts: async () => overdue }));
import { GET } from "@/app/api/notifications/recent/route";

beforeEach(() => {
  calls = [];
  user = { id: "u" };
  role = "owner";
  result = { data: [], error: null };
  overdue = { status: "ok", alerts: [{ id: "d", contextLabel: "Jar", daysOverdueText: "2 days overdue", href: "/records?record=1" }] };
});

describe("GET /api/notifications/recent", () => {
  it("asks the database for unread rows only, newest first, before any limit, uncached", async () => {
    result.data = [{ id: "a", title: "New", body: "b", created_at: "t2" }];
    const res = await GET();
    expect(res.headers.get("Cache-Control")).toBe("no-store, private");
    expect(await res.json()).toEqual({
      items: [{ id: "a", title: "New", body: "b", created_at: "t2" }],
      alerts: [{ id: "d", text: "Jar: 2 days overdue", href: "/records?record=1" }],
    });
    expect(calls).toContainEqual(["eq", "studio_id", STUDIO]);
    expect(calls).toContainEqual(["is", "read_at", null]);
    expect(calls).toContainEqual(["order", "created_at", { ascending: false }]);
    expect(calls).toContainEqual(["limit", 100]);
  });

  it("an unreadable safety check is said to be unknown, never none", async () => {
    overdue = { status: "unavailable" };
    expect((await (await GET()).json()).alerts).toBeNull();
  });

  it("shows a practitioner only their own and studio-wide notifications, without owner-only events", async () => {
    role = "practitioner";
    await GET();
    expect(calls.some((c) => c[0] === "not" && String(c[3]).includes("card_added"))).toBe(true);
    expect(calls.some((c) => c[0] === "or" && String(c[1]).includes(`practitioner_id.eq.${STAFF}`))).toBe(true);
  });

  it("refuses a signed-out request before any read, and hides a failed read's words", async () => {
    user = null;
    expect((await GET()).status).toBe(401);
    expect(calls).toEqual([]);
    user = { id: "u" };
    result = { data: null, error: { message: "secret db text" } };
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("secret");
  });
});
