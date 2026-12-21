import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  pending: [] as Array<() => void>,
  tables: [] as string[],
  laser: false,
  sessionReads: [] as string[],
}));

function rows(table: string): unknown[] {
  const client = { id: "client-1", name: "Client One", preferred_name: null, archived_at: null };
  switch (table) {
    case "sessions":
      if (state.laser) return ["live", "deleted", "empty", "finished"].map((id) => ({
        id, client_id: client.id, client, started_at: "2026-10-20T15:00:00.000Z",
        modality: "laser", chart_completion_tracked: true,
        chart_completed_at: id === "finished" ? "2026-10-20T17:00:00Z" : null,
        aftercare_and_risks_explained_at: "2026-10-20T17:00:00Z",
        laser_entries: id === "empty" ? [] : [{ deleted_at: id === "deleted" ? "2026-10-20T16:00:00Z" : null }],
      }));
      return [{
        id: "sess-1", client_id: "client-1", started_at: "2026-10-20T15:00:00.000Z",
        aftercare_and_risks_explained_at: null, appointment_id: "appt-1", client,
      }];
    case "appointments":
      return [{
        id: "appt-1", client_id: "client-1", starts_at: "2026-10-20T15:00:00.000Z",
        ends_at: "2026-10-20T16:00:00.000Z", status: "completed", client, sessions: [{ id: "sess-1" }],
      }];
    case "session_blocks":
      return [{
        id: "block-1", session_id: "sess-1", primary_area: "chin", block_name: null, custom_area_detail: null,
        probe_lot_number: null, created_at: "2026-10-20T15:30:00.000Z",
      }];
    case "client_intake_forms":
      return [{ client_id: "client-1", status: "in_progress", created_at: "2026-10-01T00:00:00.000Z" }];
    default:
      return [];
  }
}

function fakeClient() {
  return {
    from(table: string) {
      const proxy: unknown = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") {
            return (resolve: (v: unknown) => unknown) => {
              state.tables.push(table);
              state.pending.push(() => resolve({ data: rows(table), error: null }));
            };
          }
          if (table === "sessions" && prop === "select") return (fields: string) => {
            state.sessionReads.push(fields);
            return proxy;
          };
          return () => proxy;
        },
      });
      return proxy;
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient() }));
const { getMissingRecordsAssistant } = await import("@/lib/dashboard/missing-records-assistant");
const { getPracticeDashboardMetrics } = await import("@/lib/dashboard/practice-metrics");

const settle = () => new Promise((r) => setTimeout(r, 0));

async function countWaves(run: Promise<unknown>): Promise<number> {
  let done = false;
  run.then(() => { done = true; }, () => { done = true; });
  await settle();
  let waves = 0;
  while (!done && state.pending.length > 0) {
    const batch = state.pending.splice(0);
    waves += 1;
    for (const release of batch) release();
    await settle();
  }
  await run;
  return waves;
}

beforeEach(() => {
  state.pending = [];
  state.tables = [];
  state.laser = false;
  state.sessionReads = [];
});

describe("dashboard loader round trips", () => {
  it("needs two database waves, not one per read", async () => {
    const waves = await countWaves(getMissingRecordsAssistant("studio-1", "2026-10-24T12:00:00.000Z"));
    expect(state.tables.sort()).toEqual(
      ["appointments", "appointments", "client_intake_forms", "session_blocks", "sessions", "sessions"],
    );
    expect(waves).toBe(2);
  });

  it("practice metrics charts its completed visits alongside the procedure records, not after them", async () => {
    const waves = await countWaves(getPracticeDashboardMetrics("studio-1", "America/Toronto", "week", { viewerIsOwner: true }));
    expect(state.tables.filter((t) => t === "session_blocks")).toHaveLength(2);
    expect(waves).toBe(3);
  });
});

it("reminds only for active unfinished laser entries without requiring a probe or another read", async () => {
  state.laser = true;
  const scan = getMissingRecordsAssistant("studio-1", "2026-10-24T12:00:00.000Z");
  expect(await countWaves(scan)).toBe(2);
  const items = (await scan).items;
  expect(items.filter(i => i.type === "chart_open").map(i => i.sessionId)).toEqual(["live"]);
  expect(items.some(i => i.id.startsWith("probe_lot:"))).toBe(false);
  expect(state.sessionReads.some(fields => fields.includes("modality") && fields.includes("laser_entries(deleted_at)"))).toBe(true);
});
