import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { getMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => database }));

let database: ReturnType<typeof createClient>;

it("embeds studio-scoped follow-up facts without filtering out an uncharted appointment", async () => {
  const reads: URL[] = [];
  const client = { id: "c1", name: "One", archived_at: null };
  const base = { starts_at: "2026-10-17T00:00:00Z", client_id: "c1", client };
  database = createClient("https://fixture.test", "fixture", {
    global: { fetch: async input => {
      const url = new URL(String(input));
      reads.push(url);
      if (url.pathname.endsWith("/sessions")) {
        const session = {
          id: "s1", client_id: "c1", modality: "electrolysis", started_at: base.starts_at,
          client: { ...client, latest: [{ status: "in_progress", created_at: "2026-10-10" }] },
          session_blocks: [{ probe_lot_number: "lot" }, { probe_lot_number: " " }],
        };
        return Response.json([session, { ...session, id: "s2", session_blocks: [] }]);
      }
      if (url.searchParams.get("status") === "eq.completed") {
        return Response.json([
          { ...base, id: "done", charted: [{ id: "s1" }] },
          { ...base, id: "done2", charted: { id: "s2" } },
          { ...base, id: "open", charted: [] },
          { ...base, id: "archived", charted: [], client: { ...client, archived_at: "2026-10-18" } },
        ]);
      }
      return Response.json([]);
    } },
  });
  const result = await getMissingRecordsAssistant("studio-a", "2026-10-25T00:00:00Z", { practitionerId: "p1" });
  expect(result.allItems?.map(item => item.id)).toEqual(["charting:open", "aftercare:s1", "probe_lot:s1", "intake:c1"]);
  expect(reads).toHaveLength(3);
  for (const url of reads) {
    expect(url.searchParams.get("studio_id")).toBe("eq.studio-a");
    expect(url.searchParams.get("practitioner_id")).toBe("eq.p1");
  }
  const sessions = reads.find(url => url.pathname.endsWith("/sessions"))!.searchParams;
  expect(sessions.get("select")).toContain("latest:client_intake_forms(status,created_at)");
  expect(sessions.get("client.latest.order")).toBe("created_at.desc");
  expect(sessions.get("client.latest.limit")).toBe("1");
  for (const name of ["session_blocks", "client.latest"]) {
    expect(sessions.get(name + ".studio_id")).toBe("eq.studio-a");
    expect(sessions.get(name + ".deleted_at")).toBe("is.null");
  }
  expect(sessions.get("limit")).toBe("120");
  const completed = reads.find(url => url.searchParams.get("status") === "eq.completed")!.searchParams;
  expect(completed.get("select")).toContain("charted:sessions!left(id,session_blocks!inner(session_id))");
  expect(completed.get("charted.studio_id")).toBe("eq.studio-a");
  expect(completed.get("charted.deleted_at")).toBe("is.null");
  expect(completed.get("charted.limit")).toBe("1");
  expect(completed.get("charted.session_blocks.limit")).toBe("1");
  expect(completed.get("limit")).toBe("100");
});
