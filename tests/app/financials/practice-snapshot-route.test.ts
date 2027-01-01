import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "owner", fails: null as unknown, asked: [] as unknown[], load: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async (asked: unknown) => {
    h.asked.push(asked);
    if (h.fails) throw h.fails;
    return { practitioner: { id: "p1", role: h.role, studio_id: "studio-1" }, studio: { id: "studio-1", timezone: "America/Toronto" } };
  },
}));
vi.mock("@/lib/finance/practice-snapshot", () => ({ loadPracticeSnapshot: h.load, practiceSnapshotView: (read: unknown) => ({ view: read }) }));
const { GET } = await import("@/app/(app)/financials/overview/snapshot/route");
const { IdentityRefusalError } = await import("@/lib/supabase/identity-refusal");
const get = (query = "") => GET(new NextRequest("http://localhost/financials/overview/snapshot" + query));

beforeEach(() => {
  Object.assign(h, { role: "owner", fails: null, asked: [] });
  h.load.mockReset().mockResolvedValue({ back: 0 });
});

describe("the snapshot's address", () => {
  it("gives the signed-in owner's own studio, and nothing may keep a copy", async () => {
    const res = await get("?back=2&page_studio=studio-9&studio_id=studio-9&studio=studio-9");
    expect([res.status, res.headers.get("cache-control")]).toEqual([200, "no-store, private"]);
    expect(h.load).toHaveBeenCalledExactlyOnceWith({ id: "studio-1", timezone: "America/Toronto" }, { id: "p1", role: "owner", studio_id: "studio-1" }, 2);
    expect(h.asked).toEqual([{ pageStudioId: "studio-9" }]);
  });
  it.each(["practitioner", "assistant", "admin", "", "OWNER"])("refuses the role %j with no figures and no read", async (role) => {
    h.role = role;
    const res = await get();
    expect([res.status, await res.json()]).toEqual([403, { error: "forbidden" }]);
    expect(h.load).not.toHaveBeenCalled();
  });
  it("refuses a page of a studio the person has left, a signed-out person, and says when identity could not be read", async () => {
    const refusal = (kind?: string) => Object.assign(Object.create(IdentityRefusalError.prototype), { kind });
    const cases: [unknown, number, string][] = [
      [refusal("studio-switched"), 409, "studio_switched"], [refusal(), 403, "forbidden"],
      [Object.assign(new Error("x"), { digest: "NEXT_REDIRECT;replace;/login" }), 403, "forbidden"], [new Error("database down"), 503, "unavailable"],
    ];
    for (const [error, status, code] of cases) {
      h.fails = error;
      const res = await get();
      expect([res.status, await res.json()]).toEqual([status, { error: code }]);
    }
    expect(h.load).not.toHaveBeenCalled();
  });
  it.each(["-1", "61", "1.5", "x", "", "1e1"])("refuses back=%j", async (back) => {
    expect((await get("?back=" + back)).status).toBe(400);
    expect(h.load).not.toHaveBeenCalled();
  });
  it("a failed read is 503 with no detail, and a refusal by the read itself is 403", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    h.load.mockRejectedValue(new Error("relation secret_table"));
    const res = await get();
    expect([res.status, await res.json()]).toEqual([503, { error: "unavailable" }]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret_table");
    log.mockRestore();
    h.load.mockResolvedValue(null);
    expect((await get()).status).toBe(403);
  });
});
