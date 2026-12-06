import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-8: convertAreaToMultiplexAction composes the identity-carrying create, then a PHOTO-SAFE ATOMIC retire (0411). The safety properties are about ORDER and
// RETRY, so they are pinned here with the commands faked over a small in-memory chart:
//   * the retire NEVER uses the 0123 area-remove (it voids block-scoped photos, and a photo added after a count of 0 would be lost): one command checks the version and
//     the seen pass set under the area's lock, then voids exactly the seen passes and retires the block alone, all or nothing;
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
  /** The machine-settings captures on the earlier area (0223: immutable, never voided, so every one is live). */
  captures: [] as string[],
  capturesError: false,
  newEntries: null as null | Array<Record<string, unknown>>,
  images: 0,
  hook: null as null | (() => void),
  madeError: false,
  rpcError: false,
  itemLot: "LOT-SYN-77" as string | null,
  item: {} as Record<string, unknown>,
  areas: {} as Record<string, Array<{ area: string; laterality: string }>>,
  claims: [] as Array<{ idempotency_key: string; block_id: string }>,
  digests: {} as Record<string, string>,
  rev: 1,
  claimsError: false,
}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { active: true }, studio: { id: "st1" } }) }));
vi.mock("@/lib/sessions/session-lineage", () => ({ assertSessionForClient: async () => undefined, SessionLineageError: class extends Error {} }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => ({ createTreatmentAreaWithEntryAction: h.create, softDeleteSessionBlockAction: h.retireBlock, updateTreatmentAreaWithEntryAction: h.update }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({ readingsForBlockAction: h.readings, recordSetupSubmissionAction: h.record }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", () => ({ deleteElectrolysisEntryAction: h.voidEntry }));
// THE ATOMIC RETIRE COMMAND (retire_multiplex_legacy_area), modelled as ONE transaction over the in-memory chart: `h.hook` is a concurrent write that committed before the command took
// its row lock (after the press's last read). Under the lock: ANY machine-settings capture on the area is 'has_captures' and writes nothing; a moved version, a machine identity, or a live
// pass outside the seen set is 'changed' and writes nothing; otherwise exactly the seen passes are voided (h.voidEntry) and the block is retired (h.retireBlock), and ANY failure rolls every
// write back. An area already retired by this switch is 'already_retired', untouched.
async function retireCommand(a: { p_session_id: string; p_client_id: string; p_block_id: string; p_expected_updated_at: string | null; p_seen_pass_ids: string[] | null; p_reason: string }) {
  const k = h.hook; h.hook = null; k?.();
  if (h.rpcError) return { data: null, error: { message: "connection reset" } };
  const b = h.blocks[a.p_block_id];
  if (!b || b.session_id !== a.p_session_id) return { data: null, error: { message: "Block does not belong to this session." } };
  if (b.deleted_at !== null) return { data: b.delete_reason === a.p_reason ? "already_retired" : "changed", error: null };
  if (h.captures.length > 0) return { data: "has_captures", error: null };
  if (b.machine_profile_id !== null || b.studio_machine_id !== null || !a.p_expected_updated_at || b.updated_at !== a.p_expected_updated_at) return { data: "changed", error: null };
  const seen = new Set(a.p_seen_pass_ids ?? []);
  const live = h.entries.filter((e) => e.deleted_at === null);
  if (live.some((e) => !seen.has(String(e.id)))) return { data: "changed", error: null };
  const before = { entries: h.entries.map((e) => ({ ...e })), block: { ...b } };
  try {
    for (const e of live) {
      const f = new FormData();
      f.set("id", String(e.id)); f.set("session_id", a.p_session_id); f.set("client_id", a.p_client_id); f.set("reason", a.p_reason);
      await h.voidEntry(f);
    }
    const r = await h.retireBlock({ clientId: a.p_client_id, sessionId: a.p_session_id, blockId: a.p_block_id, reason: a.p_reason });
    if (!r?.ok) throw new Error(r?.error ?? "retire failed");
  } catch (err) {
    h.entries = before.entries;
    h.blocks[a.p_block_id] = before.block;
    return { data: null, error: { message: err instanceof Error ? err.message : String(err) } };
  }
  return { data: "retired", error: null };
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown>) => (name === "retire_multiplex_legacy_area" ? retireCommand(args as never) : { data: null, error: { message: `unexpected rpc ${name}` } }),
    from: (t: string) => {
      const st: { id?: string; ids?: string[]; live?: boolean; sess?: string; cols?: string; like?: string; blk?: string } = {};
      const q: Record<string, unknown> = {};
      for (const m of ["order", "limit", "or"]) q[m] = () => q;
      q.select = (c?: string) => { st.cols = c; return q; };
      q.eq = (c: string, v: string) => { if (c === "id") st.id = v; if (c === "session_id") st.sess = v; if (c === "session_block_id") st.ids = [v]; if (c === "block_id") st.blk = v; return q; };
      q.in = (_c: string, v: string[]) => { st.ids = v; return q; };
      q.is = () => { st.live = true; return q; };
      q.like = (_c: string, v: string) => { st.like = v; return q; };
      q.maybeSingle = async () => (t === "record_keeping_sterile_items" ? { data: h.itemLot === null ? null : { lot_number: h.itemLot, probe_key: "sterex-gold-two-piece-f3-short", expiry_date: null, date_discarded: null, ...h.item }, error: null } : h.madeError && st.id === "new-1" ? { data: null, error: { message: "rls" } } : { data: t === "session_blocks" ? (h.blocks[st.id ?? ""] ?? null) : null, error: null });
      q.then = (res: (v: unknown) => unknown) => {
        if (t === "treatment_area_create_claims" && h.claimsError) return res({ data: null, error: { message: "rls" } });
        if (t === "treatment_area_create_claims") return res({ data: h.claims.filter((c) => !st.like || c.idempotency_key.startsWith(st.like.replace(/%$/, ""))), error: null });
        if (t === "session_blocks") return res({ data: (st.ids ?? []).map((i) => h.blocks[i]).filter((b) => b && (st.sess === undefined || b.session_id === st.sess)), error: null });
        if (t === "treatment_images") return res({ data: [], count: h.images, error: null });
        if (t === "treatment_setup_captures") return res(h.capturesError ? { data: null, error: { message: "rls" } } : { data: h.captures.map((id) => ({ id })), error: null });
        if (t === "session_block_areas") return res({ data: st.ids ? st.ids.flatMap((i) => (h.areas[i] ?? [{ area: "Chin", laterality: "left" }]).map((a) => ({ session_block_id: i, ...a }))) : [{ area: "Chin", laterality: "left", display_order: 0 }], error: null });
        if (st.blk === "new-1" && h.newEntries) return res({ data: h.newEntries, error: null });
        return res({ data: st.live ? h.entries.filter((e) => e.deleted_at === null) : h.entries, error: null });
      };
      return q;
    },
  }),
}));

