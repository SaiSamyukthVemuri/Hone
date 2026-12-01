import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-8: convertAreaToMultiplexAction composes two EXISTING commands (the identity-carrying create, then the area retire). The safety properties are about
// ORDER and RETRY, so they are pinned here with the commands faked:
//   * photos on the area: refused before anything is written, with what to do instead, and the area is untouched;
//   * a failed create: the old area is never retired;
//   * a create that commits and a retire that fails: the answer says to press again, and the press presents the SAME key (so no second new area);
//   * a retired old area answers from the key and retires nothing again;
//   * only an area with no machine identity converts; what the practitioner entered is carried and the legacy readings are not.
const h = vi.hoisted(() => ({
  create: vi.fn(),
  remove: vi.fn(),
  tables: {} as Record<string, { one?: unknown; rows?: unknown[]; count?: number }>,
}));
vi.mock("@/lib/supabase/writing-identity", () => ({ resolveWritingIdentity: async () => ({ ok: true, value: { practitioner: { active: true }, studio: { id: "st1" } } }) }));
vi.mock("@/lib/sessions/session-lineage", () => ({ assertSessionForClient: async () => undefined, SessionLineageError: class extends Error {} }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => ({ createTreatmentAreaWithEntryAction: h.create, removeSessionAreaAction: h.remove }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: h.tables[t]?.one ?? null, error: null });
      q.then = (res: (v: unknown) => unknown) => res({ data: h.tables[t]?.rows ?? [], count: h.tables[t]?.count ?? 0, error: null });
      return q;
    },
  }),
}));

const { convertAreaToMultiplexAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
const { multiplexConvertKey, MULTIPLEX_CONVERT_HAS_PHOTOS, MULTIPLEX_CONVERT_PARTIAL } = await import("@/lib/machines/multiplex-convert");

const OLD: Record<string, unknown> & { id: string } = {
  id: "old-1111-aaaa", session_id: "s1", deleted_at: null, machine_profile_id: null, studio_machine_id: null, minutes_performed: 15,
  probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "LOT-SYN-77", probe_inventory_item_id: null, probe_lot_confirmed: true,
  tolerance_rating: 3, reaction_type: null, reaction_notes: null, caution_for_next_session: false, caution_note: null, numbing_status: null, numbing_notes: null,
};
const INPUT = { clientId: "c1", sessionId: "s1", blockId: OLD.id, multiplexDeviceId: "unit-pur" };
function world(over: Record<string, unknown> = {}, images = 0) {
  h.tables = {
    session_blocks: { one: { ...OLD, ...over } },
    treatment_images: { count: images },
    session_block_areas: { rows: [{ area: "Chin", laterality: "left", display_order: 0 }] },
    electrolysis_entries: { rows: [{ hairs_treated: 12, comments: "note", observation_chips: ["Fine hair"] }] },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  h.create.mockResolvedValue({ ok: true, block: { id: "new-1" } });
  h.remove.mockResolvedValue({ ok: true, entriesRemoved: 1, imagesRemoved: 0 });
  world();
});

describe("convertAreaToMultiplexAction", () => {
  it("creates the native area first, from what the practitioner entered, keyed by the old area, and carries NO legacy reading", async () => {
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create).toHaveBeenCalledTimes(1);
    const arg = h.create.mock.calls[0]![0];
    expect(arg).toMatchObject({
      clientId: "c1", sessionId: "s1", mode: null, apilusModality: null, energyLevel: null, machineFrequency: null,
      minutesPerformed: 15, probeOptionKey: "sterex-gold-two-piece-f3-short", probeLotNumber: "LOT-SYN-77", probeLotConfirmed: true,
      areas: [{ area: "Chin", laterality: "left" }], readings: { hairsTreated: 12, comments: "note", observationChips: ["Fine hair"] },
      toleranceRating: 3, createKey: multiplexConvertKey(OLD.id),
      machineIdentity: { machineId: "unit-pur", modeKey: "multiplex", profileId: "dectro-apilus:xcell-pur" },
    });
    expect(Object.keys(arg.readings).sort(), "no thermolysis, galvanic or UL value rides along").toEqual(["comments", "hairsTreated", "observationChips"]);
    expect(h.remove).toHaveBeenCalledTimes(1);
    expect(h.remove.mock.calls[0]![0]).toMatchObject({ clientId: "c1", sessionId: "s1", blockId: OLD.id });
    expect(h.create.mock.invocationCallOrder[0]).toBeLessThan(h.remove.mock.invocationCallOrder[0]!);
  });

  it("an area with live photos is refused BEFORE anything is written, and the message says what to do instead", async () => {
    world({}, 2);
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r).toEqual({ ok: false, error: MULTIPLEX_CONVERT_HAS_PHOTOS });
    expect(MULTIPLEX_CONVERT_HAS_PHOTOS).toMatch(/Nothing was changed/);
    expect(MULTIPLEX_CONVERT_HAS_PHOTOS).toMatch(/Add a new area/);
    expect(MULTIPLEX_CONVERT_HAS_PHOTOS).toMatch(/photos stay with this area/);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("a failed create never retires the old area", async () => {
    h.create.mockResolvedValue({ ok: false, error: "Could not save.", unresolved: false });
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r).toEqual({ ok: false, error: "Could not save." });
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("a create whose answer was lost is held as partial, and presses again with the SAME key", async () => {
    h.create.mockResolvedValueOnce({ ok: false, error: "Not sure it saved.", unresolved: true });
    const first = await convertAreaToMultiplexAction(INPUT);
    expect(first).toMatchObject({ ok: false, partial: true });
    expect(h.remove).not.toHaveBeenCalled();
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toMatchObject({ ok: true });
    expect(h.create.mock.calls[1]![0].createKey).toBe(h.create.mock.calls[0]![0].createKey);
  });

  it("a retire that fails after the create says to press again; the retry reuses the key and finishes the retire", async () => {
    h.remove.mockResolvedValueOnce({ ok: false, error: "Couldn't remove the area right now." });
    const first = await convertAreaToMultiplexAction(INPUT);
    expect(first).toEqual({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true });
    expect(h.create).toHaveBeenCalledTimes(1);
    const second = await convertAreaToMultiplexAction(INPUT);
    expect(second).toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create.mock.calls[1]![0].createKey, "the same key, so the command answers with the area already made").toBe(h.create.mock.calls[0]![0].createKey);
    expect(h.remove).toHaveBeenCalledTimes(2);
  });

  it("an old area already retired answers from the key and retires nothing again", async () => {
    world({ deleted_at: "2026-12-01T20:00:00Z" });
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("another old area has another key, so a later deliberate conversion cannot replay this one", async () => {
    await convertAreaToMultiplexAction(INPUT);
    world({ id: "old-2222-bbbb" });
    await convertAreaToMultiplexAction({ ...INPUT, blockId: "old-2222-bbbb" });
    expect(h.create.mock.calls[0]![0].createKey).not.toBe(h.create.mock.calls[1]![0].createKey);
  });

  it("an area that already has a machine identity is never rewritten", async () => {
    world({ machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: "m1" });
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r.ok).toBe(false);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("an area of another session is refused", async () => {
    world({ session_id: "other" });
    expect((await convertAreaToMultiplexAction(INPUT)).ok).toBe(false);
    expect(h.create).not.toHaveBeenCalled();
  });
});
