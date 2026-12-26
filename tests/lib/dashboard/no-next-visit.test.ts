import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("server-only", () => ({}));
type Call = [string, ...unknown[]];
const db = vi.hoisted(() => ({ rows: [] as unknown[], failing: false, calls: [] as unknown[][], opened: 0, role: "owner" }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    db.opened += 1;
    return {
      from: (table: string) => {
        db.calls.push(["from", table]);
        const rows = table === "practitioners" ? [{ id: "pr-1" }, { id: "pr-2" }] : db.rows;
        let range = [0, 999];
        const chain: unknown = new Proxy({}, {
          get: (_t, name: string) => {
            if (name === "then") return (ok: (v: unknown) => unknown) => ok(db.failing ? { data: null, error: { message: "down" } } : { data: rows.slice(range[0], range[1]! + 1), error: null });
            return (...args: unknown[]) => {
              db.calls.push([name, ...args]);
              if (name === "range") range = args as number[];
              return chain;
            };
          },
        });
        return chain;
      },
    };
  },
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ studio: { id: "studio-1", timezone: "America/Toronto" }, practitioner: { id: "pr-1", role: db.role } }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, prefetch: _p, ...rest }: Record<string, unknown>) => createElement("a", { href: String(href), ...rest }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));

import { loadClientsWithNoNextBooking } from "@/lib/dashboard/no-next-visit";
import NoNextBookingPage from "@/app/(app)/dashboard/no-next-visit/page";

const NOW = "2026-11-19T18:00:00.000Z";
const owner = { role: "owner" };
const client = (n: number, seen: string | null, ahead = false) => ({ id: `c${n}`, name: `Client ${n}`, preferred_name: null, seen: seen ? [{ starts_at: seen }] : [], ahead: ahead ? [{ id: "a" }] : [] });
const called = (name: string, ...args: unknown[]) => (db.calls as Call[]).some((c) => c[0] === name && args.every((a, i) => JSON.stringify(c[i + 1]) === JSON.stringify(a)));
const page = async (params: Record<string, string> = {}) => renderToStaticMarkup((await NoNextBookingPage({ searchParams: Promise.resolve(params) })) as never);

beforeEach(() => {
  db.rows = [client(1, "2026-10-01T15:00:00Z"), client(2, "2026-11-10T15:00:00Z"), client(3, "2026-11-12T15:00:00Z", true), client(4, null)];
  db.failing = false;
  db.calls = [];
  db.opened = 0;
  db.role = "owner";
});

describe("clients seen before with nothing booked", () => {
  it("leaves out clients never seen and clients with a visit ahead, most recent visit first", async () => {
    expect(await loadClientsWithNoNextBooking(owner, "studio-1", NOW)).toEqual([
      { clientId: "c2", name: "Client 2", lastVisit: "2026-11-10T15:00:00Z" },
      { clientId: "c1", name: "Client 1", lastVisit: "2026-10-01T15:00:00Z" },
    ]);
  });

  it("asks for completed visits up to now, confirmed visits after now, and clients who are neither archived nor paused", async () => {
    await loadClientsWithNoNextBooking(owner, "studio-1", NOW);
    expect(called("eq", "studio_id", "studio-1")).toBe(true);
    expect(called("is", "archived_at", null)).toBe(true);
    expect(called("is", "paused_at", null)).toBe(true);
    expect(called("eq", "seen.status", "completed") && called("lte", "seen.starts_at", NOW)).toBe(true);
    expect(called("eq", "ahead.status", "confirmed") && called("gt", "ahead.starts_at", NOW)).toBe(true);
    expect(called("eq", "seen.practitioner_id")).toBe(false);
  });

  it("Mine asks for the owner's own past visits, and a visit ahead with anyone still counts as booked", async () => {
    await loadClientsWithNoNextBooking(owner, "studio-1", NOW, "pr-1");
    expect(called("eq", "seen.practitioner_id", "pr-1")).toBe(true);
    expect(called("eq", "ahead.practitioner_id")).toBe(false);
  });

  it("reads every client, past the first thousand", async () => {
    db.rows = Array.from({ length: 1203 }, (_, i) => client(i + 1, "2026-11-10T15:00:00Z"));
    expect(await loadClientsWithNoNextBooking(owner, "studio-1", NOW)).toHaveLength(1203);
  });

  it("a practitioner is refused before any read, and a failed read is never an empty list", async () => {
    expect(await loadClientsWithNoNextBooking({ role: "practitioner" }, "studio-1", NOW)).toBeNull();
    expect(db.opened).toBe(0);
    db.failing = true;
    await expect(loadClientsWithNoNextBooking(owner, "studio-1", NOW)).rejects.toThrow();
  });

  it("reads no money", async () => {
    await loadClientsWithNoNextBooking(owner, "studio-1", NOW);
    expect(JSON.stringify(db.calls)).not.toMatch(/price|cents|amount|payment|settlement/);
  });
});

describe("the list the tile opens", () => {
  it("lists exactly the clients the tile counts", async () => {
    const count = (await loadClientsWithNoNextBooking(owner, "studio-1", NOW))!.length;
    const html = await page();
    expect(html.match(/<li /g)).toHaveLength(count);
    expect(html).toContain("2 clients seen before with nothing booked.");
    expect(html).toContain('href="/clients/c2"');
    expect(html).toMatch(/Last visit Nov\.? 10, 2026/);
    expect(html).not.toMatch(/\$|Client 3|Client 4/);
  });

  it("pages a long list, keeps Mine, and a page past the end shows the last one", async () => {
    db.rows = Array.from({ length: 31 }, (_, i) => client(i + 1, "2026-11-10T15:00:00Z"));
    expect((await page()).match(/<li /g)).toHaveLength(25);
    const last = await page({ page: "9", who: "mine" });
    expect(last.match(/<li /g)).toHaveLength(6);
    expect(last).toContain("Page 2 of 2");
    expect(last).toContain('href="/dashboard/no-next-visit?who=mine"');
    expect(last).toContain('href="/dashboard?who=mine"');
  });

  it("says when everyone is booked, and when the list could not be read", async () => {
    db.rows = [];
    expect(await page()).toContain("Everyone seen before has a next visit booked.");
    db.failing = true;
    expect(await page()).toContain("Could not load the list.");
  });

  it("a practitioner sees no client and causes no read", async () => {
    db.role = "practitioner";
    expect(await page()).toContain("Only a studio owner can see this list.");
    expect(db.opened).toBe(0);
  });
});
