import { beforeEach, describe, expect, it, vi } from "vitest";
type Rec = { table: string; n: number; columns: string; filters: string[] };
const recs: Rec[] = [];
const calls = new Map<string, number>();
const data: Record<string, unknown[]> = {};
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const n = (calls.get(table) ?? 0) + 1;
      calls.set(table, n);
      const rec: Rec = { table, n, columns: "", filters: [] };
      recs.push(rec);
      const q: Record<string, unknown> = {};
      q.select = (c: string) => { rec.columns = String(c); return q; };
      for (const m of ["eq", "in", "gte", "lte", "lt", "gt", "neq", "is", "not", "order", "limit"]) {
        q[m] = (...args: unknown[]) => { rec.filters.push(`${m}:${args.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join("=")}`); return q; };
      }
      q.then = (resolve: (v: unknown) => unknown) => resolve({ data: data[rec.columns.includes("sessions(") ? "open" : `${table}#${n}`] ?? [], error: null });
      return q;
    },
  }),
}));
import { getMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";
const NOW = "2026-10-24T12:00:00.000Z";
const client = (over: Record<string, unknown> = {}) => ({ id: "c1", name: "Rae T.", archived_at: null, ...over });
const appt = (over: Record<string, unknown> = {}) => ({ id: "a1", client_id: "c1", starts_at: "2026-10-23T15:00:00.000Z", client: client(), sessions: [{ id: "s1" }], ...over });
beforeEach(() => {
  recs.length = 0;
  calls.clear();
  for (const k of Object.keys(data)) delete data[k];
});
describe("the unfinished-visit read", () => {
  it("is ONE appointments read (the chart is optional): CONFIRMED, already ended, studio-scoped, live sessions only", async () => {
    await getMissingRecordsAssistant("studio-1", NOW);
    const open = recs.find((r) => r.table === "appointments" && r.columns.includes("sessions("));
    expect(open, "the unfinished-visit read was issued").toBeDefined();
    expect(open!.filters).toContain("eq:studio_id=studio-1");
    expect(open!.filters).toContain("eq:status=confirmed");
    expect(open!.filters).toContain(`lte:ends_at=${NOW}`);
    expect(open!.filters.some((f) => f.startsWith("gte:starts_at="))).toBe(true);
    expect(open!.filters).toContain("eq:sessions.studio_id=studio-1");
    expect(open!.filters).toContain("is:sessions.deleted_at=null");
    expect(open!.columns).not.toMatch(/payment|charge|stripe|postcare/i);
  });
  it("is bounded DETERMINISTICALLY: most recently ended first, id as the tie-break, THEN the cap (past the cap the newest are shown)", async () => {
    await getMissingRecordsAssistant("studio-1", NOW);
    const open = recs.find((r) => r.table === "appointments" && r.columns.includes("sessions("))!;
    const tail = open.filters.filter((f) => /^(order|limit):/.test(f));
    expect(tail).toEqual(['order:ends_at={"ascending":false}', 'order:id={"ascending":false}', "limit:100"]);
  });
  it("turns the rows into Finish-visit items: one per appointment, archived clients skipped, either embed shape accepted", async () => {
    data["open"] = [
      appt(),
      appt({ id: "a2", client_id: "c2", client: client({ id: "c2", name: "Sam K." }), sessions: { id: "s2" } }),
      appt({ id: "a3", client_id: "c3", client: client({ id: "c3", archived_at: "2026-01-01T00:00:00Z" }), sessions: [{ id: "s3" }] }),
      appt({ id: "a4", sessions: null }),
      appt({ id: "a5", sessions: [] }),
    ];
    const out = await getMissingRecordsAssistant("studio-1", NOW);
    const finish = out.items.filter((i) => i.type === "unfinished");
    expect(out.allItems!.filter((i) => i.type === "unfinished").map((i) => i.appointmentId).sort()).toEqual(["a1", "a2", "a4", "a5"]);
    expect(finish.find((i) => i.appointmentId === "a1")).toMatchObject({
      href: "/clients/c1/sessions/s1",
      actionLabel: "Finish visit",
      chip: "Not finished",
    });
  });
  it("a past visit with no chart asks to be finished on its calendar page", async () => {
    data["open"] = [appt({ id: "a5", sessions: [] })];
    const [item] = (await getMissingRecordsAssistant("studio-1", NOW)).items;
    expect(item).toMatchObject({ type: "unfinished", appointmentId: "a5", sessionId: null, href: "/calendar/a5", actionLabel: "Open visit", chip: "Not finished" });
  });
  it("no matching rows: no unfinished items, and the rest of the assistant is unchanged", async () => {
    const out = await getMissingRecordsAssistant("studio-1", NOW);
    expect(out.items.filter((i) => i.type === "unfinished")).toEqual([]);
  });
});
describe("HON-48 B1: Mine scopes the Needs attention records to the viewer's own visits", () => {
  it("with a practitioner id, the session scan, the completed-visit read and the unfinished-visit read all narrow to it", async () => {
    await getMissingRecordsAssistant("studio-1", NOW, { practitionerId: "p-me" });
    const sessions = recs.find((r) => r.table === "sessions" && r.n === 1)!;
    const completed = recs.find((r) => r.table === "appointments" && r.filters.includes("eq:status=completed"))!;
    const open = recs.find((r) => r.table === "appointments" && r.columns.includes("sessions("))!;
    for (const r of [sessions, completed, open]) {
      expect(r.filters, r.table).toContain("eq:practitioner_id=p-me");
      expect(r.filters, r.table).toContain("eq:studio_id=studio-1");
    }
  });
  it("without one (Everyone), nothing is narrowed: the studio's records, as before", async () => {
    await getMissingRecordsAssistant("studio-1", NOW);
    expect(recs.some((r) => r.filters.some((f) => f.startsWith("eq:practitioner_id=")))).toBe(false);
  });
});
