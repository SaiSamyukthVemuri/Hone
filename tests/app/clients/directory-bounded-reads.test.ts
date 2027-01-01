import { describe, expect, it, vi } from "vitest";
type Call = { table: string; scoped: boolean; visits?: boolean; ids?: string[] };
const calls: Call[] = [];
const clients = Array.from({ length: 27 }, (_, i) => ({
  id: `c${i}`, name: `Visible ${String(i).padStart(2, "0")}`, pronouns: null, email: null, phone: null, archived_at: null,
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    studio: { id: "studio-1", timezone: "UTC" },
    practitioner: { id: "p1", role: "owner" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const call: Call = { table, scoped: false };
      calls.push(call);
      let afterId = false;
      const q: Record<string, unknown> = { error: null };
      q.select = (cols: string) => { call.visits = cols.includes("sessions!"); return q; };
      for (const m of ["limit", "eq", "neq", "is", "not", "lte", "gte", "lt", "order"]) q[m] = () => q;
      q.in = (col: string, ids: string[]) => {
        if (col === "client_id") call.scoped = true;
        if (col === "id") {
          call.ids = ids;
          q.data = ids.map(id => ({ id, session: [], appointment: [] }));
        }
        return q;
      };
      q.gt = () => { afterId = true; return q; };
      q.range = async () => ({
        count: table === "client_intake_forms" ? 0 : null,
        data: table === "clients" && !afterId ? clients : [],
        error: null,
      });
      return q;
    },
  }),
}));
vi.mock("@/components/pending-link", () => ({ PendingLink: () => null }));
vi.mock("@/components/pending-button", () => ({ PendingButton: () => null }));
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: () => null }));
vi.mock("@/app/(app)/clients/[id]/actions", () => ({ unarchiveClientAction: async () => {} }));
import ClientsPage from "@/app/(app)/clients/page";
async function reads(sp: Record<string, string | string[]>) {
  calls.length = 0;
  await ClientsPage({ searchParams: Promise.resolve(sp) });
  const of = (t: string) => calls.filter((c) => c.table === t);
  return {
    visits: of("clients").filter(c => c.visits).map(c => c.ids),
    appointments: of("appointments").filter((c) => !c.scoped).length,
    intake: of("client_intake_forms").filter((c) => !c.scoped).length,
    scopedIntake: of("client_intake_forms").filter((c) => c.scoped).length,
  };
}
describe("per-interaction reads are bounded (K1)", () => {
  it("default, search and page requests read appointments (next) and intake only for the page's clients", async () => {
    const requests: Array<Record<string, string>> = [{}, { q: "visible" }, { page: "1" }, { sort: "name" }];
    for (const sp of requests) {
      const r = await reads(sp);
      const page = clients.slice(0, 25).map(c => c.id);
      expect(r.visits).toEqual([page, page]);
      expect(r.intake).toBe(0);
      expect(r.scopedIntake).toBe(1);
      expect(r.appointments).toBe(0);
    }
  });
  it("includes the selected client outside the page, without adding the rest of the studio", async () => {
    const page = [...clients.slice(0, 25).map(c => c.id), "c26"];
    expect((await reads({ client: "c26" })).visits).toEqual([page, page]);
  });
  it("whole-studio aggregates are read only when they decide the set or the order", async () => {
    expect(await reads({ sort: "lastvisit" })).toMatchObject({ appointments: 1, visits: [] });
    expect(await reads({ sort: "next" })).toMatchObject({ appointments: 1, intake: 0 });
    expect(await reads({ filter: "no_upcoming" })).toMatchObject({ appointments: 1, intake: 0 });
    expect(await reads({ filter: "intake_review" })).toMatchObject({ appointments: 0, intake: 1 });
  });
  it("the archived view reads neither, even with filters typed into the URL", async () => {
    const r = await reads({ view: "archived", filter: ["no_upcoming", "intake_review"] });
    expect(r).toEqual({ appointments: 0, intake: 0, scopedIntake: 0, visits: [] });
  });
});
