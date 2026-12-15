import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ rpc: vi.fn(), block: { probe_key: null, probe_inventory_item_id: null, probe_lot_number: null, mode: null } as Record<string, unknown> }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/sessions/session-lineage", () => ({ assertSessionForClient: vi.fn(async () => undefined), SessionLineageError: class extends Error {} }));
const who = { practitioner: { active: true, id: "p1" }, studio: { id: "st1" } };
vi.mock("@/lib/supabase/writing-identity", () => ({ resolveWritingIdentity: vi.fn(async () => ({ ok: true, value: who })) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: vi.fn(async () => who) }));
vi.mock("@/lib/sessions/probe-lot-validation", () => ({ validateProbeLotId: vi.fn(async () => ({ ok: true, value: null })) }));
vi.mock("@/lib/record-keeping/probe-inventory-validation", () => ({ resolveProbeInventorySelection: vi.fn(async () => ({ ok: true, probeLotNumber: null, probeInventoryItemId: null })) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: (fn: string, args: Record<string, unknown>) => { h.rpc(fn, args); return Promise.resolve({ data: { block_id: "b1", entry_id: "e1", updated_at: "2026-11-19T10:00:00.000Z" }, error: null }); },
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const k of ["select", "order", "limit", "is", "eq"]) chain[k] = () => chain;
      chain.then = (res: (v: unknown) => unknown) => res({ data: [], error: null });
      chain.single = async () => ({ data: { id: "b1", updated_at: "2026-11-19T10:00:00.000Z" }, error: null });
      chain.maybeSingle = async () => ({ data: table === "session_blocks" ? h.block : table === "sessions" ? { id: "s1" } : { observation_chips: [] }, error: null });
      return chain;
    },
  }),
}));
const B = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions");
const READ = { thermolysisIntensityPercent: 55, thermolysisDurationSeconds: 1.5, pulseCount: 3, hairsTreated: 40, comments: "first visit" };
const TWO = [{ area: "Chin", laterality: "midline" }, { area: "Jaw", laterality: "midline" }];
const ONE = [{ area: "Upper lip", laterality: "midline" }];
const lastArgs = () => h.rpc.mock.calls.at(-1)![1] as Record<string, unknown>;
beforeEach(() => h.rpc.mockReset());
// QA-P16 CHART-P16-01: an edit of a recorded pass must keep the whole area set the pass was charted with.
describe("QA-P16: editing a treatment area sends the same pass area list that creating it sent", () => {
  for (const [name, areas] of [["two areas", TWO], ["one area", ONE]] as const) {
    it(name, async () => {
      await B.createTreatmentAreaWithEntryAction({ clientId: "c1", sessionId: "s1", areas, mode: "thermo", readings: READ } as never);
      const created = lastArgs().p_areas_list;
      h.block = { probe_key: null, probe_inventory_item_id: null, probe_lot_number: null, mode: "thermo" };
      await B.updateTreatmentAreaWithEntryAction({ clientId: "c1", sessionId: "s1", blockId: "b1", firstEntryId: "e1", expectedUpdatedAt: "2026-11-19T10:00:00.000Z", areas, mode: "thermo", readings: { ...READ, comments: "fixed typo" } } as never);
      expect(lastArgs().p_entry_id).toBe("e1");
      expect(lastArgs().p_areas_list).toEqual(created);
      expect(created).toEqual(areas.map((a) => a.area));
    });
  }
  it("a legacy single-area edit (no area set sent) still names that one area", async () => {
    h.block = { probe_key: null, probe_inventory_item_id: null, probe_lot_number: null, mode: "thermo" };
    await B.updateTreatmentAreaWithEntryAction({ clientId: "c1", sessionId: "s1", blockId: "b1", firstEntryId: "e1", expectedUpdatedAt: "2026-11-19T10:00:00.000Z", primaryArea: "Chin", mode: "thermo", readings: READ } as never);
    expect(lastArgs().p_areas_list).toEqual(["Chin"]);
  });
});
