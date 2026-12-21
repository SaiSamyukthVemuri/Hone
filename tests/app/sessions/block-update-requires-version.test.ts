import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  rollout: true,
  rpc: vi.fn(),
  last: null as unknown,
  filters: [] as Array<[string, string, unknown]>,
  stored: { block: { probe_key: null, probe_inventory_item_id: null, probe_lot_number: null, mode: "thermo" } as Record<string, unknown>, entry: null as Record<string, unknown> | null, entries: undefined as Array<Record<string, unknown>> | undefined },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/sessions/session-lineage", () => ({
  assertSessionForClient: vi.fn(async () => undefined),
  SessionLineageError: class extends Error {},
}));
const who = { practitioner: { active: true, id: "p1" }, studio: { id: "st1" } };
vi.mock("@/lib/supabase/writing-identity", () => ({ resolveWritingIdentity: vi.fn(async () => ({ ok: true, value: who })) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: vi.fn(async () => who) }));
vi.mock("@/lib/record-keeping/probe-inventory-validation", () => ({
  resolveProbeInventorySelection: vi.fn(async () => ({ ok: true, probeLotNumber: null, probeInventoryItemId: null })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: (fn: string, args: Record<string, unknown>) => {
      h.rpc(fn, args);
      return Promise.resolve({ data: { block_id: "b1", entry_id: "e1", updated_at: "2026-11-19T10:00:00.000Z" }, error: null });
    },
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      let liveOnly = false;
      for (const k of ["select", "order", "limit"]) chain[k] = self;
      chain.is = (c: string, v: unknown) => { if (c === "deleted_at" && v === null) liveOnly = true; return chain; };
      chain.eq = (c: string, v: unknown) => { h.filters.push([table, c, v]); return chain; };
      chain.then = (res: (v: unknown) => unknown) => res({ data: table === "electrolysis_entries" ? ((h.stored.entries ?? (h.stored.entry ? [h.stored.entry] : [])) as Array<Record<string, unknown>>).filter((r) => !liveOnly || r.deleted_at == null) : [], error: null });
      chain.single = async () => ({ data: { id: "b1", updated_at: "2026-11-19T10:00:00.000Z" }, error: null });
      chain.maybeSingle = async () => ({ data: table === "session_blocks" ? h.stored.block : h.stored.entry, error: null });
      return chain;
    },
  }),
}));
const A = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions");
const base = { clientId: "c1", sessionId: "s1", areas: [{ area: "Upper lip", laterality: "midline" }] };
const create = (o: Record<string, unknown>, readings: Record<string, unknown> = {}) =>
  A.createTreatmentAreaWithEntryAction({ ...base, mode: "thermo", ...o, readings } as never);
const update = (o: Record<string, unknown>, readings: Record<string, unknown> = {}) =>
  A.updateTreatmentAreaWithEntryAction({ ...base, blockId: "b1", firstEntryId: "e1", expectedUpdatedAt: "2026-11-19T10:00:00.000Z", mode: "thermo", ...o, readings } as never);
beforeEach(() => {
  h.rpc.mockReset();
  h.filters = [];
  h.stored.block = { probe_key: null, probe_inventory_item_id: null, probe_lot_number: null, mode: "thermo" };
  h.stored.entry = null;
  h.stored.entries = undefined;
});

// Two editors on one treatment area. The SQL check in update_session_block_with_areas
// only runs when an expected version is sent, so a save without one would silently
// replace the other person's edit. The action must refuse it before any write.
describe("editing an existing area always carries the version the editor started from", () => {
  for (const missing of [undefined, null, ""]) {
    it(`expectedUpdatedAt ${JSON.stringify(missing)}: refused, nothing written`, async () => {
      const res = await update({ expectedUpdatedAt: missing });
      expect(res.ok).toBe(false);
      expect((res as { error: string }).error).toMatch(/changed elsewhere|reload|someone else/i);
      expect(h.rpc).not.toHaveBeenCalled();
    });
  }
  it("a version is passed through to the command unchanged", async () => {
    await update({});
    expect(h.rpc).toHaveBeenCalledWith("update_block_with_entry", expect.objectContaining({ p_expected_updated_at: "2026-11-19T10:00:00.000Z" }));
  });
});

describe("the dead server-read version path is gone", () => {
  it("block-actions no longer exports updateSessionBlockAction", () => {
    expect((A as Record<string, unknown>).updateSessionBlockAction).toBeUndefined();
  });
});
