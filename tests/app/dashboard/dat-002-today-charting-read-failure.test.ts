import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement } from "react";

// A failed read must never present an already charted visit as "needs charting" or "started".
const chartQueries = ["sessions(id,appointment_id,session_blocks(session_id))"];
const paymentSessions = "sessions(id,appointment_id,deleted_at)";

const state = vi.hoisted(() => ({
  failTable: null as string | null,
  appt: null as Record<string, unknown> | null,
  reads: [] as string[],
  blocks: [] as unknown,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
  headers: async () => new Headers(),
  draftMode: async () => ({ isEnabled: false }),
}));

function fakeClient() {
  const rowsFor = (table: string): unknown[] => {
    if (table === "appointments") return state.appt ? [state.appt] : [];
    if (table === "sessions") return [{ id: "sess-1", appointment_id: "appt-1", session_blocks: state.blocks }];
    return [];
  };
  const builder = (table: string) => {
    let columns = "";
    const settle = () => {
      state.reads.push(`${table}(${columns})`);
      return state.failTable === table || (state.failTable === "session_blocks" && columns.includes("session_blocks("))
        ? { data: null, error: { code: "57014", message: "synthetic read failure" }, count: null }
        : { data: rowsFor(table), error: null, count: 0 };
    };
    const proxy: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "select") {
          return (fields = "*") => {
            columns = fields.replaceAll(" ", "");
            return proxy;
          };
        }
        if (prop === "then") {
          return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve().then(settle).then(resolve, reject);
        }
        if (prop === "maybeSingle" || prop === "single") {
          return async () => ({ data: null, error: settle().error });
        }
        return () => proxy;
      },
    });
    return proxy;
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) },
    from: (table: string) => builder(table),
    rpc: (fn: string) => builder(`rpc:${fn}`),
  };
}

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient() }));
vi.mock("@/lib/supabase/admin-server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/admin-server")>()),
  createAdminClient: () => fakeClient(),
}));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/queries")>()),
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: "studio-1", name: "Studio", slug: "studio", timezone: "UTC", practitioner_capacity_enabled: false },
  }),
}));

const { default: DashboardPage } = await import("@/app/(app)/dashboard/page");

function collectProps(node: unknown, out: Array<Record<string, unknown>> = [], seen = new Set<unknown>()) {
  if (!node || typeof node !== "object" || seen.has(node)) return out;
  seen.add(node);
  if (Array.isArray(node)) { for (const n of node) collectProps(n, out, seen); return out; }
  if (isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    out.push(props);
    // The day's visits travel to the list as plain facts, one object for each visit.
    if (Array.isArray(props.rows)) out.push(...(props.rows as Array<Record<string, unknown>>));
    for (const v of Object.values(props)) collectProps(v, out, seen);
    return out;
  }
  for (const v of Object.values(node as Record<string, unknown>)) collectProps(v, out, seen);
  return out;
}

async function chartingFor(who?: "mine" | "everyone") {
  const tree = await DashboardPage({ searchParams: Promise.resolve({ who }) });
  const props = collectProps(tree);
  const linked = props.map((p) => p.linkedSession).filter((v) => v !== undefined);
  const chartReads = state.reads.filter((read) => chartQueries.includes(read));
  return { linked, chartReads };
}

beforeEach(() => {
  state.failTable = null;
  state.reads = [];
  state.blocks = [{ session_id: "sess-1" }];
  const now = new Date();
  state.appt = {
    id: "appt-1", studio_id: "studio-1", client_id: "client-1", practitioner_id: "prac-1",
    starts_at: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 30)).toISOString(),
    ends_at: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 1, 30)).toISOString(),
    status: "completed", notes: null,
    client: { id: "client-1", name: "Client A", allergies: null },
    service: { id: "svc-1", name: "Service", modality: "electrolysis" },
    practitioner: { id: "prac-1", display_name: "Owner", color: null },
  };
});

describe("DAT-002 today's charting status", () => {
  it("control: successful reads show the charted session", async () => {
    const r = await chartingFor();
    expect(r.linked).toContainEqual({ sessionId: "sess-1", hasChartedArea: true });
    expect(r.chartReads).toEqual(chartQueries);
  });

  it.each([
    ["everyone", { status: "cancelled" }],
    ["mine", { practitioner_id: "prac-2", practitioner: { id: "prac-2" } }],
  ] as const)("skips chart reads when no visits are visible on %s", async (who, changes) => {
    state.appt = { ...state.appt, ...changes };
    const r = await chartingFor(who);
    expect(r.linked).toEqual([]);
    expect(state.reads).toContain(paymentSessions);
    expect(r.chartReads).toEqual([]);
  });

  it("keeps the session when no live blocks remain", async () => {
    state.blocks = [];
    expect((await chartingFor()).linked).toContainEqual({ sessionId: "sess-1", hasChartedArea: false });
  });

  it.each([null, undefined, [{ session_id: "another" }]])("refuses incomplete or inconsistent embedded blocks %j", async (blocks) => {
    state.blocks = blocks;
    await expect(chartingFor()).rejects.toThrow(/^Failed to load charting status$/);
  });

  it.each(["sessions", "session_blocks"])(
    "a failed %s read refuses the page instead of presenting the visit as uncharted",
    async (table) => {
      state.failTable = table;
      await expect(chartingFor()).rejects.toThrow(/^Failed to load charting status$/);
    },
  );
});