import { normalizeClinicalResponse, normalizeAreaSet, normalizedComments, normalizedChips } from "@/lib/sessions/area-normalize";

const { convertAreaToMultiplexAction, areaPhotoCountAction, finishMultiplexSwitchAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions");
const { MULTIPLEX_CONVERT_RETIRE_REASON, multiplexConvertKey, multiplexConvertPhotosLine, MULTIPLEX_CONVERT_FAILED, MULTIPLEX_CONVERT_PARTIAL, MULTIPLEX_CONVERT_NEW_AREA_REMOVED, MULTIPLEX_CONVERT_CHANGED, MULTIPLEX_CONVERT_UNKNOWN, MULTIPLEX_FINISH_REFUSED } = await import("@/lib/machines/multiplex-convert");

const OLD: Record<string, unknown> & { id: string } = {
  id: "old-1111-aaaa", session_id: "s1", updated_at: "2026-06-01T10:00:00.000Z", sort_order: 1, primary_area: "Chin", side: "left", deleted_at: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null, minutes_performed: 15,
  probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "LOT-SYN-77", probe_inventory_item_id: null, probe_lot_confirmed: true,
  tolerance_rating: 3, reaction_type: null, reaction_notes: null, caution_for_next_session: false, caution_note: null, numbing_status: null, numbing_notes: null,
};
const NEW = { id: "new-1", session_id: "s1", updated_at: "2026-06-02T10:00:00.000Z", sort_order: 2, deleted_at: null, probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "LOT-SYN-77", primary_area: "Chin", side: "left", machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: "unit-pur", machine_mode_key: "multiplex" };
const INPUT = { clientId: "c1", sessionId: "s1", blockId: OLD.id, multiplexDeviceId: "unit-pur", expectedUpdatedAt: "2026-06-01T10:00:00.000Z", legacyPassIds: ["e1", "e2"] };
function world(over: Record<string, unknown> = {}, images = 0) {
  h.blocks = { [OLD.id]: { ...OLD, ...over }, "new-1": { ...NEW } };
  h.images = images;
  h.captures = [];
  h.capturesError = false;
  h.entries = [
    { id: "e1", deleted_at: null, hairs_treated: 12, comments: "note", observation_chips: ["Fine hair"] },
    { id: "e2", deleted_at: null, hairs_treated: null, comments: null, observation_chips: null },
  ];
}
// What the database command leaves on the area it writes: the shared columns, the body areas, the first pass's values and (when readings ride along) the reading group's first revision.
function materialize(a: Record<string, unknown>, bump = false) {
  if (!h.blocks["new-1"]) return;
  const r = (a.readings ?? {}) as { hairsTreated?: number | null; comments?: string | null; observationChips?: string[] | null };
  // THE REAL NORMALIZERS, not a copy of the fields: a fake that stores what it was given agrees with any comparison, which is how an empty numbing note slipped past. These are the functions
  // the create command's server action runs before it writes (lib/sessions/area-normalize.ts), so a field the real create transforms is transformed here too.
  const clin = normalizeClinicalResponse({
    toleranceRating: (a.toleranceRating as number | null) ?? null, reactionType: (a.reactionType as string | null) ?? null, reactionNotes: (a.reactionNotes as string | null) ?? null,
    cautionForNextSession: Boolean(a.cautionForNextSession), cautionNote: (a.cautionNote as string | null) ?? null, numbingStatus: (a.numbingStatus as string | null) ?? null, numbingNotes: (a.numbingNotes as string | null) ?? null,
  });
  const c = clin.ok ? clin.columns : { tolerance_rating: null, reaction_type: null, reaction_notes: null, caution_for_next_session: false, caution_note: null, numbing_status: null, numbing_notes: null };
  const lot = typeof a.probeLotNumber === "string" && a.probeLotNumber.trim() ? a.probeLotNumber.trim() : null;
  const areaSet = normalizeAreaSet((a.areas as Array<{ area: string; laterality: string }>) ?? []);
  h.blocks["new-1"] = {
    ...h.blocks["new-1"], minutes_performed: a.minutesPerformed ?? null, probe_key: a.probeOptionKey ?? null, probe_lot_number: lot,
    probe_inventory_item_id: a.probeInventoryItemId ?? null, probe_lot_confirmed: Boolean(a.probeLotConfirmed) && lot !== null, tolerance_rating: c.tolerance_rating, reaction_type: c.reaction_type,
    reaction_notes: c.reaction_notes, caution_for_next_session: c.caution_for_next_session, caution_note: c.caution_note, numbing_status: c.numbing_status, numbing_notes: c.numbing_notes,
    ...(bump ? { updated_at: `bumped-${Date.now()}-${Math.random()}` } : {}),
  };
  // THE AREA'S OWN FREE TEXT (HON-8). The create stores the detail, name and notes it is given. The update stores the detail it is given (the edit form always sends the stored
  // one, so an update WITHOUT it clears it, exactly as the real update does) and never writes the name or notes. The stored-row rule for a detail beside area rows is pinned
  // separately against block-actions.ts (tests/app/sessions/area-free-text-carried.test.ts).
  const free = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  h.blocks["new-1"]!.custom_area_detail = free(a.customAreaDetail);
  if (!bump) {
    h.blocks["new-1"]!.block_name = free(a.blockName);
    h.blocks["new-1"]!.block_notes = free(a.blockNotes);
  }
  h.areas["new-1"] = areaSet.ok ? areaSet.value : [];
  h.newEntries = [{ id: "n1", deleted_at: null, hairs_treated: r.hairsTreated ?? null, comments: normalizedComments(r), observation_chips: normalizedChips(r) }];
  const groups = (a.initialSetup as { groups?: Array<{ readings: Array<{ stageKey: string | null; fieldKey: string; value: unknown }> }> } | undefined)?.groups ?? [];
  if (groups.length > 0) setReadings(groups.flatMap((g) => g.readings), 1);
}
function setReadings(rows: Array<{ stageKey: string | null; fieldKey: string; value: unknown }>, revision: number) {
  h.readings.mockResolvedValue({ ok: true, unitNames: {}, readings: rows.map((x) => ({ groupKey: "g-1", revision, stageKey: x.stageKey, fieldKey: x.fieldKey, value: x.value })) });
}
beforeEach(() => {
  vi.clearAllMocks();
  h.hook = null;
  h.madeError = false;
  h.claims = [];
  h.claimsError = false;
  h.newEntries = null;
  h.rpcError = false;
  h.itemLot = "LOT-SYN-77";
  h.item = {};
  h.areas = {};
  // The keyed create records its claim (key -> the area it made) AND the area's content, as the database command does in the same transaction. A replay of the same key answers with the
  // area already made when the payload is the same, and is refused when it is not (the command digests the payload).
  h.digests = {};
  h.create.mockImplementation(async (a: Record<string, unknown> & { createKey?: string; initialSetup?: { idempotencyKey: string } }) => {
    const key = a.initialSetup?.idempotencyKey ?? a.createKey;
    const digest = JSON.stringify({ ...a, createKey: undefined, initialSetup: a.initialSetup ? { ...a.initialSetup, idempotencyKey: undefined } : undefined });
    if (key && h.claims.some((c) => c.idempotency_key === key)) {
      return h.digests[key] === digest ? { ok: true, block: { id: h.claims.find((c) => c.idempotency_key === key)!.block_id } } : { ok: false, error: "That save key was already used for different details." };
    }
    if (key) {
      h.claims.push({ idempotency_key: key, block_id: "new-1" });
      h.digests[key] = digest;
    }
    materialize(a);
    return { ok: true, block: { id: "new-1" } };
  });
  // The real command compares the version it is sent with the row's own: a write based on a stale version is refused and writes nothing.
  h.update.mockImplementation(async (a: Record<string, unknown>) => {
    if (a.expectedUpdatedAt !== undefined && a.expectedUpdatedAt !== h.blocks["new-1"]?.updated_at) return { ok: false, error: "This settings block was changed elsewhere. Reload the session and re-apply your edit." };
    materialize(a, true);
    return { ok: true, block: { id: "new-1" } };
  });
  h.readings.mockResolvedValue({ ok: true, readings: [], unitNames: {} });
  h.rev = 1;
  h.record.mockImplementation(async (a: { groups: Array<{ readings: Array<{ stageKey: string | null; fieldKey: string; value: unknown }> }> }) => { h.rev += 1; setReadings(a.groups.flatMap((g) => g.readings), h.rev); return { ok: true }; });
  h.voidEntry.mockImplementation(async (f: FormData) => {
    const e = h.entries.find((x) => x.id === f.get("id"));
    if (!e || e.deleted_at) throw new Error("This pass has already been removed.");
    e.deleted_at = "now";
  });
  h.retireBlock.mockImplementation(async (a: { blockId: string; reason?: string }) => {
    const k = h.hook; h.hook = null; k?.();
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
  it("with those edits, a retire failure then Save again (same form, no token) finishes the retire: one create, the replacement already holds the form, nothing is rewritten", async () => {
    const edited = { ...INPUT, shared: { areas: [{ area: "Lip", laterality: "left" }], probeLotNumber: "LOT-TYPED-NOW" } };
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    expect(await convertAreaToMultiplexAction(edited as never)).toMatchObject({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true });
    await expect(convertAreaToMultiplexAction(edited as never)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.update).not.toHaveBeenCalled();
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
    h.claims = [];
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
      h.claims = [];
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
    expect(first).toMatchObject({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true, replacementToken: expect.any(String) });
    expect(h.retireBlock, "the block is only retired after every pass is voided").not.toHaveBeenCalled();
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create, "the retry finds the live claimed replacement: it never creates again").toHaveBeenCalledTimes(1);
    expect(h.retireBlock).toHaveBeenCalledTimes(1);
  });

  it("a block retire that fails after the passes are voided says to press again; the retry finishes it", async () => {
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    expect(await convertAreaToMultiplexAction(INPUT)).toMatchObject({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true, replacementToken: expect.any(String) });
    await expect(convertAreaToMultiplexAction(INPUT)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.retireBlock).toHaveBeenCalledTimes(2);
  });

  // THE RETIREMENT RACE (HON-8, 4 Dec): another tab's write lands AFTER the press's last read and before the retire. It must stay visible: the switch stops and asks for a reload,
  // and NOTHING is voided or hidden (not the other tab's work, not the passes the press saw, not the block).
  const late = () => { h.entries.push({ id: "late", deleted_at: null, hairs_treated: 55, comments: null, observation_chips: null }); };
  const liveIds = () => h.entries.filter((e) => e.deleted_at === null).map((e) => e.id).sort();
  it("RACE: a pass another tab adds after the press's last read is refused with the reload message; the pass, the seen passes and the area all stay live", async () => {
    h.hook = late;
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: false, error: "This area changed elsewhere. Reload, then make changes in the new MultiPlex area." });
    expect(h.hook, "the other tab's write happened inside the press").toBeNull();
    expect(liveIds()).toEqual(["e1", "e2", "late"]);
    expect(h.blocks[OLD.id]!.deleted_at, "the earlier area is not hidden").toBeNull();
  });
  it("RACE: an edit to the earlier area by another tab after the press's last read is refused with the reload message; nothing is voided or hidden", async () => {
    h.hook = () => { h.blocks[OLD.id]!.updated_at = "2026-06-01T10:09:00.000Z"; h.blocks[OLD.id]!.minutes_performed = 33; };
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: false, error: "This area changed elsewhere. Reload, then make changes in the new MultiPlex area." });
    expect(h.hook).toBeNull();
    expect(liveIds()).toEqual(["e1", "e2"]);
    expect(h.blocks[OLD.id]).toMatchObject({ deleted_at: null, minutes_performed: 33 });
  });
  it("RACE: Finish (the pending banner) with a pass another tab adds after Finish's last read is refused; everything stays live", async () => {
    h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id), block_id: "new-1" }];
    h.hook = late;
    const r = await finishMultiplexSwitchAction({ clientId: "c1", sessionId: "s1", legacyBlockId: OLD.id, twinBlockId: "new-1", legacyUpdatedAt: OLD.updated_at as string, legacyPassIds: ["e1", "e2"] });
    expect(r).toEqual({ ok: false, error: "This area changed elsewhere. Reload, then make changes in the new MultiPlex area." });
    expect(h.hook).toBeNull();
    expect(liveIds()).toEqual(["e1", "e2", "late"]);
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
  });
  // MACHINE SETTINGS (0223 captures) ON THE EARLIER AREA: a legacy area never shows them, so an area holding ANY is never switched. The refusal names the condition and never says
  // "reload" (a reload shows the same area and the same refusal), and it is NOT the "changed elsewhere" message.
  const HAS_CAPTURES_UNCHANGED = "This area has recorded machine settings, so it can't be switched to MultiPlex. It stays as it is. Nothing was changed.";
  const HAS_CAPTURES_KEPT = "This area has recorded machine settings, so it can't be switched to MultiPlex. It stays as it is, and the new MultiPlex area is kept.";
  it("an area that ALREADY holds machine settings when the page loads is refused before anything is made: nothing created, voided or retired", async () => {
    h.captures = ["cap-1"];
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: false, error: HAS_CAPTURES_UNCHANGED });
    expect(h.create, "no MultiPlex area is made").not.toHaveBeenCalled();
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(liveIds()).toEqual(["e1", "e2"]);
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
  });
  it("a capture read that FAILS refuses before anything is made (fail closed)", async () => {
    h.capturesError = true;
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: false, error: MULTIPLEX_CONVERT_FAILED });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
  });
  it("RACE: machine settings another tab records on the earlier area after the press's last read: the retire command refuses (has_captures); the area and its passes stay live", async () => {
    h.hook = () => { h.captures.push("cap-late"); };
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: false, error: HAS_CAPTURES_KEPT });
    expect(h.hook).toBeNull();
    expect(h.captures).toEqual(["cap-late"]);
    expect(liveIds(), "nothing was voided").toEqual(["e1", "e2"]);
    expect(h.blocks[OLD.id]!.deleted_at, "the earlier area is not hidden").toBeNull();
  });
  it("RACE on a retry (the replacement already exists): a capture landing before the retire is refused with the same message, not 'changed elsewhere' or 'press again'", async () => {
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    expect(await convertAreaToMultiplexAction(INPUT)).toMatchObject({ ok: false, partial: true });
    h.hook = () => { h.captures.push("cap-late"); };
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: false, error: HAS_CAPTURES_KEPT });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(liveIds()).toEqual(["e1", "e2"]);
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
  });
  it("RACE: Finish with machine settings another tab records after Finish's last read is refused with the same message; everything stays visible", async () => {
    h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id), block_id: "new-1" }];
    h.hook = () => { h.captures.push("cap-late"); };
    const r = await finishMultiplexSwitchAction({ clientId: "c1", sessionId: "s1", legacyBlockId: OLD.id, twinBlockId: "new-1", legacyUpdatedAt: OLD.updated_at as string, legacyPassIds: ["e1", "e2"] });
    expect(r).toEqual({ ok: false, error: HAS_CAPTURES_KEPT });
    expect(h.hook).toBeNull();
    expect(liveIds()).toEqual(["e1", "e2"]);
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
  });
  it("Finish on an area that already holds machine settings is refused with the same message (no reload loop)", async () => {
    h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id), block_id: "new-1" }];
    h.captures = ["cap-1"];
    const r = await finishMultiplexSwitchAction({ clientId: "c1", sessionId: "s1", legacyBlockId: OLD.id, twinBlockId: "new-1", legacyUpdatedAt: OLD.updated_at as string, legacyPassIds: ["e1", "e2"] });
    expect(r).toEqual({ ok: false, error: HAS_CAPTURES_KEPT });
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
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
    expect(r).toEqual({ ok: false, error: MULTIPLEX_CONVERT_UNKNOWN, partial: true, unresolved: true });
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
  it("the retire command FAILS (it rolled back): partial with a version, nothing voided or retired; the retry runs it again and finishes", async () => {
    h.rpcError = true;
    expect(await convertAreaToMultiplexAction(INPUT)).toMatchObject({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true, replacementToken: expect.any(String) });
    expect(h.blocks[OLD.id]!.deleted_at, "the earlier area is live").toBeNull();
    expect(h.entries.filter((e) => e.deleted_at === null), "no pass was voided").toHaveLength(2);
    h.rpcError = false;
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.blocks[OLD.id]!.deleted_at).not.toBeNull();
    expect(h.entries.filter((e) => e.deleted_at === null)).toHaveLength(0);
  });
  it("a bundle from before this change sends no pass ids: the reload message, and nothing is created, voided or retired", async () => {
    const r = await convertAreaToMultiplexAction({ ...INPUT, legacyPassIds: undefined } as never);
    expect(r).toEqual({ ok: false, error: "This page is out of date. Reload, then try again." });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.retireBlock).not.toHaveBeenCalled();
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

describe("a FAILED retire command is PARTIAL, never success, and writes nothing (HON-8 convert 3bab; atomic since 0411)", () => {
  it("convert: the command errors after the create: partial, no success, the new area is reported so a retry finishes; nothing voided or retired", async () => {
    h.rpcError = true;
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r).toMatchObject({ ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true, replacementToken: expect.any(String) });
    expect(h.retireBlock, "the block was not retired").not.toHaveBeenCalled();
    expect(h.entries.filter((e) => e.deleted_at === null)).toHaveLength(2);
  });
  it("finish: the same error is a failure with the 'press again' sentence, not ok, and nothing is voided", async () => {
    h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id), block_id: "new-1" }];
    h.rpcError = true;
    const r = await finishMultiplexSwitchAction({ clientId: "c1", sessionId: "s1", legacyBlockId: OLD.id, twinBlockId: "new-1", legacyUpdatedAt: OLD.updated_at as string, legacyPassIds: ["e1", "e2"] });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/Press Remove this earlier area again/) });
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(h.entries.filter((e) => e.deleted_at === null)).toHaveLength(2);
  });
});

