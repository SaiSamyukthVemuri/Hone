import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("server-only", () => ({}));
import { linkFirstVisitBookings } from "@/lib/portal/first-visit-link";

function admin(result: { data?: unknown; error?: unknown }) {
  const calls: Array<[string, unknown]> = [];
  return {
    calls,
    client: { rpc: async (name: string, args: unknown) => { calls.push([name, args]); return { data: null, error: null, ...result }; } },
  };
}

describe("linkFirstVisitBookings", () => {
  it("asks the database to link only the verified client's own first visits", async () => {
    const a = admin({ data: [{ result: "linked" }, { result: "booking_in_progress" }, { result: "needs_staff" }, { result: "linked" }] });
    const out = await linkFirstVisitBookings(a.client as never, { studioId: "s1", clientId: "c1" });
    expect(a.calls).toEqual([["link_first_visit_to_verified_client", { p_studio_id: "s1", p_client_id: "c1" }]]);
    expect(out).toEqual({ linked: 2, deferred: 1, needsStaff: 1 });
  });

  it("returns null and logs only an error code when the link fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const a = admin({ error: { code: "42501", message: "secret detail synthetic@example.test" } });
    expect(await linkFirstVisitBookings(a.client as never, { studioId: "s1", clientId: "c1" })).toBeNull();
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).toContain("portal_first_visit_link_failed");
    expect(line).not.toContain("synthetic@example.test");
    log.mockRestore();
  });
});

describe("portal sign-in links first visits after the session exists", () => {
  const src = readFileSync("lib/portal/session.ts", "utf8");
  const create = src.slice(src.indexOf("export async function createPortalSession"), src.indexOf("export async function destroyPortalSession"));
  it("links after the full session insert and never lets a failed link block sign-in", () => {
    expect(create.indexOf('.from("client_portal_sessions").insert(')).toBeGreaterThan(-1);
    expect(create.indexOf("linkFirstVisitBookings(admin, params).catch(() => null)"))
      .toBeGreaterThan(create.indexOf('.from("client_portal_sessions").insert('));
  });
  it("is reached only from the verified magic-link and signup-link entry points", () => {
    for (const f of ["app/portal/verify/[token]/actions.ts", "app/portal/signup/[token]/actions.ts"]) {
      expect(readFileSync(f, "utf8")).toContain("createPortalSession(");
    }
    for (const f of ["app/book/[slug]/first-visit-actions.ts", "lib/booking/first-visit-capability.ts"]) {
      expect(readFileSync(f, "utf8")).not.toMatch(/createPortalSession|linkFirstVisitBookings|link_first_visit_to_verified_client/);
    }
  });
});
