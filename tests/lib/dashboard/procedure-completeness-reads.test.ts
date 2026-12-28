import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { getPracticeDashboardMetrics, getProcedureActionMetrics } from "@/lib/dashboard/practice-metrics";
import { getClientProcedureRecords } from "@/lib/record-keeping/queries";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => database }));

const studio = "studio-a";
const session = {
  id: "s1", client_id: "c1", practitioner_id: "p1", started_at: "2026-12-01T11:00:00Z",
  clients: { name: "Sample", phone: "123", email: "sample@example.test", address: "Here", date_of_birth: "1990-01-01" },
  aftercare_and_risks_explained_at: "2026-12-01T12:00:00Z",
};
const blocks = Array.from({ length: 51 }, (_, i) => ({
  id: `b${i}`, session_id: i === 50 ? "s2" : session.id, sort_order: i + 1,
  probe_lot_number: i === 0 ? null : i === 50 ? "  " : "LOT",
}));
const area = { session_block_id: "b0", area: "Chin", laterality: "left" };

let database: ReturnType<typeof createClient>;

function fixture(labels: "ok" | "error" | "capped") {
  const reads: URL[] = [];
  database = createClient("https://fixture.test", "fixture", {
    global: { fetch: async input => {
      const url = new URL(String(input));
      reads.push(url);
      switch (url.pathname) {
        case "/rest/v1/appointments": return Response.json([]);
        case "/rest/v1/sessions": return Response.json([session, { ...session, id: "s2" }]);
        case "/rest/v1/practitioners": return Response.json([{ id: "p1", display_name: " ", email: "operator@example.test" }]);
        case "/rest/v1/session_blocks": return Response.json(blocks);
        case "/rest/v1/session_block_areas":
          if (labels === "error") return Response.json({ code: "42501" }, { status: 403 });
          if (labels === "capped") return Response.json(Array(1000).fill(area));
          return Response.json(url.searchParams.get("session_block_id")?.slice(4, -1).split(",").includes("b0") ? [area] : []);
        default: throw new Error(`Unexpected read ${url.pathname}`);
      }
    } },
  });
  return reads;
}

describe("procedure completeness reads", () => {
  it.each(["ok", "error", "capped"] as const)("counts every live block without reading labels (%s)", async labels => {
    const reads = fixture(labels);
    const overview = await getPracticeDashboardMetrics(studio, "America/Toronto", "week", { viewerIsOwner: true });
    const actions = await getProcedureActionMetrics(studio);
    expect(overview.actions).toEqual(actions);
    expect(actions).toEqual({
      reviewedSessions: 2, incompleteRecords: 2, missingProbeLots: 2,
      aftercareNotMarked: 0, recordsMissingDetails: 0, detailGaps: [],
    });
    expect(reads.every(url => url.searchParams.get("studio_id") === "eq.studio-a")).toBe(true);
    expect(reads.filter(url => url.pathname.endsWith("/session_block_areas"))).toHaveLength(0);
    for (const url of reads) {
      if (url.pathname.endsWith("/sessions")) expect(url.searchParams.get("limit")).toBe("100");
      if (url.pathname.endsWith("/sessions") || url.pathname.endsWith("/session_blocks")) {
        expect(url.searchParams.get("deleted_at")).toBe("is.null");
      }
    }
  });

  it("keeps both label chunks and the unnamed block fallback for Records and print", async () => {
    const reads = fixture("ok");
    const [record, unnamed] = await getClientProcedureRecords(studio);
    expect(reads.filter(url => url.pathname.endsWith("/session_block_areas"))).toHaveLength(2);
    expect(record.areas).toHaveLength(50);
    expect(record.areas[0].name).toBe("Left Chin");
    expect(unnamed.areas[0].name).toBe("Treatment area 51");
    expect(record.operatorName).toBe("operator@example.test");
  });

  it.each(["error", "capped"] as const)("refuses incomplete labels for Records and print (%s)", async labels => {
    fixture(labels);
    await expect(getClientProcedureRecords(studio)).rejects.toThrow("Failed to load block areas");
  });
});
