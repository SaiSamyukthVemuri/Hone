import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-8: convertAreaToMultiplexAction composes EXISTING commands (the identity-carrying create, then a PHOTO-SAFE retire). The safety properties are about ORDER and
// RETRY, so they are pinned here with the commands faked over a small in-memory chart:
//   * the retire NEVER uses the 0123 area-remove (it voids block-scoped photos, and a photo added after a count of 0 would be lost): passes are voided one by one,
//     the block alone is retired, then the area is re-checked for a pass added in between;
//   * a failed create never retires; a create that commits and a retire that fails presses again with the SAME key;
//   * a keyed replay that answers with a DELETED area retires nothing and offers a fresh key generation;
//   * the FINISH action is retire-only: it never creates, and it proves the twin on the server;
//   * only an area with no machine identity converts; what the practitioner entered is carried, the legacy readings are not, and a pass the practitioner voided is not.
const h = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  readings: vi.fn(),
  record: vi.fn(),
  voidEntry: vi.fn(),
  retireBlock: vi.fn(),
  blocks: {} as Record<string, Record<string, unknown>>,
  entries: [] as Array<Record<string, unknown>>,
  newEntries: null as null | Array<Record<string, unknown>>,
  images: 0,
  hook: null as null | (() => void),
  madeError: false,
  retireReadError: false,
  itemLot: "LOT-SYN-77" as string | null,
  item: {} as Record<string, unknown>,
  areas: {} as Record<string, Array<{ area: string; laterality: string }>>,
  claims: [] as Array<{ idempotency_key: string; block_id: string }>,
}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { active: true }, studio: { id: "st1" } }) }));
vi.mock("@/lib/sessions/session-lineage", () => ({ assertSessionForClient: async () => undefined, SessionLineageError: class extends Error {} }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => ({ createTreatmentAreaWithEntryAction: h.create, softDeleteSessionBlockAction: h.retireBlock, updateTreatmentAreaWithEntryAction: h.update }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({ readingsForBlockAction: h.readings, recordSetupSubmissionAction: h.record }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", () => ({ deleteElectrolysisEntryAction: h.voidEntry }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (t: string) => {
      const st: { id?: string; ids?: string[]; live?: boolean; sess?: string; cols?: string; like?: string; blk?: string } = {};
      const q: Record<string, unknown> = {};
      for (const m of ["order", "limit", "or"]) q[m] = () => q;
      q.select = (c?: string) => { st.cols = c; return q; };
      q.eq = (c: string, v: string) => { if (c === "id") st.id = v; if (c === "session_id") st.sess = v; if (c === "session_block_id") st.ids = [v]; if (c === "block_id") st.blk = v; return q; };
      q.in = (_c: string, v: string[]) => { st.ids = v; return q; };
      q.is = () => { st.live = true; return q; };
      q.like = (_c: string, v: string) => { st.like = v; return q; };
      q.maybeSingle = async () => (h.retireReadError && t === "session_blocks" && st.cols === "deleted_at" ? { data: null, error: { message: "rls" } } : t === "record_keeping_sterile_items" ? { data: h.itemLot === null ? null : { lot_number: h.itemLot, probe_key: "sterex-gold-two-piece-f3-short", expiry_date: null, date_discarded: null, ...h.item }, error: null } : h.madeError && st.id === "new-1" ? { data: null, error: { message: "rls" } } : { data: t === "session_blocks" ? (h.blocks[st.id ?? ""] ?? null) : null, error: null });
      q.then = (res: (v: unknown) => unknown) => {
        if (t === "treatment_area_create_claims") return res({ data: h.claims.filter((c) => !st.like || c.idempotency_key.startsWith(st.like.replace(/%$/, ""))), error: null });
        if (t === "session_blocks") return res({ data: (st.ids ?? []).map((i) => h.blocks[i]).filter((b) => b && (st.sess === undefined || b.session_id === st.sess)), error: null });
        if (t === "treatment_images") return res({ data: [], count: h.images, error: null });
        if (t === "session_block_areas") return res({ data: st.ids ? st.ids.flatMap((i) => (h.areas[i] ?? [{ area: "Chin", laterality: "left" }]).map((a) => ({ session_block_id: i, ...a }))) : [{ area: "Chin", laterality: "left", display_order: 0 }], error: null });
        if (st.blk === "new-1" && h.newEntries) return res({ data: h.newEntries, error: null });
        return res({ data: st.live ? h.entries.filter((e) => e.deleted_at === null) : h.entries, error: null });
      };
      return q;
    },
  }),
}));

