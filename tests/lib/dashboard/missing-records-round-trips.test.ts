import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  pending: [] as Array<() => void>,
  tables: [] as string[],
  scan: "legacy" as "legacy" | "laser" | "mixed",
  sessionReads: [] as string[],
  appointmentReads: [] as string[],
}));

function rows(table: string, ids: string[]): unknown[] {
  const client = { latest: [{ status: "in_progress", created_at: "2026-10-01T00:00:00.000Z" }], id: "client-1", name: "Client One", preferred_name: null, archived_at: null };
  switch (table) {
    case "sessions":
      if (state.scan === "laser") return ["live", "deleted", "empty", "finished"].map((id) => ({
        session_blocks: [], id, client_id: client.id, client, started_at: "2026-10-20T15:00:00.000Z",
        modality: "laser", chart_completion_tracked: true,
        chart_completed_at: id === "finished" ? "2026-10-20T17:00:00Z" : null,
        aftercare_and_risks_explained_at: "2026-10-20T17:00:00Z",
        laser_entries: id === "empty" ? [] : [{ deleted_at: id === "deleted" ? "2026-10-20T16:00:00Z" : null }],
      }));
      if (state.scan === "mixed") return [{
        session_blocks: [{ probe_lot_number: null }], id: "live", client_id: client.id, client, started_at: "2026-10-20T15:00:00.000Z",
        modality: "laser", laser_entries: [{ deleted_at: null }], aftercare_and_risks_explained_at: null,
      }, {
        session_blocks: [{ probe_lot_number: "lot" }, { probe_lot_number: " " }], id: "sess-1", client_id: "client-2", client: { ...client, latest: [], id: "client-2" },
        started_at: "2026-10-20T15:00:00.000Z", modality: "electrolysis", aftercare_and_risks_explained_at: null,
      }];
      return [{
        session_blocks: [{ probe_lot_number: null }], id: "sess-1", client_id: "client-1", started_at: "2026-10-20T15:00:00.000Z",
        aftercare_and_risks_explained_at: null, appointment_id: "appt-1", client,
      }];
    case "appointments":
      return [{
        charted: [{ id: "sess-1" }], id: "appt-1", client_id: "client-1", starts_at: "2026-10-20T15:00:00.000Z",
        ends_at: "2026-10-20T16:00:00.000Z", status: "completed", client, sessions: [{ id: "sess-1" }],
      }];
    case "session_blocks":
      if (state.scan === "mixed") return [
        { session_id: "live", probe_lot_number: null },
        { session_id: "sess-1", probe_lot_number: "lot" },
        { session_id: "sess-1", probe_lot_number: " " },
      ].filter(block => ids.includes(block.session_id));
      return [{
        id: "block-1", session_id: "sess-1", primary_area: "chin", block_name: null, custom_area_detail: null,
        probe_lot_number: null, created_at: "2026-10-20T15:30:00.000Z",
      }];
    case "client_intake_forms":
      if (!ids.includes(client.id)) return [];
      return [{ client_id: "client-1", status: "in_progress", created_at: "2026-10-01T00:00:00.000Z" }];
    default:
      return [];
  }
}

function fakeClient() {
  return {
    from(table: string) {
      let columns = "";
      let ids: string[] = [];
      const proxy: unknown = new Proxy({}, {
        get(_t, prop) {
          if (prop === "then") {
            return (resolve: (v: unknown) => unknown) => {
              state.tables.push(table);
              if (table === "sessions") state.sessionReads.push(columns);
              if (table === "appointments") state.appointmentReads.push(columns);
              state.pending.push(() => resolve({ data: rows(table, ids), error: null }));
            };
          }
          if (prop === "select") return (fields: string) => {
            columns = fields;
            return proxy;
          };
          if (prop === "in") return (column: string, values: string[]) => {
            if (column === "session_id" || column === "client_id") ids = values;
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
  state.scan = "legacy";
  state.sessionReads = [];
  state.appointmentReads = [];
});

describe("dashboard loader round trips", () => {
  it("loads follow-ups in one database wave", async () => {
    const waves = await countWaves(getMissingRecordsAssistant("studio-1", "2026-10-24T12:00:00.000Z"));
    expect(state.tables.sort()).toEqual(
      ["appointments", "appointments", "sessions"],
    );
    expect(state.sessionReads[0]).toContain("session_blocks(probe_lot_number)");
    expect(waves).toBe(1);
  });

  it("practice metrics charts its completed visits alongside the procedure records, not after them", async () => {
    const waves = await countWaves(getPracticeDashboardMetrics("studio-1", "America/Toronto", "week", { viewerIsOwner: true }));
    expect(state.tables.filter((t) => t === "session_blocks")).toHaveLength(2);
    expect(waves).toBe(3);
  });
});

it("reminds only for active unfinished laser entries without requiring a probe or another read", async () => {
  state.scan = "laser";
  const scan = getMissingRecordsAssistant("studio-1", "2026-10-24T12:00:00.000Z");
  expect(await countWaves(scan)).toBe(1);
  expect(state.tables.sort()).toEqual(["appointments", "appointments", "sessions"]);
  expect(state.appointmentReads.some(fields => fields.includes("session_blocks!inner(session_id)"))).toBe(true);
  const items = (await scan).items;
  expect(items.some(i => i.id === "intake:client-1")).toBe(true);
  expect(items.filter(i => i.type === "chart_open").map(i => i.sessionId)).toEqual(["live"]);
  expect(items.some(i => i.id.startsWith("probe_lot:"))).toBe(false);
  expect(state.sessionReads.some(fields => fields.includes("modality") && fields.includes("laser_entries(deleted_at)"))).toBe(true);
});

it("preserves all IDs for the capped mixed read and checks probe lots only for electrolysis", async () => {
  state.scan = "mixed";
  const scan = getMissingRecordsAssistant("studio-1", "2026-10-24T12:00:00.000Z");
  expect(await countWaves(scan)).toBe(1);
  expect(state.sessionReads[0]).toContain("session_blocks(probe_lot_number)");
  const items = (await scan).items;
  expect(items.filter(i => i.type === "probe_lot").map(i => i.sessionId)).toEqual(["sess-1"]);
  expect(items.map(i => i.id)).toEqual(expect.arrayContaining(["aftercare:live", "aftercare:sess-1", "intake:client-1"]));
});
