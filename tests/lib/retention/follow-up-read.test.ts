import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const h = vi.hoisted(() => ({ gate: false, dismissals: { ok: true, rows: [], capped: false } as unknown, restored: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => { throw new Error("a test passes its own client"); } }));
vi.mock("@/lib/dashboard/dismissals-gate", () => ({ dashboardDismissalsEnabled: () => h.gate }));
vi.mock("@/lib/dashboard/attention-dismissal-store", () => ({
  loadMyDismissals: async () => h.dismissals,
  restoreResolvedDismissals: async (...args: unknown[]) => void h.restored.push(args),
}));
const { loadFollowUps } = await import("@/lib/retention/follow-up-read");

type Row = Record<string, unknown>;
type Call = { table: string; cols: string; filters: unknown[][] };
function fake(tables: Record<string, Row[]>, fail: (c: Call) => { code: string; message: string } | null = () => null) {
  const calls: Call[] = [];
  const db = {
    from: (table: string) => ({
      select: (cols: string) => {
        const call: Call = { table, cols, filters: [] };
        calls.push(call);
        const q: Record<string, unknown> = {};
        for (const m of ["eq", "in", "is", "gt", "gte", "lt", "or", "order", "limit"]) q[m] = (...a: unknown[]) => (call.filters.push([m, ...a]), q);
        q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
          const error = fail(call);
          const matches = (r: Row) => call.filters.every(([m, c, v]) => (m === "eq" ? r[c as string] === v : m === "in" ? (v as unknown[]).includes(r[c as string]) : m === "is" ? (r[c as string] ?? null) === v : m === "gt" ? String(r[c as string]) > String(v) : true));
          const limit = call.filters.find(([m]) => m === "limit")?.[1] as number;
          const data = (tables[table] ?? []).filter(matches).sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1)).slice(0, limit).map((r) => Object.fromEntries(cols.split(",").map((c) => c.trim().split(":")).map(([name, from = name]) => [name, r[from!] ?? null])));
          return Promise.resolve(error ? { data: null, error } : { data, error: null }).then(ok, no);
        };
        return q;
      },
    }),
  };
  return { db: db as unknown as SupabaseClient, calls };
}
const S = "studio-1";
const studio = { id: S, timezone: "America/Toronto" };
const NOW = new Date("2026-12-22T17:00:00Z");
const owner = { role: "owner" };
const visit = (id: string, studioId: string, clientId: string): Row => ({ id, studio_id: studioId, client_id: clientId, starts_at: "2026-12-01T15:00:00Z", status: "completed", service_id: "s1", practitioner_id: null, duration_minutes: 30 });
const seed = (): Record<string, Row[]> => ({
  clients: [
    { id: "c1", studio_id: S, name: "Ada Example", preferred_name: "Addie", archived_at: null, paused_at: null },
    { id: "c2", studio_id: S, name: "Bo Example", archived_at: null, paused_at: "2026-12-01T12:00:00Z" },
    { id: "c3", studio_id: S, name: "Archived Example", archived_at: "2026-12-01T12:00:00Z" },
    { id: "x1", studio_id: "studio-2", name: "Other Studio", archived_at: null },
  ],
  appointments: [visit("a1", S, "c1"), visit("a2", S, "c2"), visit("a3", S, "c3"), visit("ax", "studio-2", "x1")],
  services: [{ id: "s1", studio_id: S, name: "Consultation", modality: "consultation" }],
  treatment_plans: [],
});
const missing = (col: string) => (c: Call) => (c.table === "clients" && c.cols.includes(col) ? { code: "42703", message: `column clients.${col} does not exist` } : null);
beforeEach(() => {
  h.gate = false;
  h.dismissals = { ok: true, rows: [], capped: false };
  h.restored = [];
});

async function granted(db: SupabaseClient) {
  const r = await loadFollowUps(owner, studio, NOW, db);
  if (r.access !== "granted" || !r.ok) throw new Error("expected a view");
  return r.view;
}

describe("who may read, and what is read", () => {
  it("refuses anyone but the owner before any read", async () => {
    const { db, calls } = fake(seed());
    expect(await loadFollowUps({ role: "practitioner" }, studio, NOW, db)).toEqual({ access: "refused" });
    expect(calls).toEqual([]);
  });
  it("scopes every read to the studio, leaves out archived clients and other studios, and uses the preferred name", async () => {
    const { db, calls } = fake(seed());
    const view = await granted(db);
    expect(calls.map((c) => c.table).sort()).toEqual(["appointments", "appointments", "clients", "services", "treatment_plans"]);
    for (const c of calls) expect(c.filters).toContainEqual(["eq", "studio_id", S]);
    expect(view.followUp.map((r) => [r.name, r.reason])).toEqual([["Addie", "consultation"]]);
    expect(view.paused?.map((r) => r.name)).toEqual(["Bo Example"]);
  });
  it("reads past the first thousand clients", async () => {
    const t = seed();
    t.clients = Array.from({ length: 1001 }, (_, i) => ({ id: `k${String(i).padStart(4, "0")}`, studio_id: S, name: `N${i}`, archived_at: null }));
    t.appointments = [visit("a1", S, "k1000")];
    expect((await granted(fake(t).db)).followUp.map((r) => r.clientId)).toEqual(["k1000"]);
  });
});