const { convertAreaToMultiplexAction, areaPhotoCountAction, finishMultiplexSwitchAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
const { MULTIPLEX_CONVERT_RETIRE_REASON, multiplexConvertKey, multiplexConvertPhotosLine, MULTIPLEX_CONVERT_PARTIAL, MULTIPLEX_CONVERT_NEW_AREA_REMOVED, MULTIPLEX_CONVERT_CHANGED, MULTIPLEX_CONVERT_UNKNOWN, MULTIPLEX_CONVERT_LATE_PASS, MULTIPLEX_FINISH_REFUSED } = await import("@/lib/machines/multiplex-convert");

const OLD: Record<string, unknown> & { id: string } = {
  id: "old-1111-aaaa", session_id: "s1", updated_at: "2026-06-01T10:00:00.000Z", sort_order: 1, primary_area: "Chin", side: "left", deleted_at: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null, minutes_performed: 15,
  probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "LOT-SYN-77", probe_inventory_item_id: null, probe_lot_confirmed: true,
  tolerance_rating: 3, reaction_type: null, reaction_notes: null, caution_for_next_session: false, caution_note: null, numbing_status: null, numbing_notes: null,
};
const NEW = { id: "new-1", session_id: "s1", updated_at: "2026-06-02T10:00:00.000Z", sort_order: 2, deleted_at: null, probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "LOT-SYN-77", primary_area: "Chin", side: "left", machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: "unit-pur", machine_mode_key: "multiplex" };
const INPUT = { clientId: "c1", sessionId: "s1", blockId: OLD.id, multiplexDeviceId: "unit-pur", expectedUpdatedAt: "2026-06-01T10:00:00.000Z" };
function world(over: Record<string, unknown> = {}, images = 0) {
  h.blocks = { [OLD.id]: { ...OLD, ...over }, "new-1": { ...NEW } };
  h.images = images;
  h.entries = [
    { id: "e1", deleted_at: null, hairs_treated: 12, comments: "note", observation_chips: ["Fine hair"] },
    { id: "e2", deleted_at: null, hairs_treated: null, comments: null, observation_chips: null },
  ];
}
beforeEach(() => {
  vi.clearAllMocks();
  h.hook = null;
  h.madeError = false;
  h.claims = [];
  h.newEntries = null;
  h.retireReadError = false;
  h.itemLot = "LOT-SYN-77";
  h.item = {};
  h.areas = {};
  // The keyed create records its claim (key -> the area it made), as the database command does in the same transaction.
  h.create.mockImplementation(async (a: { createKey?: string; initialSetup?: { idempotencyKey: string } }) => {
    const key = a.initialSetup?.idempotencyKey ?? a.createKey;
    if (key && !h.claims.some((c) => c.idempotency_key === key)) h.claims.push({ idempotency_key: key, block_id: "new-1" });
    return { ok: true, block: { id: "new-1" } };
  });
  h.update.mockResolvedValue({ ok: true, block: { id: "new-1" } });
  h.readings.mockResolvedValue({ ok: true, readings: [], unitNames: {} });
  h.record.mockResolvedValue({ ok: true });
  h.voidEntry.mockImplementation(async (f: FormData) => {
    const e = h.entries.find((x) => x.id === f.get("id"));
    if (!e || e.deleted_at) throw new Error("This pass has already been removed.");
    e.deleted_at = "now";
  });
  h.retireBlock.mockImplementation(async (a: { blockId: string; reason?: string }) => {
    h.hook?.();
    h.blocks[a.blockId]!.deleted_at = "now";
    h.blocks[a.blockId]!.delete_reason = a.reason ?? null;
    return { ok: true };
  });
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
    expect(h.create.mock.invocationCallOrder[0]).toBeLessThan(h.voidEntry.mock.invocationCallOrder[0]!);
    expect(Math.max(...h.voidEntry.mock.invocationCallOrder)).toBeLessThan(h.retireBlock.mock.invocationCallOrder[0]!);
  });

  it("HON-8 in place: the form's current shared fields win over what was saved, notes included, and the readings ride in the SAME create under the conversion key", async () => {
    const setup = { machineId: "someone-elses-unit", modeKey: "other-mode", idempotencyKey: "browser-minted-key-1", groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: [{ stageKey: "snap", fieldKey: "snap_count", value: { kind: "value", value: 2 }, observationSource: "practitioner-entered" }] }] };
    await expect(
      convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 20, readings: { hairsTreated: 30, comments: "edited note", observationChips: [] }, toleranceRating: 4 }, initialSetup: setup as never }),
    ).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create).toHaveBeenCalledTimes(1);
    const arg = h.create.mock.calls[0]![0];
    expect(arg).toMatchObject({ minutesPerformed: 20, toleranceRating: 4, readings: { hairsTreated: 30, comments: "edited note", observationChips: [] } });
    expect(arg.probeLotNumber, "a field the form did not send keeps the saved value").toBe("LOT-SYN-77");
    expect(arg.initialSetup.idempotencyKey, "the browser's key is replaced by the conversion key").toBe(multiplexConvertKey(OLD.id));
    expect(arg.initialSetup.machineId, "the unit is the MultiPlex route's, never what the browser says").toBe("unit-pur");
    expect(arg.initialSetup.modeKey).toBe("multiplex");
    expect(arg.initialSetup.groups).toEqual(setup.groups);
  });
  it("HON-8 in place: a double Save presents the SAME key twice and never a second area; the second press still runs the idempotent retire", async () => {
    const setup = { machineId: "unit-pur", modeKey: "multiplex", idempotencyKey: "k-1-aaaaaaaa", groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: [{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 717 }, observationSource: "machine-displayed" }] }] };
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: setup as never });
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: { ...setup, idempotencyKey: "a-different-browser-key" } as never });
    // The first press made the area (and its claim); the second finds the live claimed replacement and NEVER creates again.
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0]![0].initialSetup.idempotencyKey).toBe(multiplexConvertKey(OLD.id));
    expect(h.retireBlock).toHaveBeenCalledTimes(1);
  });
  it("HON-8 in place: no readings entered is an identity-only create (no initialSetup is sent)", async () => {
    await convertAreaToMultiplexAction(INPUT);
    expect("initialSetup" in h.create.mock.calls[0]![0]).toBe(false);
  });
  it("HON-8 in place: the link guard still judges the final lot (an inventory item whose lot differs from the recorded lot drops the link)", async () => {
    h.blocks[OLD.id] = { ...OLD, probe_inventory_item_id: "inv-1" };
    h.itemLot = "LOT-CHANGED-IN-RECORDS";
    await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-SYN-77", probeInventoryItemId: "inv-1" } });
    const c = h.create.mock.calls[0]![0];
    expect(c.probeInventoryItemId).toBeNull();
    expect(c.probeLotNumber).toBe("LOT-SYN-77");
  });
  it("body areas, probe and lot edited in the same Save are carried to the new area with everything else, in ONE create", async () => {
    await expect(
      convertAreaToMultiplexAction({ ...INPUT, shared: { areas: [{ area: "Lip", laterality: "left" }], probeOptionKey: "sterex-gold-two-piece-f3-long", probeLotNumber: "LOT-TYPED-NOW", minutesPerformed: 9, readings: { comments: "edited" } } }),
    ).resolves.toMatchObject({ ok: true, newBlockId: "new-1" });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0]![0]).toMatchObject({ areas: [{ area: "Lip", laterality: "left" }], probeOptionKey: "sterex-gold-two-piece-f3-long", probeLotNumber: "LOT-TYPED-NOW", minutesPerformed: 9, createKey: multiplexConvertKey(OLD.id) });
    expect(h.create.mock.calls[0]![0].readings.comments).toBe("edited");
  });
  it("with those edits, a retire failure then Save again finishes the retire and applies the edits to the SAME replacement: one create, no second area", async () => {
    const edited = { ...INPUT, shared: { areas: [{ area: "Lip", laterality: "left" }], probeLotNumber: "LOT-TYPED-NOW" } };
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    expect(await convertAreaToMultiplexAction(edited as never)).toEqual({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true });
    await expect(convertAreaToMultiplexAction(edited as never)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.update.mock.calls[0]![0]).toMatchObject({ blockId: "new-1", areas: [{ area: "Lip", laterality: "left" }], probeLotNumber: "LOT-TYPED-NOW", expectedUpdatedAt: "2026-06-02T10:00:00.000Z" });
  });
  it("the same areas, probe and lot as saved (untouched form values) still pass, with the other shared fields laid over", async () => {
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { areas: [{ area: "Chin", laterality: "left" }], probeOptionKey: "sterex-gold-two-piece-f3-short", probeLotNumber: " LOT-SYN-77 ", minutesPerformed: 9 } })).resolves.toMatchObject({ ok: true });
    expect(h.create.mock.calls[0]![0].minutesPerformed).toBe(9);
  });
  it("a stale form is refused like a stale edit, before anything is made; the matching version proceeds; a retry after the switch retired the area is not 'stale'", async () => {
    world({ updated_at: "2026-06-01T10:00:00.000Z" });
    const stale = await convertAreaToMultiplexAction({ ...INPUT, expectedUpdatedAt: "2026-05-31T09:00:00.000Z" });
    expect(stale).toEqual({ ok: false, error: "This settings block was changed elsewhere. Reload the session and re-apply your edit." });
    expect(h.create).not.toHaveBeenCalled();
    await expect(convertAreaToMultiplexAction({ ...INPUT, expectedUpdatedAt: "2026-06-01T10:00:00.000Z" })).resolves.toMatchObject({ ok: true });
    h.create.mockClear();
    world({ updated_at: "2026-06-01T10:05:00.000Z", deleted_at: "2026-06-01T10:05:00.000Z", delete_reason: MULTIPLEX_CONVERT_RETIRE_REASON });
    await expect(convertAreaToMultiplexAction({ ...INPUT, expectedUpdatedAt: "2026-06-01T10:00:00.000Z" })).resolves.toMatchObject({ ok: true });
  });
  it("every key the form sends wins, an empty one included: removing every body area is passed to the create (whose validation decides), never replaced by the saved areas", async () => {
    await convertAreaToMultiplexAction({ ...INPUT, shared: { areas: [] } });
    expect(h.create.mock.calls[0]![0].areas).toEqual([]);
  });
  it("a key the form leaves out keeps the saved value", async () => {
    h.blocks[OLD.id] = { ...OLD, probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "LOT-SAVED" };
    await convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 5 } });
    expect(h.create.mock.calls[0]![0].probeLotNumber).toBe("LOT-SAVED");
  });
  it("the retire is the same photo-safe route with or without photos (a photo added after a count of 0 is never voided): passes first, then the block alone", async () => {
    for (const images of [0, 3]) {
      world({}, images);
      h.voidEntry.mockClear(); h.retireBlock.mockClear();
      await expect(convertAreaToMultiplexAction(INPUT)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
      expect(h.voidEntry).toHaveBeenCalledTimes(2);
      const f = h.voidEntry.mock.calls[0]![0] as FormData;
      expect([f.get("id"), f.get("session_id"), f.get("client_id")]).toEqual(["e1", "s1", "c1"]);
      expect(h.retireBlock).toHaveBeenCalledTimes(1);
      expect(h.retireBlock.mock.calls[0]![0]).toMatchObject({ clientId: "c1", sessionId: "s1", blockId: OLD.id });
    }
  });

  it("a pass voided by the practitioner is not carried over, and a retry still reads the passes THIS switch voided", async () => {
    // The fake returns every entry unless asked for live ones; the real query is "live OR voided by this switch". Pin the query's reason filter in the source.
    const src = await import("node:fs").then((fs) => fs.readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions.ts", "utf8"));
    expect(src).toMatch(/\.or\(`deleted_at\.is\.null,delete_reason\.eq\."\$\{MULTIPLEX_CONVERT_RETIRE_REASON\}"`\)/);
  });

  it("with photos, a pass void that fails stops BEFORE the block is touched; the retry reuses the key and finishes (a pass already voided is skipped)", async () => {
    world({}, 1);
    h.voidEntry.mockImplementationOnce(async (f: FormData) => { h.entries.find((x) => x.id === f.get("id"))!.deleted_at = "now"; }).mockRejectedValueOnce(new Error("Could not remove this pass. Please try again."));
    const first = await convertAreaToMultiplexAction(INPUT);
    expect(first).toEqual({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true });
    expect(h.retireBlock, "the block is only retired after every pass is voided").not.toHaveBeenCalled();
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create, "the retry finds the live claimed replacement: it never creates again").toHaveBeenCalledTimes(1);
    expect(h.retireBlock).toHaveBeenCalledTimes(1);
  });

  it("a block retire that fails after the passes are voided says to press again; the retry finishes it", async () => {
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true });
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.retireBlock).toHaveBeenCalledTimes(2);
  });

  it("a pass added to the area between the void loop and the retire is voided too, never left live on a retired block", async () => {
    h.hook = () => { h.entries.push({ id: "late", deleted_at: null, hairs_treated: null, comments: null, observation_chips: null }); };
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toMatchObject({ ok: true, newBlockId: "new-1" });
    expect(h.entries.filter((e) => e.deleted_at === null), "no live pass hangs off the retired area").toHaveLength(0);
  });

  it("W2: a keyed replay that answers with a DELETED new area retires NOTHING and offers a fresh key generation; the fresh press makes a new area", async () => {
    h.blocks["new-1"]!.deleted_at = "2026-12-01T20:00:00Z";
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r).toEqual({ ok: false, error: MULTIPLEX_CONVERT_NEW_AREA_REMOVED, nextGeneration: 1 });
    expect(h.voidEntry).not.toHaveBeenCalled();
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at, "the earlier area is unchanged").toBeNull();
    h.blocks["new-2"] = { ...NEW, id: "new-2" };
    h.create.mockImplementationOnce(async (a: { createKey?: string; initialSetup?: { idempotencyKey: string } }) => {
      h.claims.push({ idempotency_key: a.initialSetup?.idempotencyKey ?? a.createKey!, block_id: "new-2" });
      return { ok: true, block: { id: "new-2" } };
    });
    await expect(convertAreaToMultiplexAction({ ...INPUT, generation: 1 })).resolves.toMatchObject({ ok: true });
    expect(h.create.mock.calls[1]![0].createKey).toBe(multiplexConvertKey(OLD.id, 1));
    expect(multiplexConvertKey(OLD.id, 1)).not.toBe(multiplexConvertKey(OLD.id));
  });

  it("a key reused after the area was edited gets a clear sentence and a fresh-attempt path that works whether or not any banner shows", async () => {
    h.create.mockResolvedValueOnce({ ok: false, error: "That save key was already used for a different machine choice." });
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: false, error: MULTIPLEX_CONVERT_CHANGED, nextGeneration: 1 });
    expect(MULTIPLEX_CONVERT_CHANGED).toMatch(/Press Save again/);
  });

  it("Willow #1: a FAILED re-read of the new area is not 'deleted': partial, no fresh key, nothing retired", async () => {
    h.madeError = true;
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r).toEqual({ ok: false, error: MULTIPLEX_CONVERT_UNKNOWN, partial: true });
    expect((r as { nextGeneration?: number }).nextGeneration, "no fresh key on an unreadable area").toBeUndefined();
    expect(h.voidEntry).not.toHaveBeenCalled();
    expect(h.retireBlock).not.toHaveBeenCalled();
  });
  it("a new area that cannot be found at all is also unknown, never deleted", async () => {
    delete h.blocks["new-1"];
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r).toMatchObject({ ok: false, partial: true });
    expect((r as { nextGeneration?: number }).nextGeneration).toBeUndefined();
  });
  it("P3-c: a late pass whose cleanup FAILS after the block is retired is finished by the retry, whatever the block state", async () => {
    h.hook = () => { h.entries.push({ id: "late", deleted_at: null, hairs_treated: null, comments: null, observation_chips: null }); };
    h.voidEntry.mockImplementationOnce(async (f: FormData) => { h.entries.find((x) => x.id === f.get("id"))!.deleted_at = "now"; })
      .mockImplementationOnce(async (f: FormData) => { h.entries.find((x) => x.id === f.get("id"))!.deleted_at = "now"; })
      .mockImplementationOnce(async () => { throw new Error("db down"); });
    expect(await convertAreaToMultiplexAction(INPUT)).toMatchObject({ ok: false, partial: true });
    expect(h.blocks[OLD.id]!.deleted_at, "the block is retired").not.toBeNull();
    expect(h.entries.find((e) => e.id === "late")!.deleted_at, "the late pass is still live").toBeNull();
    h.hook = null;
    expect(await convertAreaToMultiplexAction(INPUT)).toMatchObject({ ok: true, newBlockId: "new-1" });
    expect(h.entries.filter((e) => e.deleted_at === null), "the retry voided it although the block was already retired").toHaveLength(0);
  });
  it("P1: a block with ONLY primary_area and side (no area rows) carries that body area to the new area", async () => {
    h.areas[OLD.id] = [];
    await convertAreaToMultiplexAction(INPUT);
    expect(h.create.mock.calls[0]![0].areas).toEqual([{ area: "Chin", laterality: "left" }]);
  });
  it("Codex: an inventory-linked area whose item lot was EDITED after charting carries the RECORDED lot, with no link (the create would re-derive the current lot)", async () => {
    h.blocks[OLD.id] = { ...OLD, probe_inventory_item_id: "inv-1" };
    h.itemLot = "LOT-EDITED-LATER";
    await convertAreaToMultiplexAction(INPUT);
    const c = h.create.mock.calls[0]![0];
    expect(c.probeInventoryItemId).toBeNull();
    expect(c.probeLotNumber).toBe("LOT-SYN-77");
    expect(c.probeLotConfirmed).toBe(true);
  });
  it("an inventory-linked area whose item lot still equals the recorded one keeps the link", async () => {
    h.blocks[OLD.id] = { ...OLD, probe_inventory_item_id: "inv-1" };
    await convertAreaToMultiplexAction(INPUT);
    expect(h.create.mock.calls[0]![0].probeInventoryItemId).toBe("inv-1");
  });
  it.each([
    ["the item is recorded for a different probe", { probe_key: "other-probe" }, true, null],
    ["the item is discarded and the block is not confirmed", { date_discarded: "2026-01-01" }, false, null],
    ["the item is expired and the block is not confirmed", { expiry_date: "2020-01-01" }, false, null],
    ["the item is discarded but the block IS confirmed (retrospective charting)", { date_discarded: "2026-01-01" }, true, "inv-1"],
    ["the item is expired but the block IS confirmed", { expiry_date: "2020-01-01" }, true, "inv-1"],
  ])("link guard: %s", async (_n, item, confirmed, link) => {
    h.blocks[OLD.id] = { ...OLD, probe_inventory_item_id: "inv-1", probe_lot_confirmed: confirmed };
    h.item = item;
    await convertAreaToMultiplexAction(INPUT);
    const c = h.create.mock.calls[0]![0];
    expect(c.probeInventoryItemId).toBe(link);
    expect(c.probeLotNumber, "the recorded lot is carried either way").toBe("LOT-SYN-77");
  });
  it("an inventory item that cannot be read drops the link and keeps the recorded lot", async () => {
    h.blocks[OLD.id] = { ...OLD, probe_inventory_item_id: "inv-1" };
    h.itemLot = null;
    await convertAreaToMultiplexAction(INPUT);
    expect(h.create.mock.calls[0]![0]).toMatchObject({ probeInventoryItemId: null, probeLotNumber: "LOT-SYN-77" });
  });
  it("P2: a probe typed only as probe_type / probe_size / probe_label is not turned into a probe; the lot is carried and the inventory link is not", async () => {
    h.blocks[OLD.id] = { ...OLD, probe_key: null, probe_label: "Sterex gold F3", probe_type: "gold", probe_size: "F3", probe_inventory_item_id: "inv-1" };
    await convertAreaToMultiplexAction(INPUT);
    const c = h.create.mock.calls[0]![0];
    expect(c.probeOptionKey).toBeNull();
    expect(c.probeInventoryItemId).toBeNull();
    expect(c.probeLotNumber).toBe("LOT-SYN-77");
  });
  it("a late pass that the re-check voids is reported to the practitioner", async () => {
    h.hook = () => { h.entries.push({ id: "late", deleted_at: null, hairs_treated: null, comments: null, observation_chips: null }); };
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: true, newBlockId: "new-1", notice: MULTIPLEX_CONVERT_LATE_PASS });
  });

  it("the photo line names the real count and says nothing is removed", () => {
    expect(multiplexConvertPhotosLine(0)).toBeNull();
    expect(multiplexConvertPhotosLine(1)).toBe("1 photo is attached to this area. It is not removed or changed. It stays in this visit's photos, still named for this area, and it will not appear inside the new MultiPlex area.");
    expect(multiplexConvertPhotosLine(3)).toMatch(/^3 photos are attached to this area\. They are not removed or changed\./);
    expect(multiplexConvertPhotosLine(-1)).toBe("Any photos on this area are not removed or changed.");
  });

  it("areaPhotoCountAction reads the live photos on this area only", async () => {
    world({}, 4);
    await expect(areaPhotoCountAction({ clientId: "c1", sessionId: "s1", blockId: OLD.id })).resolves.toEqual({ ok: true, count: 4 });
  });

  it("a failed create never retires the old area", async () => {
    h.create.mockResolvedValue({ ok: false, error: "Could not save.", unresolved: false });
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: false, error: "Could not save." });
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(h.voidEntry).not.toHaveBeenCalled();
  });

  it("a create whose answer was lost is held as partial, and presses again with the SAME key", async () => {
    h.create.mockResolvedValueOnce({ ok: false, error: "Not sure it saved.", unresolved: true });
    expect(await convertAreaToMultiplexAction(INPUT)).toMatchObject({ ok: false, partial: true });
    expect(h.retireBlock).not.toHaveBeenCalled();
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toMatchObject({ ok: true });
    expect(h.create.mock.calls[1]![0].createKey).toBe(h.create.mock.calls[0]![0].createKey);
  });

  it("an old area already retired answers from the key and retires nothing again", async () => {
    world({ deleted_at: "2026-12-01T20:00:00Z", delete_reason: MULTIPLEX_CONVERT_RETIRE_REASON });
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.retireBlock).not.toHaveBeenCalled();
  });

  it("another old area has another key, so a later deliberate conversion cannot replay this one", async () => {
    await convertAreaToMultiplexAction(INPUT);
    world({ id: "old-2222-bbbb" });
    h.blocks["old-2222-bbbb"] = { ...OLD, id: "old-2222-bbbb" };
    await convertAreaToMultiplexAction({ ...INPUT, blockId: "old-2222-bbbb" });
    expect(h.create.mock.calls[0]![0].createKey).not.toBe(h.create.mock.calls[1]![0].createKey);
  });

  it("an area that already has a machine identity is never rewritten", async () => {
    world({ machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: "m1" });
    expect((await convertAreaToMultiplexAction(INPUT)).ok).toBe(false);
    expect(h.create).not.toHaveBeenCalled();
  });

  it("an area of another session is refused", async () => {
    world({ session_id: "other" });
    expect((await convertAreaToMultiplexAction(INPUT)).ok).toBe(false);
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe("a failed read of the legacy area\'s retire state is PARTIAL, never success (HON-8 convert 3bab)", () => {
  it("convert: the read errors after the create and the voids: partial, no success, the new area is reported so a retry finishes", async () => {
    h.retireReadError = true;
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r).toEqual({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true });
    expect(h.retireBlock, "the block was not retired on an unreadable state").not.toHaveBeenCalled();
  });
  it("finish: the same read error is a failure with the 'press again' sentence, not ok", async () => {
    h.retireReadError = true;
    const r = await finishMultiplexSwitchAction({ clientId: "c1", sessionId: "s1", legacyBlockId: OLD.id, twinBlockId: "new-1" });
    expect(r.ok).toBe(false);
    expect(h.retireBlock).not.toHaveBeenCalled();
  });
});

describe("a retry never creates a second area; every key the form sends wins and is validated; the shared fields are an allowlist", () => {
  const SETUP = (el: number) => ({ machineId: "unit-pur", modeKey: "multiplex", idempotencyKey: "browser-key-1", groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: [{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: el }, observationSource: "machine-displayed" }] }] });
  const asMade = () => { h.blocks["new-1"] = { ...OLD, id: "new-1", sort_order: 2, updated_at: "2026-06-02T10:00:00.000Z", machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: "unit-pur", machine_mode_key: "multiplex" }; };
  it("a partial, then an EDIT (a lot typo), then Save again: ONE create in total, the edit lands on the live replacement, and the earlier area ends retired", async () => {
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    expect(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never })).toMatchObject({ ok: false, partial: true });
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-FIXED" }, initialSetup: SETUP(12) as never })).resolves.toMatchObject({ ok: true, newBlockId: "new-1" });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.update.mock.calls[0]![0]).toMatchObject({ blockId: "new-1", probeLotNumber: "LOT-FIXED" });
    expect(h.blocks[OLD.id]!.deleted_at).not.toBeNull();
  });
  it("the same-form retry with nothing changed writes nothing to the replacement", async () => {
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    await convertAreaToMultiplexAction(INPUT);
    asMade();
    h.newEntries = [{ id: "n1", deleted_at: null, hairs_treated: 12, comments: "note", observation_chips: ["Fine hair"] }];
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toMatchObject({ ok: true });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });
  it("changed MultiPlex readings on the retry are a NEW capture on the same area (the group is revised, never a second group); the same readings write nothing; a double press has one key", async () => {
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    asMade();
    h.readings.mockResolvedValue({ ok: true, unitNames: {}, readings: [{ groupKey: "g-1", revision: 1, stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 12 } }] });
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    expect(h.record, "same readings: nothing recorded").not.toHaveBeenCalled();
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(14) as never });
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(14) as never });
    expect(h.record).toHaveBeenCalledTimes(2);
    const [a, b] = h.record.mock.calls.map((c) => c[0]);
    expect(a).toMatchObject({ blockId: "new-1", machineId: "unit-pur", modeKey: "multiplex" });
    expect(a.groups[0]).toMatchObject({ groupKey: "g-1", newGroupRef: null });
    expect(a.idempotencyKey).toMatch(/^mpx-capture-/);
    expect(b.idempotencyKey, "the same payload is the same key: never a duplicate capture").toBe(a.idempotencyKey);
    expect(h.create).toHaveBeenCalledTimes(1);
  });
  it("a claim whose replacement is deleted, or lives in another session, is not adopted: the create runs", async () => {
    h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id, 3), block_id: "elsewhere" }, { idempotency_key: multiplexConvertKey(OLD.id, 2), block_id: "gone" }];
    h.blocks.elsewhere = { ...NEW, id: "elsewhere", session_id: "s2" };
    h.blocks.gone = { ...NEW, id: "gone", deleted_at: "2026-12-01T00:00:00Z" };
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toMatchObject({ ok: true });
    expect(h.create).toHaveBeenCalledTimes(1);
  });
  it("a crafted `shared` with extra keys cannot override the fixed fields; wrong types refuse the whole switch before anything is made", async () => {
    for (const bad of [{ minutesPerformed: "5" }, { areas: "Chin" }, { areas: [{ area: 3 }] }, { readings: { hairsTreated: "x" } }, { probeLotConfirmed: "yes" }, { readings: { observationChips: [1] } }]) {
      const r = await convertAreaToMultiplexAction({ ...INPUT, shared: bad as never });
      expect(r).toMatchObject({ ok: false });
    }
    expect(h.create).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
    await convertAreaToMultiplexAction({ ...INPUT, shared: { clientId: "evil", sessionId: "evil", mode: "thermo", energyLevel: 9, createKey: "mpx-convert-evil", machineIdentity: { machineId: "x" }, minutesPerformed: 7 } as never });
    const c = h.create.mock.calls[0]![0];
    expect(c).toMatchObject({ clientId: "c1", sessionId: "s1", mode: null, energyLevel: null, createKey: multiplexConvertKey(OLD.id), machineIdentity: { machineId: "unit-pur" }, minutesPerformed: 7 });
  });
  it("areas: [] with readings is refused (choose a treatment area); areas: [] with nothing else goes to the create", async () => {
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { areas: [] }, initialSetup: SETUP(12) as never });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Choose a treatment area/) });
    expect(h.create).not.toHaveBeenCalled();
    await convertAreaToMultiplexAction({ ...INPUT, shared: { areas: [] } });
    expect(h.create.mock.calls[0]![0].areas).toEqual([]);
  });
  it("a CLEARED lot drops the link and the confirmation; a CLEARED probe drops the link and the confirmation and keeps the typed lot", async () => {
    h.blocks[OLD.id] = { ...OLD, probe_inventory_item_id: "inv-1", probe_lot_confirmed: true };
    await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "" } });
    expect(h.create.mock.calls[0]![0]).toMatchObject({ probeLotNumber: null, probeInventoryItemId: null, probeLotConfirmed: false });
    h.create.mockClear();
    h.claims = [];
    world({ probe_inventory_item_id: "inv-1", probe_lot_confirmed: true });
    await convertAreaToMultiplexAction({ ...INPUT, shared: { probeOptionKey: "" } });
    expect(h.create.mock.calls[0]![0]).toMatchObject({ probeOptionKey: null, probeLotNumber: "LOT-SYN-77", probeInventoryItemId: null, probeLotConfirmed: false });
  });
  it("a lot over 120 characters is rejected, never truncated; nothing is made and the earlier area stays live", async () => {
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "L".repeat(121) } });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/too long/) });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "L".repeat(120) } })).resolves.toMatchObject({ ok: true });
  });
  it("the version is REQUIRED while the earlier area is live (missing and stale are refused, nothing made); after the retire it is not", async () => {
    for (const expectedUpdatedAt of [undefined, null, "2020-01-01T00:00:00.000Z"]) {
      const r = await convertAreaToMultiplexAction({ ...INPUT, expectedUpdatedAt });
      expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
    }
    expect(h.create).not.toHaveBeenCalled();
    await convertAreaToMultiplexAction(INPUT);
    const { expectedUpdatedAt: _drop, ...noVersion } = INPUT;
    await expect(convertAreaToMultiplexAction(noVersion)).resolves.toMatchObject({ ok: true });
  });
  it("a refusal by the create (an invalid enum, range or probe key) writes nothing and leaves the earlier area live", async () => {
    h.create.mockResolvedValueOnce({ ok: false, error: "That probe is not in the catalog." });
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { probeOptionKey: "nope" } })).resolves.toEqual({ ok: false, error: "That probe is not in the catalog." });
    expect(h.voidEntry).not.toHaveBeenCalled();
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
  });
  it("the inventory link is judged on an INJECTED CLOCK: an item that expires between the two dates keeps the link before, and drops it after (unconfirmed block)", async () => {
    vi.useFakeTimers();
    try {
      for (const [now, link] of [["2026-06-01T00:00:00Z", "inv-1"], ["2026-07-01T00:00:00Z", null]] as const) {
        vi.setSystemTime(new Date(now));
        h.create.mockClear();
        h.claims = [];
        world({ probe_inventory_item_id: "inv-1", probe_lot_confirmed: false });
        h.item = { expiry_date: "2026-06-15" };
        await convertAreaToMultiplexAction(INPUT);
        expect(h.create.mock.calls[0]![0].probeInventoryItemId, now).toBe(link);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("adopt applies only the form's own edits, refuses plainly, and keys captures by revision", () => {
  const SETUP = (el: number) => ({ machineId: "unit-pur", modeKey: "multiplex", idempotencyKey: "browser-key-1", groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: [{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: el }, observationSource: "machine-displayed" }] }] });
  const partialThenReplacement = async (replacement: Record<string, unknown>) => {
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    await convertAreaToMultiplexAction(INPUT);
    h.blocks["new-1"] = { ...OLD, id: "new-1", sort_order: 2, updated_at: "2026-06-02T10:00:00.000Z", machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: "unit-pur", machine_mode_key: "multiplex", ...replacement };
    h.newEntries = [{ id: "n1", deleted_at: null, hairs_treated: 12, comments: "note", observation_chips: ["Fine hair"] }];
    h.update.mockClear();
  };
  it("a lot fixed in the REPLACEMENT's own form is not reverted by a Save from the untouched legacy form", async () => {
    await partialThenReplacement({ probe_lot_number: "LOT-FIXED-ELSEWHERE" });
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toMatchObject({ ok: true });
    expect(h.update, "the form changed nothing from the legacy area").not.toHaveBeenCalled();
  });
  it("a form edit is applied over the replacement's CURRENT values, and keys the form did not change keep them", async () => {
    await partialThenReplacement({ probe_lot_number: "LOT-FIXED-ELSEWHERE" });
    await convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 9 } });
    expect(h.update.mock.calls[0]![0]).toMatchObject({ minutesPerformed: 9, probeLotNumber: "LOT-FIXED-ELSEWHERE" });
  });
  it("a DEFINITIVE update refusal is a plain refusal (no partial, the form stays editable) and a retry still adopts", async () => {
    await partialThenReplacement({});
    h.update.mockResolvedValueOnce({ ok: false, error: "That probe is not in the catalog." });
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 9 } });
    expect(r).toEqual({ ok: false, error: "That probe is not in the catalog." });
    expect(h.create).toHaveBeenCalledTimes(1);
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 9 } })).resolves.toMatchObject({ ok: true });
  });
  it("an UNRESOLVED update answer is partial", async () => {
    await partialThenReplacement({});
    h.update.mockResolvedValueOnce({ ok: false, error: "unsure", unresolved: true });
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 9 } })).resolves.toMatchObject({ ok: false, partial: true });
  });
  it("more than one reading group: refused plainly, nothing recorded, nothing updated, not partial", async () => {
    await partialThenReplacement({});
    h.readings.mockResolvedValue({ ok: true, unitNames: {}, readings: [
      { groupKey: "g-1", revision: 1, stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 12 } },
      { groupKey: "g-2", revision: 1, stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 13 } },
    ] });
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 9 }, initialSetup: SETUP(14) as never });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/more than one set of readings/) });
    expect(r).not.toHaveProperty("partial");
    expect(h.record).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });
  it("A then B then A again is a THIRD capture: the key names the revision it revises", async () => {
    await partialThenReplacement({});
    const at = (el: number, revision: number) => h.readings.mockResolvedValue({ ok: true, unitNames: {}, readings: [{ groupKey: "g-1", revision, stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: el } }] });
    at(12, 1);
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(14) as never });
    at(14, 2);
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    at(12, 3);
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(14) as never });
    const keys = h.record.mock.calls.map((c) => c[0].idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
  });
  it("the generation is derived on the SERVER (one past the highest claimed), never taken from the browser", async () => {
    h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id, 4), block_id: "gone" }];
    h.blocks.gone = { ...NEW, id: "gone", deleted_at: "2026-12-01T00:00:00Z" };
    await convertAreaToMultiplexAction({ ...INPUT, generation: 0 });
    expect(h.create.mock.calls[0]![0].createKey).toBe(multiplexConvertKey(OLD.id, 5));
  });
  it("the lot length limit is measured on the TRIMMED lot", async () => {
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: `  ${"L".repeat(120)}  ` } })).resolves.toMatchObject({ ok: true });
  });
});

