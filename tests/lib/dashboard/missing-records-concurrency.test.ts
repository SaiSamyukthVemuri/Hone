import { beforeEach, describe, expect, it, vi } from "vitest";

type Pending = { label: string; release: () => void };
const issued: string[] = [];
const pending: Pending[] = [];
let failLabel: string | null = null;

function labelOf(table: string, columns: string): string {
  if (table === "sessions") return columns.includes("session_blocks!inner") ? "charted" : "session-scan";
  if (table === "appointments") return columns.includes("sessions!inner") ? "unfinished" : "completed";
  if (table === "session_blocks") return "blocks";
  if (table === "client_intake_forms") return "intakes";
  return table;
}

function rowsFor(label: string): unknown[] {
  const client = { id: "c1", name: "Rae T.", archived_at: null };
  switch (label) {
    case "session-scan":
      return [{ id: "s1", client_id: "c1", started_at: "2026-10-20T15:00:00.000Z", aftercare_and_risks_explained_at: null, client }];
    case "completed":
      return [{ id: "a1", client_id: "c1", starts_at: "2026-10-20T15:00:00.000Z", client }];
    default:
      return [];
  }
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      let columns = "";
      const q: Record<string, unknown> = {};
      q.select = (c: string) => { columns = String(c); return q; };
      for (const m of ["eq", "in", "gte", "lte", "lt", "gt", "neq", "is", "not", "order", "limit"]) {
        q[m] = () => q;
      }
      q.then = (resolve: (v: unknown) => unknown) => {
        const label = labelOf(table, columns);
        issued.push(label);
        pending.push({
          label,
          release: () =>
            resolve(
              label === failLabel
                ? { data: null, error: { code: "57014", message: "synthetic" } }
                : { data: rowsFor(label), error: null },
            ),
        });
      };
      return q;
    },
  }),
}));

import { getMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";

const NOW = "2026-10-24T12:00:00.000Z";

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

async function releaseRound(): Promise<string[]> {
  await settle();
  const round = pending.splice(0).map((p) => p.label);
  return round;
}

async function runInRounds(): Promise<{ rounds: string[][]; result: Promise<unknown> }> {
  const result = getMissingRecordsAssistant("studio-1", NOW);
  result.catch(() => {});
  const rounds: string[][] = [];
  for (let i = 0; i < 10; i += 1) {
    await settle();
    if (pending.length === 0) break;
    const batch = pending.splice(0);
    rounds.push(batch.map((p) => p.label).sort());
    for (const p of batch) p.release();
  }
  return { rounds, result };
}

beforeEach(() => {
  issued.length = 0;
  pending.length = 0;
  failLabel = null;
});

describe("HON-109: the dashboard follow-ups read waits on two round trips, not six", () => {
  it("issues the three independent reads together, before any of them returns", async () => {
    const result = getMissingRecordsAssistant("studio-1", NOW);
    result.catch(() => {});
    const inFlight = await releaseRound();
    expect(inFlight.sort()).toEqual(["completed", "session-scan", "unfinished"]);
  });

  it("issues the dependent reads together in the second round: blocks and intakes after the scan, charted after the completed read", async () => {
    const { rounds, result } = await runInRounds();
    expect(rounds).toEqual([
      ["completed", "session-scan", "unfinished"],
      ["blocks", "charted", "intakes"],
    ]);
    await result;
  });

  it("still builds the same items from the reads", async () => {
    const { result } = await runInRounds();
    const out = (await result) as { items: Array<{ type: string; appointmentId?: string | null }> };
    expect(out.items.find((i) => i.type === "charting")?.appointmentId).toBe("a1");
  });

  it.each(["session-scan", "blocks", "intakes", "completed", "charted", "unfinished"])(
    "a failed %s read still fails the whole load with the same message",
    async (label) => {
      failLabel = label;
      const { result } = await runInRounds();
      await expect(result).rejects.toThrow(/^Failed to load missing records$/);
    },
  );
});
