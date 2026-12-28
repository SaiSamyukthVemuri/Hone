import { describe, expect, it } from "vitest";
import { getIntakesAwaitingReview } from "@/lib/dashboard/intakes-awaiting-review";

function studio(size: number, failId?: string) {
  const clients = Array.from({ length: size }, (_, index) => ({ id: String(index), name: "Test " + index }));
  const pending: Array<() => void> = [];
  const reads: number[][] = [];
  const from = (table: string) => {
    let ids: string[] = [];
    let range: [number, number] = [0, 999];
    const query = {
      select: () => query,
      order: () => query,
      eq: () => query,
      is: () => query,
      in: (_: string, values: string[]) => { ids = values; return query; },
      range: (start: number, end: number) => { range = [start, end]; return query; },
      then(resolve: (v: unknown) => void) {
        if (table === "clients") return resolve({ data: clients.filter(c => ids.includes(c.id)), error: null });
        if (!ids.length) return resolve({ data: clients.map(client => ({ client_id: client.id, client })), error: null });
        reads.push([Number(ids[0]), ids.length, ...range]);
        pending.push(() => {
          if (failId && ids.includes(failId)) return resolve({ data: null, error: { code: "57014" } });
          const rows = ids.map(client_id => ({
            client_id, status: client_id === "101" ? "in_progress" : "submitted", created_at: "2026-11-15T12:00:00Z",
          }));
          resolve({ data: rows.slice(range[0], range[1] + 1), error: null });
        });
      },
    };
    return query;
  };
  return {
    reads,
    async run() {
      const result = getIntakesAwaitingReview({ from } as never, "studio");
      const waves: number[] = [];
      for (let i = 0; i < 10; i++) {
        for (let j = 0; j < 12; j++) await Promise.resolve();
        if (!pending.length) break;
        waves.push(pending.length);
        for (const release of pending.splice(0).reverse()) release();
      }
      return { items: await result, waves };
    },
  };
}

describe("dashboard intake status reads", () => {
  it("runs two disjoint chunks together and keeps the newest form decision when the second finishes first", async () => {
    const fixture = studio(450);
    const { items, waves } = await fixture.run();
    expect(items).toHaveLength(449);
    expect(items.some(item => item.clientId === "101")).toBe(false);
    expect(items.find(item => item.clientId === "429")?.clientName).toBe("Test 429");
    expect(fixture.reads.map(([start, size]) => [start, size])).toEqual([[0, 100], [100, 100], [200, 100], [300, 100], [400, 50]]);
    expect(waves).toEqual([2, 2, 1]);
  });

  it("starts no further chunks after a failed pair and returns no partial count", async () => {
    const fixture = studio(450, "101");
    await expect(fixture.run()).rejects.toThrow("Failed to count intakes awaiting review");
    expect(fixture.reads).toHaveLength(2);
  });

  it("needs only the first newest-first row for a single candidate", async () => {
    const fixture = studio(1);
    const { items } = await fixture.run();
    expect(items[0]?.clientName).toBe("Test 0");
    expect(fixture.reads).toEqual([[0, 1, 0, 0]]);
  });
});
