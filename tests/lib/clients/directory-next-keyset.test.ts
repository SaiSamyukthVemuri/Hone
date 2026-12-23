import { describe, expect, it } from "vitest";
import { readNextAppointments } from "@/lib/clients/directory-read";

type Row = { id: string; client_id: string; starts_at: string; status: string; studio_id: string };
type Pred = (r: Row) => boolean;

function memoryDb(rows: Row[], onRead: (readIndex: number) => void) {
  let reads = 0;
  const supabase = {
    from() {
      return {
        select() {
          const preds: Pred[] = [];
          const orders: string[] = [];
          const q: Record<string, unknown> = {
            eq: (c: keyof Row, v: string) => (preds.push((r) => r[c] === v), q),
            gt: (c: keyof Row, v: string) => (preds.push((r) => r[c] > v), q),
            in: (c: keyof Row, v: string[]) => (preds.push((r) => v.includes(r[c])), q),
            order: (c: string) => (orders.push(c), q),
            range: async (a: number, b: number) => {
              expect(orders).toEqual(["id"]);
              const out = rows
                .filter((r) => preds.every((p) => p(r)))
                .sort((x, y) => (x.id < y.id ? -1 : 1))
                .slice(a, b + 1)
                .map(({ id, client_id, starts_at }) => ({ id, client_id, starts_at }));
              onRead(reads++);
              return { data: out, error: null };
            },
          };
          return q;
        },
      };
    },
  };
  return supabase as never;
}

const NOW = "2030-01-01T00:00:00.000Z";
function at(minute: number): string {
  return new Date(Date.parse("2030-02-01T00:00:00.000Z") + minute * 60_000).toISOString();
}
function idOf(i: number): string {
  return `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
}

describe("next appointments read pages by immutable id, not by OFFSET or start time (R11)", () => {
  it("a booking cancelled between blocks does not hide a later client's next appointment", async () => {
    const rows: Row[] = Array.from({ length: 1500 }, (_, i) => ({
      id: idOf(i),
      client_id: `c${i}`,
      starts_at: at(i),
      status: "confirmed",
      studio_id: "s",
    }));
    const next = await readNextAppointments(
      memoryDb(rows, (readIndex) => {
        if (readIndex === 0) rows[5].status = "cancelled";
      }),
      "s",
      NOW,
    );
    expect(next).not.toBeNull();
    expect(next!.get("c1000")).toBe(at(1000));
    expect(next!.has("c5")).toBe(true);
    expect(next!.size).toBe(1500);
  });

  it("more than one block of appointments at the same instant is read once each, in id order", async () => {
    const rows: Row[] = Array.from({ length: 2300 }, (_, i) => ({
      id: idOf(i),
      client_id: `c${i}`,
      starts_at: at(0),
      status: "confirmed",
      studio_id: "s",
    }));
    const next = await readNextAppointments(memoryDb(rows, () => undefined), "s", NOW);
    expect(next!.size).toBe(2300);
  });

  it("a booking added between blocks before the cursor does not repeat or drop rows", async () => {
    const rows: Row[] = Array.from({ length: 1200 }, (_, i) => ({
      id: idOf(i + 10),
      client_id: `c${i}`,
      starts_at: at(i + 10),
      status: "confirmed",
      studio_id: "s",
    }));
    const next = await readNextAppointments(
      memoryDb(rows, (readIndex) => {
        if (readIndex === 0) rows.push({ id: idOf(1), client_id: "early", starts_at: at(1), status: "confirmed", studio_id: "s" });
      }),
      "s",
      NOW,
    );
    expect(next!.size).toBe(1200);
    expect(next!.get("c1199")).toBe(at(1209));
  });

  it("the earliest start wins even when a later booking has the lower id", async () => {
    const row = (i: number, minute: number): Row => ({ id: idOf(i), client_id: "c", starts_at: at(minute), status: "confirmed", studio_id: "s" });
    const next = await readNextAppointments(memoryDb([row(1, 90), row(2, 5), row(3, 60)], () => undefined), "s", NOW);
    expect(next!.get("c")).toBe(at(5));
  });

  it("a booking moved to an earlier time between blocks still counts for its client", async () => {
    const rows: Row[] = Array.from({ length: 1500 }, (_, i) => ({
      id: idOf(i),
      client_id: `c${i}`,
      starts_at: at(i + 10),
      status: "confirmed",
      studio_id: "s",
    }));
    const next = await readNextAppointments(
      memoryDb(rows, (readIndex) => {
        if (readIndex === 0) rows[1400].starts_at = at(2);
      }),
      "s",
      NOW,
    );
    expect(next!.get("c1400")).toBe(at(2));
    expect(next!.size).toBe(1500);
  });
});
