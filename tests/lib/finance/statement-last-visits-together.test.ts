import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { loadLastVisitDates } = await import("@/lib/finance/statement-directory-read");
const studio = { id: "s1", timezone: "America/Toronto" };
const ids = Array.from({ length: 23 }, (_, i) => `c${i + 1}`);
const day = (id: string) => `2026-11-${id.slice(1).padStart(2, "0")}`;

function recordingClient(failing?: string) {
  const seen = { asked: [] as string[], open: 0, most: 0 };
  const client = {
    from: () => {
      let id = "";
      const q = {
        select: () => q,
        eq: (column: string, value: string) => { if (column === "client_id") id = value; return q; },
        order: () => q,
        limit: async () => {
          seen.asked.push(id);
          seen.open += 1;
          seen.most = Math.max(seen.most, seen.open);
          await new Promise((r) => setTimeout(r, 0));
          seen.open -= 1;
          return id === failing ? { data: null, error: { message: "x" } } : { data: [{ starts_at: `${day(id)}T17:00:00Z` }], error: null };
        },
      };
      return q;
    },
  };
  return { client: client as never, seen };
}

describe("last visit dates for same-name clients", () => {
  it("asks for up to ten clients at a time and keeps each date with its own client", async () => {
    const { client, seen } = recordingClient();
    const r = await loadLastVisitDates({ role: "owner" }, studio, ids, client);
    expect(seen.asked).toEqual(ids);
    expect(seen.most).toBe(10);
    expect(r).toEqual({ access: "granted", ok: true, lastVisit: Object.fromEntries(ids.map((id) => [id, day(id)])) });
  });
  it("one failed read among many gives no dates at all", async () => {
    const { client } = recordingClient("c13");
    expect(await loadLastVisitDates({ role: "owner" }, studio, ids, client)).toEqual({ access: "granted", ok: false });
  });
});