describe("cancelled visits", () => {
  const gone = (id: string, clientId: string, over: Row = {}): Row => ({ ...visit(id, S, clientId), starts_at: "2026-12-10T15:00:00Z", status: "cancelled", cancelled_at: "2026-12-08T15:00:00Z", cancelled_by: "client", cancellation_kind: null, cancellation_reason: null, created_at: "2026-11-20T15:00:00Z", ...over });
  const audit = (appointmentId: string, allowed: unknown, over: Row = {}): Row => ({ appointment_id: appointmentId, studio_id: S, action: "cancelled", "details->follow_up_allowed": allowed, ...over });
  const only = (rows: Row[], audits: Row[] = []): Record<string, Row[]> => ({ ...seed(), appointments: rows, appointment_audit: audits });
  const contact = async (t: Record<string, Row[]>, fail?: Parameters<typeof fake>[1]) => (await granted(fake(t, fail).db)).followUp.map((r) => [r.reason, r.contact]);

  it("a visit the client moved is not a cancellation, in the current form or the older one", async () => {
    for (const moved of [{ cancellation_kind: "rescheduled" }, { cancellation_reason: "Rescheduled via email link" }]) {
      const missed = { ...gone("a2", "c1"), starts_at: "2026-12-17T15:00:00Z", status: "no_show", cancelled_at: null, cancelled_by: null };
      expect(await contact(only([gone("a1", "c1", moved), missed]))).toEqual([]);
    }
  });
  it("carries whether a client who cancelled online agreed to be contacted", async () => {
    expect(await contact(only([gone("a1", "c1")], [audit("a1", true)]))).toEqual([["cancelled", "yes"]]);
    expect(await contact(only([gone("a1", "c1")], [audit("a1", false)]))).toEqual([["cancelled", "no"]]);
  });
  it("an answer that is missing, from another studio, or cannot be read is unknown, never yes or no", async () => {
    expect(await contact(only([gone("a1", "c1")]))).toEqual([["cancelled", "unknown"]]);
    expect(await contact(only([gone("a1", "c1")], [audit("a1", true, { studio_id: "studio-2" })]))).toEqual([["cancelled", "unknown"]]);
    expect(await contact(only([gone("a1", "c1")], [audit("a1", null)]))).toEqual([["cancelled", "unknown"]]);
    expect(await contact(only([gone("a1", "c1")], [audit("a1", true)]), (c) => (c.table === "appointment_audit" ? { code: "XX000", message: "x" } : null))).toEqual([["cancelled", "unknown"]]);
  });
  it("keeps the client's answer when the studio cancels another of their visits afterwards", async () => {
    const later = { ...gone("a2", "c1", { cancelled_by: "owner", cancelled_at: "2026-12-08T18:00:00Z" }), starts_at: "2027-01-25T15:00:00Z" };
    for (const [allowed, answer] of [[false, "no"], [true, "yes"]] as const) {
      expect(await contact(only([gone("a1", "c1"), later], [audit("a1", allowed), audit("a2", null)]))).toEqual([["cancelled", answer]]);
    }
  });
  it("does not look for an answer when the studio cancelled", async () => {
    const { db, calls } = fake(only([gone("a1", "c1", { cancelled_by: "owner" })], [audit("a1", false)]));
    expect((await granted(db)).followUp.map((r) => r.contact)).toEqual([null]);
    expect(calls.map((c) => c.table)).not.toContain("appointment_audit");
  });
  it("reads only the one answer from the cancellation record, not the client's note", async () => {
    const { db, calls } = fake(only([gone("a1", "c1")], [audit("a1", true)]));
    await granted(db);
    expect(calls.find((c) => c.table === "appointment_audit")!.cols).toBe("appointment_id, answer:details->follow_up_allowed");
  });
});

describe("the pause column may not exist yet", () => {
  it("then nobody is paused and there is no Paused list, rather than an empty one", async () => {
    const view = await granted(fake(seed(), missing("paused_at")).db);
    expect(view.paused).toBeNull();
    expect(view.followUp.map((r) => r.clientId).sort()).toEqual(["c1", "c2"]);
  });
  it("still works when the preferred name column is missing too", async () => {
    const view = await granted(fake(seed(), (c) => missing("paused_at")(c) ?? missing("preferred_name")(c)).db);
    expect(view.followUp.map((r) => r.name).sort()).toEqual(["Ada Example", "Bo Example"]);
  });
});

it.each(["clients", "appointments", "services", "treatment_plans"])("a failed %s read shows no list at all, never a partial one", async (table) => {
  const { db } = fake(seed(), (c) => (c.table === table ? { code: "XX000", message: "secret detail" } : null));
  expect(await loadFollowUps(owner, studio, NOW, db)).toEqual({ access: "granted", ok: false, reason: "read_failed" });
});

describe("later and dismiss", () => {
  const stored = (rows: unknown[], capped = false) => ({ ok: true, rows, capped });
  it("is off without the switch, and the store is not used", async () => {
    h.dismissals = stored([{ itemKey: "follow_up:c1", instanceToken: "off.v1c0" }]);
    const view = await granted(fake(seed()).db);
    expect([view.hiding, view.followUp.length, view.hidden.length]).toEqual(["off", 1, 0]);
  });
  it("moves a dismissed client to hidden and clears only used-up entries", async () => {
    h.gate = true;
    const rows = [{ itemKey: "follow_up:c1", instanceToken: "off.v1c0", eventSeq: 1 }, { itemKey: "follow_up:gone", instanceToken: "off.v1c0", eventSeq: 2 }];
    h.dismissals = stored(rows, true);
    const view = await granted(fake(seed()).db);
    expect([view.hiding, view.followUp.length, view.hidden.length, view.hiddenCapped]).toEqual(["on", 0, 1, true]);
    expect(h.restored).toEqual([[S, ["follow_up:gone"], rows]]);
  });
  it("shows everyone and says so when the hidden list cannot be read", async () => {
    h.gate = true;
    h.dismissals = { ok: false };
    const view = await granted(fake(seed()).db);
    expect([view.hiding, view.followUp.length]).toEqual(["unavailable", 1]);
    expect(h.restored).toEqual([]);
  });
});
