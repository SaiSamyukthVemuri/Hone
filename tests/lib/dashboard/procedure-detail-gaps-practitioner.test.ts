import { describe, expect, it, vi } from "vitest";

// HON-48 B1: the record-details gaps on Needs attention carry each session's own practitioner (sessions.practitioner_id) from the
// REAL loader, so the Dashboard's "Mine" keeps the viewer's gaps rather than dropping all of them. Synthetic ids only.

vi.mock("@/lib/supabase/queries", () => ({ getSessionBlockAreasByBlockIds: async () => new Map() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const rows = (): unknown[] =>
        table === "sessions"
          ? [
              // Missing client details: a record-details gap each. The operator differs from the session's practitioner on s2,
              // and Mine follows the session's practitioner (the missing-records assistant's identity), not the operator.
              { id: "s1", started_at: "2026-11-02T15:00:00Z", modality: "electrolysis", practitioner_id: "p-me", performed_by_practitioner_id: null, aftercare_and_risks_explained_at: null, clients: { id: "c1", name: "Client 1", date_of_birth: null, phone: null, email: null, address: null } },
              { id: "s2", started_at: "2026-11-01T15:00:00Z", modality: "electrolysis", practitioner_id: "p-other", performed_by_practitioner_id: "p-me", aftercare_and_risks_explained_at: null, clients: { id: "c2", name: "Client 2", date_of_birth: null, phone: null, email: null, address: null } },
            ]
          : [];
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "in", "gte", "lt", "order", "limit"]) q[m] = () => q;
      q.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(resolve);
      return q;
    },
  }),
}));

const { getProcedureActionMetrics } = await import("@/lib/dashboard/practice-metrics");

describe("record-details gaps carry the session's practitioner from the loader", () => {
  it("each gap's practitionerId is its session's practitioner_id", async () => {
    const actions = await getProcedureActionMetrics("studio-1");
    expect(actions.detailGaps?.map((g) => [g.sessionId, g.practitionerId])).toEqual([
      ["s1", "p-me"],
      ["s2", "p-other"],
    ]);
  });
});
