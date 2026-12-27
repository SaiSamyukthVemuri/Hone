import { beforeEach, describe, expect, it, vi } from "vitest";

// One rule for "this visit is charted", in the three dashboard readers that ask it: the chart is live and not void, and it
// holds a live area, electrolysis entry or laser entry. The fake answers as PostgREST does: `!inner` drops a parent
// without children, embedded rows arrive with their deleted ones, and `is("deleted_at", null)` filters the table read.
type Child = { created_at: string; deleted_at: string | null };
type Chart = { id: string; appointment_id: string; record_status?: string; deleted_at?: string | null; session_blocks?: Child[]; electrolysis_entries?: Child[]; laser_entries?: Child[] };
const fx = vi.hoisted(() => ({ visits: [] as string[], charts: [] as unknown[] }));
const ENDED = "2026-10-23T16:00:00.000Z";
const NOW = "2026-10-24T18:00:00.000Z";
const client = { id: "c1", name: "Test Client", preferred_name: null, archived_at: null };

vi.mock("@/lib/supabase/queries", () => ({ getSessionBlockAreasByBlockIds: async () => new Map() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      let columns = "";
      const only: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      q.select = (c: string) => ((columns = c), q);
      for (const m of ["eq", "is", "in"]) q[m] = (c: string, v: unknown) => ((only[c] = v), q);
      for (const m of ["gte", "lte", "lt", "order", "limit"]) q[m] = () => q;
      const answer = (): unknown[] => {
        const charts = (fx.charts as Chart[]).filter((s) => s.deleted_at == null);
        if (table === "appointments") {
          if (only.status !== "completed") return [];
          return fx.visits.map((id) => ({ id, client_id: "c1", starts_at: "2026-10-23T15:00:00.000Z", ends_at: ENDED, client }));
        }
        if (table === "session_blocks") {
          return charts.flatMap((s) => (s.session_blocks ?? []).filter((b) => b.deleted_at === null).map((b) => ({ ...b, session_id: s.id })));
        }
        if (table !== "sessions" || !("appointment_id" in only)) return [];
        return charts
          .filter((s) => (only.appointment_id as string[]).includes(s.appointment_id))
          .filter((s) => !columns.includes("session_blocks!inner") || (s.session_blocks ?? []).length > 0)
          .map((s) => ({ started_at: "2026-10-23T15:00:00.000Z", record_status: "draft", deleted_at: null, session_blocks: [], electrolysis_entries: [], laser_entries: [], ...s }));
      };
      q.then = (resolve: (v: unknown) => unknown) => resolve({ data: answer(), error: null });
      return q;
    },
  }),
}));

import { getMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";
import { getPersonalChartedWithin24h } from "@/lib/dashboard/personal-charting";
import { getPracticeDashboardMetrics } from "@/lib/dashboard/practice-metrics";

const child = (hoursAfter: number, deleted = false): Child => {
  const at = new Date(Date.parse(ENDED) + hoursAfter * 3_600_000).toISOString();
  return { created_at: at, deleted_at: deleted ? NOW : null };
};
const chart = (over: Partial<Chart>, id = "s1"): Chart => ({ id, appointment_id: "a1", ...over });

async function answers() {
  const missing = await getMissingRecordsAssistant("studio-1", NOW);
  const own = await getPersonalChartedWithin24h("studio-1", "prac-1", NOW);
  const practice = (await getPracticeDashboardMetrics("studio-1", "America/Toronto", "week", { viewerIsOwner: true })).chartedWithin24h;
  return {
    needsCharting: missing.items.some((i) => i.type === "charting" && i.appointmentId === "a1"),
    own: own.chartedWithin24hCount,
    practice: practice.chartedWithin24hCount,
  };
}
const CHARTED = { needsCharting: false, own: 1, practice: 1 };
const NOT_CHARTED = { needsCharting: true, own: 0, practice: 0 };
const CHARTED_LATE = { needsCharting: false, own: 0, practice: 0 };

beforeEach(() => {
  fx.visits = ["a1"];
  fx.charts = [];
});

describe("a finished visit is charted when one of its charts holds something", () => {
  it.each<[string, Chart[], typeof CHARTED]>([
    ["an area", [chart({ session_blocks: [child(1)] })], CHARTED],
    ["a laser entry and no area", [chart({ laser_entries: [child(1)] })], CHARTED],
    ["an electrolysis entry and no area", [chart({ electrolysis_entries: [child(1)] })], CHARTED],
    ["one filled chart next to an empty one", [chart({}), chart({ laser_entries: [child(1)] }, "s2")], CHARTED],
    ["no chart", [], NOT_CHARTED],
    ["an empty chart", [chart({})], NOT_CHARTED],
    ["only a removed area", [chart({ session_blocks: [child(1, true)] })], NOT_CHARTED],
    ["only a removed laser entry", [chart({ laser_entries: [child(1, true)] })], NOT_CHARTED],
    ["only a void chart", [chart({ record_status: "void", session_blocks: [child(1)] })], NOT_CHARTED],
    ["a laser entry made 30 hours later", [chart({ laser_entries: [child(30)] })], CHARTED_LATE],
    ["a late area after a laser entry in time", [chart({ session_blocks: [child(30)], laser_entries: [child(1)] })], CHARTED],
    ["a removed entry in time and a live one too late", [chart({ laser_entries: [child(1, true), child(30)] })], CHARTED_LATE],
  ])("%s", async (_name, charts, expected) => {
    fx.charts = charts;
    expect(await answers()).toEqual(expected);
  });
});