describe("finishMultiplexSwitchAction (retire-only)", () => {
  const FIN = { clientId: "c1", sessionId: "s1", legacyBlockId: OLD.id, twinBlockId: "new-1" };
  it("retires ONLY the legacy area, photo-safe, and NEVER creates", async () => {
    await expect(finishMultiplexSwitchAction(FIN)).resolves.toEqual({ ok: true });
    expect(h.create, "a look-alike with no switch started must never get a third area").not.toHaveBeenCalled();
    expect(h.retireBlock).toHaveBeenCalledTimes(1);
    expect(h.blocks["new-1"]!.deleted_at, "the MultiPlex area is untouched").toBeNull();
    expect(h.entries.filter((e) => e.deleted_at === null)).toHaveLength(0);
  });
  it("with the conversion's OWN RECORD, a twin whose areas, probe and lot differ from the legacy area is finished (edits made in the same Save do not strand recovery)", async () => {
    h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id), block_id: "new-1" }];
    h.areas["new-1"] = [{ area: "Lip", laterality: "left" }];
    h.blocks["new-1"]!.probe_key = "sterex-gold-two-piece-f3-long";
    h.blocks["new-1"]!.probe_lot_number = "LOT-TYPED-NOW";
    await expect(finishMultiplexSwitchAction(FIN)).resolves.toEqual({ ok: true });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.retireBlock).toHaveBeenCalledTimes(1);
  });
  it("a later generation's record proves the pair too", async () => {
    h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id, 2), block_id: "new-1" }];
    h.blocks["new-1"]!.probe_lot_number = "OTHER";
    await expect(finishMultiplexSwitchAction(FIN)).resolves.toEqual({ ok: true });
  });
  it.each([
    ["a record that names ANOTHER area", () => { h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id), block_id: "someone-else" }]; }],
    ["a record for ANOTHER legacy area", () => { h.claims = [{ idempotency_key: multiplexConvertKey("another-legacy"), block_id: "new-1" }]; }],
  ])("%s does not prove the pair: a twin that differs in shape is still refused", async (_n, setup) => {
    setup();
    h.blocks["new-1"]!.probe_lot_number = "OTHER";
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: false, error: MULTIPLEX_FINISH_REFUSED });
    expect(h.retireBlock).not.toHaveBeenCalled();
  });
  it("a record never overrides the other checks: a deleted twin, a non-MultiPlex twin and an earlier twin are still refused", async () => {
    h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id), block_id: "new-1" }];
    for (const mutate of [() => { h.blocks["new-1"]!.deleted_at = "x"; }, () => { h.blocks["new-1"]!.machine_mode_key = "other"; }, () => { h.blocks["new-1"]!.sort_order = 0; }]) {
      world(); h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id), block_id: "new-1" }];
      mutate();
      expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: false, error: MULTIPLEX_FINISH_REFUSED });
    }
    expect(h.retireBlock).not.toHaveBeenCalled();
  });
  it.each([
    ["a twin that is deleted", () => { h.blocks["new-1"]!.deleted_at = "x"; }],
    ["a twin that is not native MultiPlex", () => { h.blocks["new-1"]!.machine_mode_key = "other"; }],
    ["a twin of another session", () => { h.blocks["new-1"]!.session_id = "other"; }],
    ["a twin that is EARLIER than the legacy area", () => { h.blocks["new-1"]!.sort_order = 0; }],
    ["a legacy area that already has a machine identity", () => { h.blocks[OLD.id]!.machine_profile_id = "x"; }],
    ["a twin with other body areas", () => { h.areas["new-1"] = [{ area: "Lip", laterality: "left" }]; }],
    ["a twin with another probe", () => { h.blocks["new-1"]!.probe_key = "other"; }],
    ["a twin with another lot", () => { h.blocks["new-1"]!.probe_lot_number = "OTHER"; }],
  ])("refuses %s and changes nothing", async (_n, mutate) => {
    mutate();
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: false, error: MULTIPLEX_FINISH_REFUSED });
    expect(h.voidEntry).not.toHaveBeenCalled();
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });
  it("Willow #1 / stale tab: a legacy area retired by a PLAIN delete keeps its orphan pass untouched: finish refuses, convert refuses before any create", async () => {
    h.blocks[OLD.id]!.deleted_at = "x";
    h.blocks[OLD.id]!.delete_reason = "Removed by the practitioner";
    h.entries = [{ id: "orphan", deleted_at: null, hairs_treated: null, comments: null, observation_chips: null }];
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: false, error: MULTIPLEX_FINISH_REFUSED });
    // A stale panel: refused BEFORE any create, so no MultiPlex area is made and nothing is retired.
    expect(await convertAreaToMultiplexAction(INPUT)).toMatchObject({ ok: false });
    expect(h.create, "no create for an area retired elsewhere").not.toHaveBeenCalled();
    expect(h.voidEntry, "the orphan is not re-stamped with the switch's reason").not.toHaveBeenCalled();
    expect(h.entries[0]!.deleted_at).toBeNull();
  });
  it("Willow #2 (finish): a primary_area-only legacy area with side null finishes against the new area's Chin|not_applicable; a probe typed by hand matches a twin with none", async () => {
    h.blocks[OLD.id]!.side = null;
    h.blocks[OLD.id]!.probe_key = "typed-by-hand";
    h.blocks["new-1"]!.probe_key = null;
    h.areas[OLD.id] = [];
    h.areas["new-1"] = [{ area: "Chin", laterality: "not_applicable" }];
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: true });
  });
  it("P3-c: a legacy area ALREADY retired still gets its cleanup: a live late pass is voided, the block is not retired again", async () => {
    h.blocks[OLD.id]!.deleted_at = "x";
    h.blocks[OLD.id]!.delete_reason = MULTIPLEX_CONVERT_RETIRE_REASON;
    h.entries.push({ id: "late", deleted_at: null, hairs_treated: null, comments: null, observation_chips: null });
    h.entries.forEach((e) => { if (e.id !== "late") e.deleted_at = "x"; });
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: true });
    expect(h.entries.find((e) => e.id === "late")!.deleted_at).not.toBeNull();
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });
  it("a legacy area already retired with nothing left to clean is a harmless no-op", async () => {
    h.blocks[OLD.id]!.deleted_at = "x";
    h.blocks[OLD.id]!.delete_reason = MULTIPLEX_CONVERT_RETIRE_REASON;
    h.entries.forEach((e) => { e.deleted_at = "x"; });
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: true });
    expect(h.voidEntry).not.toHaveBeenCalled();
    expect(h.retireBlock).not.toHaveBeenCalled();
  });
  it("refuses the same area as legacy and twin", async () => {
    expect((await finishMultiplexSwitchAction({ ...FIN, twinBlockId: OLD.id })).ok).toBe(false);
    expect(h.retireBlock).not.toHaveBeenCalled();
  });
});