describe("a retry never creates a second area; every key the form sends wins and is validated; the shared fields are an allowlist", () => {
  const SETUP = (el: number) => ({ machineId: "unit-pur", modeKey: "multiplex", idempotencyKey: "browser-key-1", groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: [{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: el }, observationSource: "machine-displayed" }] }] });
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

describe("recovery after an interrupted Save: the replacement's version token", () => {
  const SETUP = (el: number) => ({ machineId: "unit-pur", modeKey: "multiplex", idempotencyKey: "browser-key-1", groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: [{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: el }, observationSource: "machine-displayed" }] }] });
  const failRetire = (times = 1) => { for (let i = 0; i < times; i++) h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" })); };
  const tokenOf = (r: unknown) => (r as { replacementToken?: string }).replacementToken;
  const liveMade = () => Object.values(h.blocks).filter((b) => b.machine_profile_id === "dectro-apilus:xcell-pur" && b.deleted_at === null).length;

  it("every partial result names the replacement's version; a successful result carries none", async () => {
    failRetire();
    const first = await convertAreaToMultiplexAction(INPUT);
    expect(first).toMatchObject({ ok: false, partial: true });
    expect(tokenOf(first)).toMatch(/^v2:[0-9a-f]{32}$/);
    expect(await convertAreaToMultiplexAction(INPUT)).toEqual({ ok: true, newBlockId: "new-1" });
  });
  it("(a) the same form again, with or without the token: the replacement already holds it, nothing is written, the retire finishes", async () => {
    failRetire(2);
    const first = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never, replacementToken: tokenOf(first) });
    await expect(convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never })).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.update).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(liveMade()).toBe(1);
  });
  it("(b) A, then B, then A again on the LOT: each press applies the FULL form with the version the last answer named; the final replacement equals the form and the earlier area is retired", async () => {
    failRetire(2);
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-A" } }));
    const r2 = await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-B" }, replacementToken: t1 });
    expect(h.blocks["new-1"]!.probe_lot_number).toBe("LOT-B");
    const t2 = tokenOf(r2);
    expect(t2, "a new version after a write").toBeTruthy();
    expect(t2).not.toBe(t1);
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-A" }, replacementToken: t2 })).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.blocks["new-1"]!.probe_lot_number).toBe("LOT-A");
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.blocks[OLD.id]!.deleted_at).not.toBeNull();
    expect(liveMade()).toBe(1);
  });
  it("(b) A, B, A, B again on the READINGS: three captures with three DIFFERENT keys (the key names the revision it revises), the final latest reading is the form's", async () => {
    failRetire(3);
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    const t2 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(14) as never, replacementToken: t1 }));
    const t3 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never, replacementToken: t2 }));
    await expect(convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(14) as never, replacementToken: t3 })).resolves.toMatchObject({ ok: true });
    expect(h.record).toHaveBeenCalledTimes(3);
    const keys = h.record.mock.calls.map((c) => c[0].idempotencyKey);
    expect(new Set(keys).size, "the first and the last capture carry the same readings and must not share a key").toBe(3);
    expect(h.record.mock.calls[0]![0].groups[0]).toMatchObject({ groupKey: "g-1", newGroupRef: null });
    const latest = (await h.readings()).readings as Array<{ revision: number; value: { value: number } }>;
    expect(latest.map((r) => r.value.value)).toEqual([14]);
    expect(h.create).toHaveBeenCalledTimes(1);
  });
  it("readings B were recorded ELSEWHERE and this is the legacy form's A with NO token: refused as changed, no capture, the replacement is not overwritten", async () => {
    failRetire();
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    setReadings([{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 14 } }], 2);
    const r = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/already made and differs/) });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at, "the earlier area is still there").toBeNull();
  });
  it("the practitioner CLEARS every reading after a partial: the retry (with or without the version) is refused, nothing is written, the replacement keeps its readings and the earlier area stays", async () => {
    failRetire(1);
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    // With the version: refused for the readings, and the version it was sent comes back. Without one: refused as already made, handed NO version (a reload is needed).
    const withToken = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: null, replacementToken: t1 });
    expect(withToken, "never finishes while keeping readings the form no longer has").toMatchObject({ ok: false, error: expect.stringMatching(/readings/i), replacementToken: t1 });
    const tokenless = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: null });
    expect(tokenless).toEqual({ ok: false, error: expect.stringMatching(/already made and differs.*[Rr]eload/) });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at, "the earlier area is still there").toBeNull();
    expect(liveMade()).toBe(1);
  });
  it("partial, ANOTHER TAB edits the replacement, the form clears every reading: refused as changed elsewhere with NO fresh version, and putting the readings back is still refused; nothing is written", async () => {
    failRetire(1);
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    h.blocks["new-1"]!.probe_lot_number = "LOT-FROM-THE-OTHER-TAB";
    const cleared = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: null, replacementToken: t1 });
    expect(cleared).toEqual({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
    expect(tokenOf(cleared), "a stale form is never handed the replacement's current version").toBeUndefined();
    const back = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never, replacementToken: t1 });
    expect(back).toEqual({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(h.blocks["new-1"]!.probe_lot_number).toBe("LOT-FROM-THE-OTHER-TAB");
    expect(h.blocks[OLD.id]!.deleted_at, "the earlier area is still there").toBeNull();
  });
  it("a SINGLE-FIELD removal is refused like a clear: the capture cannot express it, nothing is written, the version it was sent comes back", async () => {
    failRetire(1);
    const two = { ...SETUP(12), groups: [{ ...(SETUP(12) as { groups: Array<Record<string, unknown>> }).groups[0], readings: [{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 12 } }, { stageKey: null, fieldKey: "frequency", value: { kind: "value", value: 1.85 } }] }] };
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: two as never }));
    const r = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never, replacementToken: t1 });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/readings/i), replacementToken: t1 });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
  });
  it("a form that sends numbingNotes:\"\" (the create stores null): an unchanged retry after a lost answer is EQUAL, writes nothing and finishes (thread 4795611626)", async () => {
    const real = h.create.getMockImplementation()!;
    h.create.mockImplementationOnce(async (a: never) => { await real(a); return { ok: false, error: "network", unresolved: true }; });
    const form = { ...INPUT, shared: { numbingStatus: "used", numbingNotes: "", reactionNotes: "  ", cautionNote: "", probeLotNumber: "  LOT-SYN-77 " }, initialSetup: SETUP(12) as never };
    await convertAreaToMultiplexAction(form);
    expect(h.blocks["new-1"]!.numbing_notes, "the real normalizer stored null").toBeNull();
    await expect(convertAreaToMultiplexAction(form)).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(liveMade()).toBe(1);
  });
  it("the first-ever MultiPlex save with no registered machine (the sentinel route): a retry records the capture against the REPLACEMENT'S stored machine, never the sentinel, and never calls the create (thread 4795611634)", async () => {
    failRetire(2);
    const sentinel = { ...INPUT, multiplexDeviceId: "unspecified:xcell-pur" };
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...sentinel, initialSetup: SETUP(12) as never }));
    h.create.mockClear();
    const r = await convertAreaToMultiplexAction({ ...sentinel, initialSetup: SETUP(14) as never, replacementToken: t1 });
    expect(r).toMatchObject({ ok: false, partial: true });
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.record.mock.calls[0]![0]).toMatchObject({ machineId: "unit-pur", modeKey: "multiplex" });
    expect(h.create, "a retry never creates, so it never resolves or writes a machine").not.toHaveBeenCalled();
  });
  it("a replacement with no machine identity is refused: nothing is written", async () => {
    failRetire(1);
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    h.blocks["new-1"]!.studio_machine_id = null;
    const r = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(14) as never, replacementToken: t1 });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/no machine recorded/) });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });
  it("TWO TABS press at once with the SAME version and DIFFERENT forms: exactly one applies; the other is refused as changed elsewhere with no version; one replacement", async () => {
    failRetire(1);
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    h.update.mockClear();
    const [a, b] = await Promise.all([
      convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-TAB-A" }, initialSetup: SETUP(12) as never, replacementToken: t1 }),
      convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-TAB-B" }, initialSetup: SETUP(12) as never, replacementToken: t1 }),
    ]);
    const results = [a, b];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const refused = results.find((r) => !r.ok)!;
    expect(refused).toEqual({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
    expect(["LOT-TAB-A", "LOT-TAB-B"]).toContain(h.blocks["new-1"]!.probe_lot_number);
    expect(liveMade()).toBe(1);
    expect(h.claims).toHaveLength(1);
  });
  it("the readings moved between the read and the capture (another tab captured): nothing is recorded and no version is handed back", async () => {
    failRetire(1);
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    // The first read sees revision 1; by the time of the re-check another tab has recorded revision 2.
    h.update.mockImplementationOnce(async () => { setReadings([{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 99 } }], 2); return { ok: true, block: { id: "new-1" } }; });
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-X" }, initialSetup: SETUP(14) as never, replacementToken: t1 });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
  });
  it("FIRST PRESS fixture: the create is called with exactly this input (a canon refactor must not change what the first press sends)", async () => {
    await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: " LOT-SYN-77 ", numbingStatus: "used", numbingNotes: "cream" }, initialSetup: SETUP(12) as never });
    expect(JSON.parse(JSON.stringify(h.create.mock.calls[0]![0]))).toMatchSnapshot();
  });
  // A TOKEN MAY ONLY BE HANDED OUT FOR STATE THIS ATTEMPT CONFIRMED (Codex 4796470050): another tab's edit that lands while the retire runs must not be covered by the token a failed retire returns.
  const retireFailsAfterOtherTabEdit = () => h.retireBlock.mockImplementationOnce(async () => { h.blocks["new-1"]!.probe_lot_number = "LOT-OTHER-TAB"; return { ok: false, error: "nope" }; });
  it("FIRST press: another tab edits the replacement while the retire runs and the retire fails: NO token, changed elsewhere; the next Save is refused and overwrites nothing", async () => {
    retireFailsAfterOtherTabEdit();
    const first = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    expect(first).toEqual({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
    h.update.mockClear();
    const next = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    expect(next).toMatchObject({ ok: false, error: expect.stringMatching(/already made and differs/) });
    expect(tokenOf(next)).toBeUndefined();
    expect(h.update).not.toHaveBeenCalled();
    expect(h.blocks["new-1"]!.probe_lot_number, "the other tab's edit survives").toBe("LOT-OTHER-TAB");
  });
  it("RETRY (finish path): another tab edits while the retire runs and the retire fails: NO token; pressing with the version the form already held is refused as stale", async () => {
    failRetire();
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    retireFailsAfterOtherTabEdit();
    const r = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never, replacementToken: t1 });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
    h.update.mockClear();
    const next = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never, replacementToken: t1 });
    expect(next).toEqual({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.blocks["new-1"]!.probe_lot_number).toBe("LOT-OTHER-TAB");
  });
  it("RETRY (apply path): the form's edit is applied, another tab edits during the retire, the retire fails: NO token (the other edit is not covered)", async () => {
    failRetire();
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    retireFailsAfterOtherTabEdit();
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 31 }, initialSetup: SETUP(12) as never, replacementToken: t1 });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
  });
  it("NO other edit and the retire fails: the token is the digest of the state this attempt confirmed, and the next Save finishes with no write", async () => {
    failRetire(2);
    const first = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    const t1 = tokenOf(first);
    expect(first).toMatchObject({ ok: false, partial: true });
    expect(t1).toMatch(/^v2:/);
    const applied = await convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 31 }, initialSetup: SETUP(12) as never, replacementToken: t1 });
    expect(applied).toMatchObject({ ok: false, partial: true });
    const t2 = tokenOf(applied);
    expect(t2, "the edit changed the confirmed state, so the version moved").toMatch(/^v2:/);
    expect(t2).not.toBe(t1);
    h.update.mockClear();
    h.record.mockClear();
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 31 }, initialSetup: SETUP(12) as never, replacementToken: t2 })).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });
  const propertyScenarios: Array<[string, object, () => Promise<unknown>]> = [
    ["first press, retire fails", { initialSetup: SETUP(12) }, async () => { failRetire(); return convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }); }],
    ["retry with an edit, retire fails again", { shared: { minutesPerformed: 41 }, initialSetup: SETUP(12) }, async () => {
      failRetire(2);
      const t = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
      return convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 41 }, initialSetup: SETUP(12) as never, replacementToken: t });
    }],
    ["retry with corrected readings, retire fails again", { initialSetup: SETUP(14) }, async () => {
      failRetire(2);
      const t = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
      return convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(14) as never, replacementToken: t });
    }],
  ];
  it.each(propertyScenarios)("PROPERTY: %s: the version handed back is the digest of confirmed state, so pressing with it (same form) is never refused as stale and writes nothing", async (name, form, run) => {
    const r = await run();
    const t = tokenOf(r);
    expect(t, name).toMatch(/^v2:/);
    h.update.mockClear();
    h.record.mockClear();
    await expect(convertAreaToMultiplexAction({ ...INPUT, ...(form as object), replacementToken: t } as never), name).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.update, name).not.toHaveBeenCalled();
    expect(h.record, name).not.toHaveBeenCalled();
  });
  it("UNREPRESENTABLE: no helper returns the version of whatever the replacement currently holds (the only source of a handed-out version is a confirmed canon)", () => {
    const src = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions.ts", "utf8");
    expect(src).not.toMatch(/freshToken/);
    expect(src).not.toMatch(/\.value\.token/);
    expect((src.match(/replacementToken: /g) ?? []).length, "every handed-out version names a confirmed digest").toBeGreaterThan(0);
    expect(src).toMatch(/versionOfConfirmed/);
  });
  it("(d) a token that is no longer the replacement's version is refused as changed elsewhere, and nothing is written", async () => {
    failRetire();
    const t1 = tokenOf(await convertAreaToMultiplexAction(INPUT));
    h.blocks["new-1"]!.probe_lot_number = "LOT-EDITED-ELSEWHERE";
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-FROM-FORM" }, replacementToken: t1 });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/changed elsewhere/) });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.blocks["new-1"]!.probe_lot_number).toBe("LOT-EDITED-ELSEWHERE");
  });
  it("the version ignores what adopt never overwrites: a photo or a later pass on the replacement does not invalidate it", async () => {
    failRetire();
    const t1 = tokenOf(await convertAreaToMultiplexAction(INPUT));
    h.images = 5;
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-NEXT" }, replacementToken: t1 })).resolves.toMatchObject({ ok: true });
    expect(h.update.mock.calls[0]![0]).toMatchObject({ probeLotNumber: "LOT-NEXT" });
  });
  it("(c) a lost create answer: the press that never got it has no token and the SAME form: it adopts (the replacement already holds the form), no second area", async () => {
    const real = h.create.getMockImplementation()!;
    h.create.mockImplementationOnce(async (a: never) => { await real(a); return { ok: false, error: "network", unresolved: true }; });
    const first = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    expect(first).toMatchObject({ ok: false, partial: true, unresolved: true });
    await expect(convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never })).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(liveMade()).toBe(1);
    expect(h.claims).toHaveLength(1);
  });
  it("(c) a lost create answer and then an EDITED form with no token: the replay is refused (a used key with different details): 'already switched', nothing is made or written", async () => {
    const real = h.create.getMockImplementation()!;
    h.create.mockImplementationOnce(async (a: never) => { await real(a); return { ok: false, error: "network", unresolved: true }; });
    await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-NEW" }, initialSetup: SETUP(12) as never });
    expect(r, "refused, and no version is handed back: the practitioner must reload").toEqual({ ok: false, error: expect.stringMatching(/already made and differs.*[Rr]eload/) });
    expect(h.update, "a tokenless press never overwrites").not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(h.claims).toHaveLength(1);
    expect(liveMade()).toBe(1);
  });
  it("(c) tokenless and the replacement differs from the original payload (changed since): the replay answers with it, and it is NEVER overwritten", async () => {
    failRetire();
    await convertAreaToMultiplexAction(INPUT);
    h.blocks["new-1"]!.probe_lot_number = "LOT-EDITED-ELSEWHERE";
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/already made and differs/) });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.create, "a retry never calls the create").toHaveBeenCalledTimes(1);
    expect(liveMade()).toBe(1);
  });
  it("the update COMMITTED but its answer was lost: the next press, still carrying the OLD token, finds the replacement equal to the form and just finishes the retire", async () => {
    failRetire();
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-A" } }));
    const real = h.update.getMockImplementation()!;
    h.update.mockImplementationOnce(async (a: never) => { await real(a); return { ok: false, error: "network", unresolved: true }; });
    const lost = await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-B" }, replacementToken: t1 });
    expect(lost).toMatchObject({ ok: false, partial: true, unresolved: true });
    expect(tokenOf(lost), "the answer already carries the version after the write").toBeTruthy();
    h.update.mockClear();
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-B" }, replacementToken: t1 })).resolves.toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.update, "nothing is written twice").not.toHaveBeenCalled();
  });
  it("two tabs press first at once with DIFFERENT payloads: one replacement, one claim; the other tab is refused and a later press is 'already switched'", async () => {
    const [a, b] = await Promise.all([
      convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-TAB-A" } }),
      convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-TAB-B" } }),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(h.claims).toHaveLength(1);
    expect(liveMade()).toBe(1);
    const later = await convertAreaToMultiplexAction({ ...INPUT, shared: { probeLotNumber: "LOT-TAB-B" } });
    expect(later.ok === false && /already made|already switched|changed elsewhere|changed after/.test(later.error)).toBe(true);
    expect(h.claims).toHaveLength(1);
  });
  it("a DEFINITIVE update refusal is a plain failure: not unresolved, the same version is returned, nothing else is written, the earlier area stays", async () => {
    failRetire();
    const t1 = tokenOf(await convertAreaToMultiplexAction(INPUT));
    h.update.mockResolvedValueOnce({ ok: false, error: "That probe is not in the catalog." });
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 9 }, replacementToken: t1 });
    expect(r).toEqual({ ok: false, error: "That probe is not in the catalog.", replacementToken: t1 });
    expect(h.record).not.toHaveBeenCalled();
    expect(h.blocks[OLD.id]!.deleted_at).toBeNull();
  });
  it("an UNRESOLVED update answer holds the draft (unresolved) and names the version now", async () => {
    failRetire();
    const t1 = tokenOf(await convertAreaToMultiplexAction(INPUT));
    h.update.mockResolvedValueOnce({ ok: false, error: "unsure", unresolved: true });
    await expect(convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 9 }, replacementToken: t1 })).resolves.toMatchObject({ ok: false, partial: true, unresolved: true, replacementToken: expect.any(String) });
  });
  it("more than one reading group: refused plainly (not unresolved), nothing recorded or updated", async () => {
    failRetire();
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    h.readings.mockResolvedValue({ ok: true, unitNames: {}, readings: [
      { groupKey: "g-1", revision: 1, stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 12 } },
      { groupKey: "g-2", revision: 1, stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 13 } },
    ] });
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 9 }, initialSetup: SETUP(14) as never, replacementToken: t1 });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/more than one set of readings/) });
    expect(r).not.toHaveProperty("unresolved");
    expect(h.record).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });
  it("a capture refused DEFINITIVELY after the update wrote: plain failure carrying the NEW version, so the next press is judged against what is there", async () => {
    failRetire();
    const t1 = tokenOf(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never }));
    h.record.mockResolvedValueOnce({ ok: false, code: "rejected", error: "Out of range." });
    const r = await convertAreaToMultiplexAction({ ...INPUT, shared: { minutesPerformed: 9 }, initialSetup: SETUP(99) as never, replacementToken: t1 });
    expect(r).toMatchObject({ ok: false, error: "Out of range.", replacementToken: expect.any(String) });
    expect(r).not.toHaveProperty("unresolved");
    expect(tokenOf(r)).not.toBe(t1);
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
  it("a failed claim read before anything is written is a plain failure (the form stays editable)", async () => {
    h.claimsError = true;
    const r = await convertAreaToMultiplexAction(INPUT);
    expect(r).toEqual({ ok: false, error: MULTIPLEX_CONVERT_UNKNOWN });
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe("finishMultiplexSwitchAction (retire-only)", () => {
  const FIN = { clientId: "c1", sessionId: "s1", legacyBlockId: OLD.id, twinBlockId: "new-1", legacyUpdatedAt: OLD.updated_at as string, legacyPassIds: ["e1", "e2"] };
  beforeEach(() => { h.claims = [{ idempotency_key: multiplexConvertKey(OLD.id), block_id: "new-1" }]; });
  it("retires ONLY the legacy area, photo-safe, and NEVER creates", async () => {
    await expect(finishMultiplexSwitchAction(FIN)).resolves.toEqual({ ok: true });
    expect(h.create, "a look-alike with no switch started must never get a third area").not.toHaveBeenCalled();
    expect(h.retireBlock).toHaveBeenCalledTimes(1);
    expect(h.blocks["new-1"]!.deleted_at, "the MultiPlex area is untouched").toBeNull();
    expect(h.entries.filter((e) => e.deleted_at === null)).toHaveLength(0);
  });
  it("a bundle from before this change (no pass ids or no version) gets the reload message, not 'changed elsewhere', and nothing is voided", async () => {
    for (const old of [{ legacyPassIds: undefined }, { legacyUpdatedAt: undefined }]) {
      const r = await finishMultiplexSwitchAction({ ...FIN, ...old } as never);
      expect(r).toEqual({ ok: false, error: "This page is out of date. Reload, then try again." });
    }
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(h.entries.filter((e) => e.deleted_at === null)).toHaveLength(2);
  });
  it("a banner that saw an OLDER version of the earlier area is refused as changed elsewhere, and nothing is voided or retired", async () => {
    const r = await finishMultiplexSwitchAction({ ...FIN, legacyUpdatedAt: "2026-05-01T00:00:00.000Z" });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(h.entries.filter((e) => e.deleted_at === null).length, "the earlier area's passes stay live").toBeGreaterThan(0);
  });
  it("a live pass the banner did NOT see (added by another tab) is never voided: refused as changed elsewhere, the area and every pass stay live", async () => {
    h.entries = [...h.entries, { id: "added-elsewhere", deleted_at: null, hairs_treated: 55, comments: null, observation_chips: null }];
    const r = await finishMultiplexSwitchAction(FIN);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/changed elsewhere/i) });
    expect(h.retireBlock).not.toHaveBeenCalled();
    expect(h.entries.filter((e) => e.deleted_at === null).map((e) => e.id).sort()).toEqual(["added-elsewhere", "e1", "e2"]);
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
  it("the look-alike fallback is GONE: a twin with the same areas, probe and lot but only an unrelated (uuid) claim is refused, and so is a twin with no claim at all", async () => {
    h.claims = [{ idempotency_key: "0b7f6b50-1111-4111-8111-111111111111", block_id: "new-1" }];
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: false, error: MULTIPLEX_FINISH_REFUSED });
    h.claims = [];
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: false, error: MULTIPLEX_FINISH_REFUSED });
    expect(h.retireBlock).not.toHaveBeenCalled();
  });
  it("a failed claim read refuses (never a guess)", async () => {
    h.claimsError = true;
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: false, error: MULTIPLEX_FINISH_REFUSED });
    expect(h.retireBlock).not.toHaveBeenCalled();
  });
  it("two identical copies, ONE switched: the replacement's record names only the first copy, so Finish on the second copy is refused (either sort order)", async () => {
    for (const secondSort of [0.5, 1.5]) {
      h.retireBlock.mockClear();
      h.blocks["copy-2"] = { ...OLD, id: "copy-2", sort_order: secondSort };
      expect(await finishMultiplexSwitchAction({ ...FIN, legacyBlockId: "copy-2" }), `copy sorted at ${secondSort}`).toEqual({ ok: false, error: MULTIPLEX_FINISH_REFUSED });
      expect(h.retireBlock).not.toHaveBeenCalled();
    }
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: true });
  });
  it("a legacy area ALREADY retired by this switch is left alone: a live pass on it is NOT voided (only what the caller saw on a live area is), and the block is not retired again", async () => {
    h.blocks[OLD.id]!.deleted_at = "x";
    h.blocks[OLD.id]!.delete_reason = MULTIPLEX_CONVERT_RETIRE_REASON;
    h.entries.push({ id: "late", deleted_at: null, hairs_treated: null, comments: null, observation_chips: null });
    h.entries.forEach((e) => { if (e.id !== "late") e.deleted_at = "x"; });
    expect(await finishMultiplexSwitchAction(FIN)).toEqual({ ok: true });
    expect(h.entries.find((e) => e.id === "late")!.deleted_at, "a pass nobody saw is never voided").toBeNull();
    expect(h.voidEntry).not.toHaveBeenCalled();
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

// SAM, 6 Dec (Twin retest at a4cad505d): "Left Chin · left jaw corner" became "Left Chin" after Save. Switching an older-style area to MultiPlex must keep the area's name,
// detail, notes and the readings the replacement can hold, after the first Save AND after a retry that rewrites the replacement.
describe("HON-8: the switch keeps the area's name, detail, notes and readings", () => {
  const SETUP = (el: number) => ({ machineId: "unit-pur", modeKey: "multiplex", idempotencyKey: "browser-key-1", groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: [{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: el }, observationSource: "machine-displayed" }] }] });
  const tokenOf = (r: unknown) => (r as { replacementToken?: string }).replacementToken;
  const FREE = { custom_area_detail: "left jaw corner", block_name: "Jaw line", block_notes: "Sensitive on the left; go slow." };
  const kept = () => {
    const b = h.blocks["new-1"]!;
    expect(b.custom_area_detail, "the detail").toBe("left jaw corner");
    expect(b.block_name, "the name").toBe("Jaw line");
    expect(b.block_notes, "the notes").toBe("Sensitive on the left; go slow.");
    expect(h.areas["new-1"], "the area rows").toEqual([{ area: "Chin", laterality: "left" }]);
    expect(h.newEntries?.[0], "the first pass's readings").toMatchObject({ hairs_treated: 12, comments: "note", observation_chips: ["Fine hair"] });
    expect(b.tolerance_rating, "the client response").toBe(3);
  };

  it("FIRST Save: the replacement holds the earlier area's name, detail, notes and readings; the earlier area is retired", async () => {
    world(FREE);
    const r = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    expect(r).toEqual({ ok: true, newBlockId: "new-1" });
    kept();
    expect(h.blocks[OLD.id]!.deleted_at).not.toBeNull();
  });

  it("RETRY that rewrites the replacement (a changed note after a failed retire): the detail survives the update, and the name and notes are untouched", async () => {
    world(FREE);
    h.retireBlock.mockImplementationOnce(async () => ({ ok: false, error: "nope" }));
    const first = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never });
    expect(first).toMatchObject({ ok: false, partial: true });
    h.update.mockClear();
    const r = await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never, replacementToken: tokenOf(first), shared: { numbingStatus: "used", numbingNotes: "cream" } });
    expect(r).toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.update, "the retry rewrote the replacement, so this is the update path").toHaveBeenCalledTimes(1);
    kept();
    expect(h.blocks["new-1"]!.numbing_notes).toBe("cream");
  });

  it("an earlier area with NO free text: the replacement stores none (blank is null, never a placeholder)", async () => {
    world({ custom_area_detail: "  ", block_name: null, block_notes: "" });
    expect(await convertAreaToMultiplexAction({ ...INPUT, initialSetup: SETUP(12) as never })).toEqual({ ok: true, newBlockId: "new-1" });
    expect(h.blocks["new-1"]).toMatchObject({ custom_area_detail: null, block_name: null, block_notes: null });
  });
});
