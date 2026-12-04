"use server";

// HON-8: switch a SAVED legacy treatment area to MultiPlex IN PLACE: the form swaps to the MultiPlex fields client-side (nothing is written on selection) and the normal Save calls this action. See lib/machines/multiplex-convert.ts for why (0310 refuses a native identity on
// an area that holds legacy readings). It uses only commands that already exist: the area create command with its identity (0301) and a retry key, then the
// photo-safe retire (the existing pass-void and the block-only soft-delete; never the 0123 area-remove, which voids photos). No new write path, no migration.
//
//   1. The OLD area is read from the database: its body areas, probe, lot and confirmation, response, minutes and its first entry's hair count, note and chips are
//      the BASE of what is carried. The form's current shared fields (`shared`, the practitioner's unsaved edits to areas, probe, lot, minutes, notes, observations
//      and response) are laid over it, and the lot/inventory-link guard below runs on the RESULT. The legacy readings are the one thing NOT carried.
//   2. The NEW native area is created through createTreatmentAreaWithEntryAction with its MultiPlex readings (`initialSetup`, from the form), keyed by the old area's id. A retry of a press
//      whose answer was lost presents the same key and is answered with the area already made.
//   3. Only then is the OLD area retired, ALWAYS by the photo-safe route (never the 0123 area-remove, which voids block-scoped photos, and a photo added in another
//      tab after a count of 0 would be lost): its passes are voided one by one with the existing pass-void, then the block alone is retired, then the area
//      is re-checked for a pass added in between. Nothing touches a photo; a retry finishes whichever steps are left. (A photo's link to its area is immutable,
//      0093, so it stays on the retired area; the visit's photos and the client's Photos page read by session and client, not by a live area.)
//   The keyed create can replay an area that has since been DELETED: then nothing is retired and a fresh attempt (a new key generation) is offered.
//   A separate FINISH action is retire-only for an interrupted switch: it never creates.
// A failure after step 2 and before step 3 finishes leaves two areas until the practitioner presses again; the press finishes the retire and makes no second
// area. A failure at step 2 leaves the old area exactly as it was.

import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { assertSessionForClient, SessionLineageError } from "@/lib/sessions/session-lineage";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { XCELL_MULTIPLEX_MODE_KEY } from "@/lib/machines/xcell-route";
import {
  MULTIPLEX_CONVERT_CHANGED,
  MULTIPLEX_CONVERT_FAILED,
  MULTIPLEX_CONVERT_LATE_PASS,
  MULTIPLEX_CONVERT_UNKNOWN,
  MULTIPLEX_CONVERT_NEW_AREA_REMOVED,
  MULTIPLEX_FINISH_REFUSED,
  MULTIPLEX_CONVERT_PARTIAL,
  MULTIPLEX_CONVERT_RETIRE_REASON,
  convertClaimGeneration,
  convertClaimOldId,
  pairsWith,
  multiplexConvertKey,
} from "@/lib/machines/multiplex-convert";
import { buildLegacyCarry } from "@/lib/machines/legacy-area-shape";
import { canonEqual, canonNormalize, canonToken, planRetry, readingsEqual, type CanonInput, type CanonReadingInput, type CanonReadingValue, type CanonReplacement } from "@/lib/machines/multiplex-convert-canon";
import { createTreatmentAreaWithEntryAction, softDeleteSessionBlockAction, updateTreatmentAreaWithEntryAction } from "./block-actions";
import { readingsForBlockAction, recordSetupSubmissionAction } from "./machine-setup-actions";
import { createHash } from "node:crypto";
import type { InitialSetupInput } from "./block-actions";
import { deleteElectrolysisEntryAction } from "./actions";

export type ConvertSharedFields = Partial<Pick<Parameters<typeof createTreatmentAreaWithEntryAction>[0],
  "minutesPerformed" | "probeOptionKey" | "probeLotNumber" | "probeLotConfirmed" | "probeInventoryItemId" | "areas" | "readings" |
  "toleranceRating" | "reactionType" | "reactionNotes" | "cautionForNextSession" | "cautionNote" | "numbingStatus" | "numbingNotes">>;

export type ConvertToMultiplexResult =
  | { ok: true; newBlockId: string; /** A line the practitioner must read before moving on (a pass added while switching was set aside). */ notice?: string }
  | {
      ok: false;
      error: string;
      /** The replacement exists but the switch is unfinished: press Save again to finish. */
      partial?: boolean;
      /** The answer may not reflect a commit (a lost answer): hold the draft and press again, unchanged. Absent: a plain failure, the form stays editable. */
      unresolved?: boolean;
      /** A VERSION of the replacement (a digest of what a retry would overwrite): send it back with the next press. */
      replacementToken?: string;
      /** Press Switch again with this key generation: a fresh attempt. */
      nextGeneration?: number;
    };

type OldBlock = {
  updated_at: string | null;
  id: string;
  session_id: string;
  deleted_at: string | null;
  sort_order?: number | null;
  machine_profile_id: string | null;
  studio_machine_id: string | null;
  machine_mode_key?: string | null;
  minutes_performed: number | null;
  delete_reason: string | null;
  probe_key: string | null;
  probe_label: string | null;
  probe_type: string | null;
  probe_size: string | null;
  primary_area: string | null;
  side: string | null;
  custom_area_detail: string | null;
  block_name: string | null;
  block_notes: string | null;
  probe_lot_number: string | null;
  probe_inventory_item_id: string | null;
  probe_lot_confirmed: boolean | null;
  tolerance_rating: number | null;
  reaction_type: string | null;
  reaction_notes: string | null;
  caution_for_next_session: boolean | null;
  caution_note: string | null;
  numbing_status: string | null;
  numbing_notes: string | null;
};


const READ_REFUSED = "This switch could not be read. Reload the chart. Nothing was changed.";
/** A browser bundle from before the pass ids / version were sent: it cannot be checked, so it is told to reload (nothing was changed). */
const OUT_OF_DATE = "This page is out of date. Reload, then try again.";
const validPassIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const STALE_REFUSED = "This settings block was changed elsewhere. Reload the session and re-apply your edit.";
const LOT_TOO_LONG = "The lot number is too long (120 characters at most). Nothing was changed.";
const MULTIPLEX_CONVERT_MANY_GROUPS = "This MultiPlex area holds more than one set of readings, so the readings cannot be changed from this switch. Open the MultiPlex area and record them there. Nothing was changed.";
const NO_AREA = "Choose a treatment area before saving treatment details.";
const CARRY_COLUMNS =
  "id, session_id, updated_at, deleted_at, delete_reason, machine_profile_id, studio_machine_id, machine_mode_key, minutes_performed, probe_key, probe_label, probe_type, probe_size, primary_area, side, custom_area_detail, block_name, block_notes, probe_lot_number, probe_inventory_item_id, probe_lot_confirmed, tolerance_rating, reaction_type, reaction_notes, caution_for_next_session, caution_note, numbing_status, numbing_notes";

type CarryPayload = ReturnType<typeof buildLegacyCarry>["payload"];

/**
 * THE FORM'S SHARED FIELDS LAID OVER THE SAVED BASE, through an ALLOWLIST with runtime type checks: only the 14 shared keys (and the three readings subkeys) are read, anything else the
 * caller sent is ignored, and a value of the wrong type refuses the whole switch before anything is written. EVERY key the form sent wins, an empty value included
 * (an empty `areas` is the practitioner's removal of every body area; the create's own validation, plus the check in the action, decides). A key left out keeps the saved value.
 */
function overlayShared(base: CarryPayload, raw: unknown): { ok: true; payload: CarryPayload } | { ok: false } {
  const out: CarryPayload = { ...base, readings: { ...base.readings } };
  if (raw === undefined || raw === null) return { ok: true, payload: out };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false };
  const r = raw as Record<string, unknown>;
  const isNum = (v: unknown): v is number | null => v === null || (typeof v === "number" && Number.isFinite(v));
  const isStr = (v: unknown): v is string | null => v === null || typeof v === "string";
  const o = out as Record<string, unknown>;
  const take = (k: string, ok: (v: unknown) => boolean): boolean => {
    if (r[k] === undefined) return true;
    if (!ok(r[k])) return false;
    o[k] = r[k];
    return true;
  };
  const fine =
    take("minutesPerformed", isNum) && take("probeOptionKey", isStr) && take("probeLotNumber", isStr) && take("probeInventoryItemId", isStr) &&
    take("probeLotConfirmed", (v) => typeof v === "boolean") && take("toleranceRating", isNum) && take("reactionType", isStr) && take("reactionNotes", isStr) &&
    take("cautionForNextSession", (v) => typeof v === "boolean") && take("cautionNote", isStr) && take("numbingStatus", isStr) && take("numbingNotes", isStr);
  if (!fine) return { ok: false };
  if (r.areas !== undefined) {
    if (!Array.isArray(r.areas)) return { ok: false };
    const areas: Array<{ area: string; laterality: string }> = [];
    for (const a of r.areas) {
      if (!a || typeof a !== "object" || typeof (a as { area?: unknown }).area !== "string") return { ok: false };
      const lat = (a as { laterality?: unknown }).laterality;
      if (lat !== undefined && lat !== null && typeof lat !== "string") return { ok: false };
      areas.push({ area: (a as { area: string }).area, laterality: typeof lat === "string" ? lat : "not_applicable" });
    }
    o.areas = areas;
  }
  if (r.readings !== undefined) {
    if (!r.readings || typeof r.readings !== "object" || Array.isArray(r.readings)) return { ok: false };
    const rd = r.readings as Record<string, unknown>;
    if (rd.hairsTreated !== undefined) {
      if (!isNum(rd.hairsTreated)) return { ok: false };
      out.readings.hairsTreated = rd.hairsTreated;
    }
    if (rd.comments !== undefined) {
      if (!isStr(rd.comments)) return { ok: false };
      out.readings.comments = rd.comments;
    }
    if (rd.observationChips !== undefined) {
      if (rd.observationChips !== null && !(Array.isArray(rd.observationChips) && rd.observationChips.every((c) => typeof c === "string"))) return { ok: false };
      out.readings.observationChips = rd.observationChips as string[] | null;
    }
  }
  return { ok: true, payload: out };
}

/** A UUID-shaped, DETERMINISTIC retry key for a capture recorded on an adopted replacement: the same payload on the same area is the same key (never a second capture). */
function captureKey(oldId: string, newId: string, readings: unknown, channels: unknown, revision: number): string {
  const h = createHash("sha256").update(`${oldId}|${newId}|${revision}|${JSON.stringify(readings)}|${JSON.stringify(channels)}`).digest("hex");
  return `mpx-capture-${h.slice(0, 32)}`;
}

export async function convertAreaToMultiplexAction(input: {
  clientId: string;
  sessionId: string;
  blockId: string;
  /** The MultiPlex route's unit (the registered xCell unit, or the placeholder), exactly as the new-area MultiPlex choice sends it. */
  multiplexDeviceId: string;
  /** 0 for the first attempt; a fresh attempt after the area it made was deleted uses the generation the answer named. */
  generation?: number;
  /** The form's CURRENT shared fields, laid over what the old area holds. Every field is optional; each is validated by the create command like any create. */
  shared?: ConvertSharedFields;
  /** The block version the form loaded. A switch of an area that was saved again since is refused like any stale edit (it would overwrite the newer values with this form's copy). */
  expectedUpdatedAt?: string | null;
  /** The live pass ids of the earlier area the form saw. Adding a pass does not move the area's version, so the retire is refused when a live pass is not in this set. */
  legacyPassIds: string[];
  /** The replacement's version the last answer named (see `adoptExistingReplacement`). A press without it replays the create. */
  replacementToken?: string | null;
  /** The MultiPlex readings the practitioner entered in the form (null/absent: identity only). Its retry key is REPLACED here by the conversion key. */
  initialSetup?: InitialSetupInput | null;
}): Promise<ConvertToMultiplexResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return { ok: false, error: "Inactive practitioners cannot log sessions." };
  try {
    await assertSessionForClient(studio.id, input.clientId, input.sessionId);
  } catch (cause) {
    if (cause instanceof SessionLineageError) {
      return { ok: false, error: "This treatment could not be confirmed as this client's. Reload the chart before switching - nothing was changed." };
    }
    throw cause;
  }

  const supabase = await createClient();
  // The old area, LIVE OR RETIRED: a retry after the retire committed still finds it and answers from the key.
  const { data: oldRow, error: oldErr } = await supabase
    .from("session_blocks")
    .select(
      "id, session_id, sort_order, updated_at, deleted_at, delete_reason, machine_profile_id, studio_machine_id, minutes_performed, probe_key, probe_label, probe_type, probe_size, primary_area, side, custom_area_detail, block_name, block_notes, probe_lot_number, probe_inventory_item_id, probe_lot_confirmed, tolerance_rating, reaction_type, reaction_notes, caution_for_next_session, caution_note, numbing_status, numbing_notes",
    )
    .eq("studio_id", studio.id)
    .eq("id", input.blockId)
    .maybeSingle();
  if (oldErr || !oldRow) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  const old = oldRow as unknown as OldBlock;
  if (old.session_id !== input.sessionId) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  // Only a legacy area converts. One that already has a machine identity (native MultiPlex or any registered unit) is never rewritten here.
  if (old.machine_profile_id !== null || old.studio_machine_id !== null) {
    return { ok: false, error: "This area already has a machine recorded, so it cannot be switched." };
  }

  const [{ data: areaRows, error: areaErr }, { data: entryRows, error: entryErr }] = await Promise.all([
    supabase.from("session_block_areas").select("area, laterality, display_order").eq("session_block_id", old.id).order("display_order", { ascending: true }),
    supabase
      .from("electrolysis_entries")
      .select("id, deleted_at, hairs_treated, comments, observation_chips")
      .eq("block_id", old.id)
      // (The reason is QUOTED: it holds parentheses, which an unquoted filter value would misread.)
      // The area's LIVE passes, plus the passes THIS switch already voided (so a retry reads what the first press read). A pass the practitioner voided is never carried over.
      .or(`deleted_at.is.null,delete_reason.eq."${MULTIPLEX_CONVERT_RETIRE_REASON}"`)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(1),
  ]);
  if (areaErr || entryErr) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  // A STALE FORM (another tab saved this area since it opened) is refused like a stale edit, and the version is REQUIRED while the area is live. Only while the area is still LIVE:
  // a retry after this switch retired it has a newer version by construction and must still finish.
  if (old.deleted_at === null && !validPassIds(input.legacyPassIds)) return { ok: false, error: OUT_OF_DATE };
  if (old.deleted_at === null && (!input.expectedUpdatedAt || old.updated_at !== input.expectedUpdatedAt)) return { ok: false, error: STALE_REFUSED };
  // ONE reader of the legacy area, shared with the preview: body areas (rows, else primary_area + side), the probe, and the first pass's carried content.
  const { payload: base } = buildLegacyCarry(
    { ...old, structured_areas: (areaRows ?? []).map((a) => ({ area: a.area as string, laterality: a.laterality as never })) },
    (entryRows ?? []) as never,
  );
  const overlaid = overlayShared(base, input.shared);
  if (!overlaid.ok) return { ok: false, error: READ_REFUSED };
  const payload = overlaid.payload;
  const withSetup = input.initialSetup != null && input.initialSetup.groups.length > 0;
  // VALIDATION of "every key the form sends wins": nothing is written (and the old area stays live) when a value is not acceptable.
  if ((payload.probeLotNumber ?? "").trim().length > 120) return { ok: false, error: LOT_TOO_LONG };
  if (payload.areas.length === 0 && withSetup) return { ok: false, error: NO_AREA };
  // A CLEARED lot or probe drops the inventory link and the lot confirmation with it.
  if (!(payload.probeLotNumber ?? "").trim()) {
    payload.probeLotNumber = null;
    payload.probeInventoryItemId = null;
    payload.probeLotConfirmed = false;
  }
  if (!(payload.probeOptionKey ?? "").trim()) {
    payload.probeOptionKey = null;
    payload.probeInventoryItemId = null;
    payload.probeLotConfirmed = false;
  }
  // THE RECORDED LOT IS WHAT IS STORED (the decision of the earlier panel, kept): a linked create re-derives the lot from the inventory item's CURRENT row, which differs when the
  // lot was edited in Records after charting. So the link rides along only while the item's lot still equals the recorded one; otherwise the recorded lot is carried as the typed snapshot (no link).
  if (payload.probeInventoryItemId) {
    const { data: item, error: itemErr } = await supabase
      .from("record_keeping_sterile_items")
      .select("lot_number, probe_key, expiry_date, date_discarded")
      .eq("studio_id", studio.id)
      .eq("id", payload.probeInventoryItemId)
      .maybeSingle();
    // The link survives only where the create's own current validation would ACCEPT it and store the recorded lot: the same lot, the same probe, and (an item that is
    // discarded or expired is linkable only on an explicit package confirmation) a confirmed block. Anything else carries the typed lot and no link.
    const todayIso = new Date().toISOString().slice(0, 10);
    const lotSame = !itemErr && !!item && String(item.lot_number ?? "").trim() === String(payload.probeLotNumber ?? "").trim() && String(item.lot_number ?? "").trim() !== "";
    const probeSame = !!item && String(item.probe_key ?? "").trim() === String(payload.probeOptionKey ?? "").trim() && String(payload.probeOptionKey ?? "").trim() !== "";
    const notCurrent = !!item && (item.date_discarded != null || (item.expiry_date != null && String(item.expiry_date) < todayIso));
    if (!(lotSame && probeSame && (!notCurrent || payload.probeLotConfirmed))) payload.probeInventoryItemId = null;
  }
  // A stale panel: the area was retired elsewhere by something other than this switch. Refuse BEFORE any create (it would make a MultiPlex area and retire nothing).
  if (old.deleted_at !== null && old.delete_reason !== MULTIPLEX_CONVERT_RETIRE_REASON) {
    return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  }

  // EVERY CLAIM OF THIS AREA is read BEFORE any create. A claimed replacement that is still LIVE means an earlier press made it: this press NEVER makes a second one. Its id ALWAYS
  // comes from these claims (never from the browser); the browser only presents a VERSION of it (`replacementToken`). See `adoptExistingReplacement`.
  const { data: claimRows, error: claimErr } = await supabase
    .from("treatment_area_create_claims")
    .select("idempotency_key, block_id")
    .eq("session_id", input.sessionId)
    .like("idempotency_key", `mpx-convert-${old.id}%`);
  // Nothing has been written yet: a plain failure (the form stays editable).
  if (claimErr) return { ok: false, error: MULTIPLEX_CONVERT_UNKNOWN };
  const claims = (claimRows ?? []).flatMap((r) => {
    const oldId = convertClaimOldId(String(r.idempotency_key));
    return oldId === old.id.toLowerCase() && typeof r.block_id === "string" ? [{ oldId, newId: r.block_id, generation: convertClaimGeneration(String(r.idempotency_key)) }] : [];
  });
  // ONE builder, so the first press and the key replay present the identical payload (the create command digests it).
  const createWith = (key: string) =>
    createTreatmentAreaWithEntryAction({
      // THE SHARED PAYLOAD FIRST, then the fixed fields, so nothing a caller sent can override them.
      ...payload,
      clientId: input.clientId,
      sessionId: input.sessionId,
      // The native area carries no legacy mode, modality, energy or frequency: those are the readings being replaced.
      mode: null,
      apilusModality: null,
      energyLevel: null,
      machineFrequency: null,
      createKey: key,
      // With readings, the create's own retry key is the one the SETUP carries: the conversion key (and the MultiPlex unit and mode) replace whatever the browser sent, so a double or retried Save
      // presents the same key every time and is answered with the area already made (never a second one).
      ...(withSetup ? { initialSetup: { ...input.initialSetup!, machineId: input.multiplexDeviceId, modeKey: XCELL_MULTIPLEX_MODE_KEY, idempotencyKey: key } } : {}),
      machineIdentity: { machineId: input.multiplexDeviceId, modeKey: XCELL_MULTIPLEX_MODE_KEY, profileId: XCELL_PUR_PROFILE_ID },
    });
  if (claims.length > 0) {
    const { data: claimed, error: claimedErr } = await supabase
      .from("session_blocks")
      .select("id, deleted_at, machine_profile_id, machine_mode_key, sort_order")
      .eq("studio_id", studio.id)
      .eq("session_id", input.sessionId)
      .in("id", claims.map((c) => c.newId));
    if (claimedErr) return { ok: false, error: MULTIPLEX_CONVERT_UNKNOWN };
    const gen = (id: string) => Math.max(...claims.filter((c) => c.newId === id).map((c) => c.generation ?? 0));
    // The SAME pair predicate as the banner and Finish decides which claimed replacement counts; two live ones: the highest generation.
    const liveTwins = (claimed ?? [])
      .filter((b) => b.deleted_at === null && pairsWith({ id: old.id, sort_order: Number(old.sort_order ?? 0) } as never, b as never, claims, true))
      .sort((x, y) => gen(y.id as string) - gen(x.id as string));
    if (liveTwins[0]) {
      return adoptExistingReplacement({ supabase, studioId: studio.id, input, oldId: old.id, targetId: liveTwins[0].id as string, payload, withSetup });
    }
  }

  // THE SERVER DERIVES THE GENERATION: one past the highest ever claimed for this area (every claimed replacement is deleted here). The browser's number is not trusted.
  const generation = claims.length > 0 ? Math.max(...claims.map((c) => c.generation ?? 0)) + 1 : 0;
  const key = multiplexConvertKey(old.id, generation);
  const created = await createWith(key);
  if (!created.ok) {
    // Nothing was retired. An UNRESOLVED answer means the create may have committed; pressing again replays the same key.
    if (/already used|save key|retry key/i.test(created.error)) return { ok: false, error: MULTIPLEX_CONVERT_CHANGED, nextGeneration: generation + 1 };
    return { ok: false, error: created.error, ...(created.unresolved ? { partial: true, unresolved: true } : {}) };
  }
  const newBlockId = created.block.id;

  // FAIL CLOSED: a replayed key can answer with an area that was deleted since. Retiring this area then would leave the visit with none.
  // A read that FAILS (or finds no row) is not "deleted": it says nothing about the area, so it must not hand out a fresh key (that would make a second MultiPlex
  // area and leave this one unretired). Only a row that is read and carries deleted_at offers a fresh attempt.
  const { data: made, error: madeErr } = await supabase.from("session_blocks").select("id, deleted_at").eq("studio_id", studio.id).eq("id", newBlockId).maybeSingle();
  if (madeErr || !made) return { ok: false, error: MULTIPLEX_CONVERT_UNKNOWN, partial: true, unresolved: true };
  if (made.deleted_at !== null) {
    return { ok: false, error: MULTIPLEX_CONVERT_NEW_AREA_REMOVED, nextGeneration: generation + 1 };
  }

  // EVERY press runs the idempotent retire, even when the block is already retired: a pass added late whose cleanup failed after the block was retired is finished by the retry.
  const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: old.id, expectedUpdatedAt: input.expectedUpdatedAt ?? null, expectedPassIds: input.legacyPassIds ?? [] });
  if (!retired.ok) {
    if (retired.changed) return { ok: false, error: CHANGED_ELSEWHERE };
    // The replacement exists: hand the form a VERSION of it so an edit made before the next press is applied, not refused, but only a version of what THIS press wrote. An edit by another
    // tab while the retire ran is not covered: no version, and the refusal says so.
    const mine = canonNormalize(toCanonInput(payload, withSetup ? (input.initialSetup!.groups.flatMap((g) => g.readings) as CanonReadingInput[]) : []));
    const v = await versionOfConfirmed(supabase, studio.id, input, newBlockId, [mine]);
    if (v.kind === "changed") return { ok: false, error: CHANGED_ELSEWHERE };
    return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true, ...(v.kind === "confirmed" ? { replacementToken: v.token } : {}) };
  }
  if (retired.latePass) return { ok: true, newBlockId, notice: MULTIPLEX_CONVERT_LATE_PASS };
  return { ok: true, newBlockId };
}


type ConvertInputShape = Parameters<typeof convertAreaToMultiplexAction>[0];

/** The form (or a replacement's stored fields, in the same payload shape) as the canon's input. The ONE projection both sides go through. */
const toCanonInput = (p: CarryPayload, readings: ReadonlyArray<CanonReadingInput>): CanonInput => ({
  minutesPerformed: p.minutesPerformed,
  probeOptionKey: p.probeOptionKey,
  probeLotNumber: p.probeLotNumber,
  probeLotConfirmed: p.probeLotConfirmed,
  probeInventoryItemId: p.probeInventoryItemId,
  areas: p.areas,
  toleranceRating: p.toleranceRating,
  reactionType: p.reactionType,
  reactionNotes: p.reactionNotes,
  cautionForNextSession: p.cautionForNextSession,
  cautionNote: p.cautionNote,
  numbingStatus: p.numbingStatus,
  numbingNotes: p.numbingNotes,
  hairsTreated: p.readings.hairsTreated,
  comments: p.readings.comments,
  observationChips: p.readings.observationChips,
  readings,
});

/** What a retry compares and may overwrite on the replacement, read once and held in the CANONICAL representation (see lib/machines/multiplex-convert-canon.ts). */
type ReplacementState = {
  target: OldBlock;
  firstEntryId: string | null;
  groupKey: string | null;
  /** The top revision of the one reading group (0 when none). */
  top: number;
  canon: CanonReplacement;
  /** The digest of `canon`, version-prefixed. NOT `updated_at`: an entry edit may not bump the block, and a photo or a later pass must not invalidate it. */
  token: string;
};
type ReplacementRead = { kind: "ok"; value: ReplacementState } | { kind: "many" } | { kind: "fail" };

async function readReplacement(supabase: Awaited<ReturnType<typeof createClient>>, studioId: string, input: ConvertInputShape, targetId: string): Promise<ReplacementRead> {
  const [{ data: tRow, error: tErr }, { data: tAreas, error: tAreaErr }, { data: tEntries, error: tEntryErr }, read] = await Promise.all([
    supabase.from("session_blocks").select(CARRY_COLUMNS).eq("studio_id", studioId).eq("id", targetId).maybeSingle(),
    supabase.from("session_block_areas").select("area, laterality, display_order").eq("session_block_id", targetId).order("display_order", { ascending: true }),
    supabase.from("electrolysis_entries").select("id, deleted_at, hairs_treated, comments, observation_chips").eq("block_id", targetId).is("deleted_at", null).order("created_at", { ascending: true }).order("id", { ascending: true }).limit(1),
    readingsForBlockAction({ blockId: targetId, clientId: input.clientId, sessionId: input.sessionId }),
  ]);
  if (tErr || !tRow || tAreaErr || tEntryErr || !read.ok) return { kind: "fail" };
  const groupKeys = [...new Set(read.readings.map((r) => r.groupKey))];
  if (groupKeys.length > 1) return { kind: "many" };
  const target = tRow as unknown as OldBlock;
  const { payload: have } = buildLegacyCarry({ ...target, structured_areas: (tAreas ?? []).map((a) => ({ area: a.area as string, laterality: a.laterality as never })) }, (tEntries ?? []) as never);
  let top = 0;
  let rows: Array<{ stageKey: string | null; fieldKey: string; value: CanonReadingValue }> = [];
  if (groupKeys[0]) {
    top = Math.max(...read.readings.filter((r) => r.groupKey === groupKeys[0]).map((r) => r.revision));
    rows = read.readings.filter((x) => x.groupKey === groupKeys[0] && x.revision === top).map((r) => ({ stageKey: r.stageKey ?? null, fieldKey: r.fieldKey, value: r.value as CanonReadingValue }));
  }
  const canon = canonNormalize(toCanonInput(have, rows));
  return { kind: "ok", value: { target, firstEntryId: (tEntries ?? [])[0]?.id ? String((tEntries ?? [])[0]!.id) : null, groupKey: groupKeys[0] ?? null, top, canon, token: canonToken(canon) } };
}

/**
 * THE ONLY WAY A VERSION IS HANDED OUT after a partial: re-read the replacement and return the digest of a canon THIS attempt wrote or confirmed, and only when the replacement still holds
 * exactly that. If anything else changed it (another tab, while the retire ran), the answer is the refusal and NO version, so the form never stores a version that covers an edit it has not
 * seen. There is deliberately no helper that returns the digest of whatever the replacement currently holds.
 */
async function versionOfConfirmed(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  input: ConvertInputShape,
  targetId: string,
  confirmed: CanonReplacement[],
): Promise<{ kind: "confirmed"; token: string } | { kind: "changed" } | { kind: "unknown" }> {
  const again = await readReplacement(supabase, studioId, input, targetId);
  if (again.kind !== "ok") return { kind: "unknown" };
  const match = confirmed.find((c) => canonEqual(again.value.canon, c));
  return match ? { kind: "confirmed", token: canonToken(match) } : { kind: "changed" };
}

const TOKENLESS_DIFFERS = "The new MultiPlex area was already made and differs from this form. Reload to see it, then make changes there.";
const READINGS_REMOVED = "The new MultiPlex area already holds readings that this form no longer has. Put the readings back to finish, or remove them in the new MultiPlex area.";
const CHANGED_ELSEWHERE = "This area changed elsewhere. Reload, then make changes in the new MultiPlex area.";
const NO_MACHINE = "The new MultiPlex area has no machine recorded, so this switch cannot be finished from here. Reload the chart.";

/**
 * A LIVE REPLACEMENT ALREADY EXISTS for this area (an earlier press made it, found by the conversion's own claim). This press never creates and never resolves a machine: the replacement's
 * own stored identity is used. What it does is decided by `planRetry` (lib/machines/multiplex-convert-canon.ts, two tables) over the CANONICAL form of the replacement and of this form:
 *   stale token -> refuse, no token;  no token -> finish when equal, else refuse with NO token (reload);
 *   valid token -> refuse when a reading was removed; finish when equal; else apply the diff of the FORM against the replacement.
 * Order inside apply: read everything, update (with the replacement's own version), re-check the readings did not move, capture, retire. A refusal writes nothing.
 */
async function adoptExistingReplacement(ctx: {
  supabase: Awaited<ReturnType<typeof createClient>>;
  studioId: string;
  input: ConvertInputShape;
  oldId: string;
  targetId: string;
  payload: CarryPayload;
  withSetup: boolean;
}): Promise<ConvertToMultiplexResult> {
  const { supabase, input, payload, targetId } = ctx;
  const read = await readReplacement(supabase, ctx.studioId, input, targetId);
  if (read.kind === "fail") return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true };
  // More than one reading group cannot be revised from here: refuse plainly (the form stays editable, nothing is recorded).
  if (read.kind === "many") return { ok: false, error: MULTIPLEX_CONVERT_MANY_GROUPS };
  const T = read.value;
  const t = T.target;
  // THE REPLACEMENT'S OWN IDENTITY (never the browser's, never the placeholder sentinel): the capture is recorded against what the create stored.
  if (!t.studio_machine_id || !t.machine_mode_key || t.machine_profile_id !== XCELL_PUR_PROFILE_ID) return { ok: false, error: NO_MACHINE };
  const sent = ctx.withSetup ? input.initialSetup!.groups : [];
  const canonForm = canonNormalize(toCanonInput(payload, sent.flatMap((g) => g.readings as CanonReadingInput[])));
  // THE STATES THIS ATTEMPT CAN HAVE LEFT THE REPLACEMENT IN: untouched (T), fully the form (canonForm), or the form's shared fields with T's readings (the update landed, the capture did not).
  const midway: CanonReplacement = { ...canonForm, readings: T.canon.readings };
  const confirmedStates = [T.canon, canonForm, midway];
  /** A partial result for this attempt: carries a version only for a state this attempt confirmed; another tab's edit is a refusal with no version. */
  const partialWithVersion = async (error: string, extra: { unresolved?: boolean } = {}): Promise<ConvertToMultiplexResult> => {
    const v = await versionOfConfirmed(supabase, ctx.studioId, input, targetId, confirmedStates);
    if (v.kind === "changed") return { ok: false, error: CHANGED_ELSEWHERE };
    return { ok: false, error, partial: true, ...extra, ...(v.kind === "confirmed" ? { replacementToken: v.token } : {}) };
  };
  const retire = async (): Promise<ConvertToMultiplexResult> => {
    const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: ctx.oldId, expectedUpdatedAt: input.expectedUpdatedAt ?? null, expectedPassIds: input.legacyPassIds ?? [] });
    if (!retired.ok && retired.changed) return { ok: false, error: CHANGED_ELSEWHERE };
    if (!retired.ok) return partialWithVersion(MULTIPLEX_CONVERT_PARTIAL);
    return { ok: true, newBlockId: targetId, ...(retired.latePass ? { notice: MULTIPLEX_CONVERT_LATE_PASS } : {}) };
  };

  const plan = planRetry({ submittedToken: input.replacementToken, tokenOfT: T.token, canonT: T.canon, canonForm });
  if (plan.kind === "finish") return retire();
  if (plan.kind === "refuse") {
    const error = plan.why === "readings_removed" ? READINGS_REMOVED : input.replacementToken ? CHANGED_ELSEWHERE : TOKENLESS_DIFFERS;
    const token = plan.token === "submitted" ? input.replacementToken : undefined;
    return { ok: false, error, ...(token ? { replacementToken: token } : {}) };
  }

  // APPLY: the diff of the form against the replacement.
  // THE VERSION THE CAPTURE MUST FIND: the block's version as THIS press last wrote or read it. If the update ran, its own result; otherwise the version read at the start.
  let confirmedVersion = T.target.updated_at;
  if (plan.shared) {
    const res = await updateTreatmentAreaWithEntryAction({
      clientId: input.clientId,
      sessionId: input.sessionId,
      blockId: targetId,
      firstEntryId: T.firstEntryId,
      expectedUpdatedAt: T.target.updated_at,
      mode: null,
      apilusModality: null,
      energyLevel: null,
      machineFrequency: null,
      minutesPerformed: payload.minutesPerformed,
      probeOptionKey: payload.probeOptionKey || null,
      probeLotNumber: payload.probeLotNumber,
      probeLotConfirmed: payload.probeLotConfirmed,
      probeInventoryItemId: payload.probeInventoryItemId,
      areas: payload.areas,
      readings: payload.readings,
      toleranceRating: payload.toleranceRating,
      reactionType: payload.reactionType,
      reactionNotes: payload.reactionNotes,
      cautionForNextSession: payload.cautionForNextSession,
      cautionNote: payload.cautionNote,
      numbingStatus: payload.numbingStatus,
      numbingNotes: payload.numbingNotes,
    } as never).catch(() => ({ ok: false as const, error: MULTIPLEX_CONVERT_PARTIAL, unresolved: true }));
    if (!res.ok) {
      if (res.unresolved) return partialWithVersion(res.error ?? MULTIPLEX_CONVERT_PARTIAL, { unresolved: true });
      // A STALE version (another tab saved the replacement between the read and this write) is "changed elsewhere" and hands back no version; any other definitive refusal is its own message
      // and keeps the version (nothing was written, the form stays editable).
      return /changed elsewhere|stale/i.test(res.error ?? "") ? { ok: false, error: CHANGED_ELSEWHERE } : { ok: false, error: res.error, replacementToken: T.token };
    }
    confirmedVersion = res.block.updated_at;
  }
  if (plan.readings) {
    // THE REVISION IS THE EXPECTED STAMP: if the readings moved since this press read them (another tab captured), nothing is recorded.
    const again = await readReplacement(supabase, ctx.studioId, input, targetId);
    if (again.kind !== "ok") return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true };
    if (again.value.top !== T.top || !readingsEqual(again.value.canon, T.canon)) return { ok: false, error: CHANGED_ELSEWHERE };
    const groups = sent.map((g) => (T.groupKey ? { groupKey: T.groupKey, newGroupRef: null, channels: g.channels, readings: g.readings } : g));
    const rec = await recordSetupSubmissionAction({
      blockId: targetId,
      machineId: t.studio_machine_id,
      modeKey: t.machine_mode_key,
      // The key names the revision it revises: A, then B, then A again is a THIRD capture (never answered with the first), while a double press of one change is one key.
      idempotencyKey: captureKey(ctx.oldId, targetId, canonForm.readings, sent.map((g) => g.channels), T.top),
      groups: groups as never,
      clientId: input.clientId,
      sessionId: input.sessionId,
      // THE DATABASE'S OWN CHECK, in the capture's transaction: a capture recorded by another tab after the re-read above moved the block's version, so this write is refused rather than layered on top as the newest readings.
      expectedUpdatedAt: confirmedVersion,
    });
    if (!rec.ok) {
      if (rec.code === "rejected" && /changed elsewhere/i.test(rec.error ?? "")) return { ok: false, error: CHANGED_ELSEWHERE };
      const v = await versionOfConfirmed(supabase, ctx.studioId, input, targetId, confirmedStates);
      if (v.kind === "changed") return { ok: false, error: CHANGED_ELSEWHERE };
      const token = v.kind === "confirmed" ? { replacementToken: v.token } : {};
      return rec.code === "unknown" ? { ok: false, error: rec.error ?? MULTIPLEX_CONVERT_PARTIAL, partial: true, unresolved: true, ...token } : { ok: false, error: rec.error ?? MULTIPLEX_CONVERT_PARTIAL, ...token };
    }
  }
  return retire();
}

/**
 * THE ONE RETIRE, photo-safe: void the area's live passes, retire the block alone, then re-check for a pass added in between and void it too. Never the 0123
 * area-remove (it voids block-scoped photos). Every step is safe to repeat. Returns false when a step failed (a retry finishes the rest).
 *
 * WHILE THE EARLIER AREA IS LIVE, TWO THINGS MUST MATCH WHAT THE PRESS (OR THE BANNER) SAW, or the retire is REFUSED (CHANGED_ELSEWHERE). A refusal at the FIRST check voids nothing. A refusal at the
 * SECOND check (just before the block is retired) can come after the passes this press saw were voided: those stay voided (soft-deleted, with the retire reason); the block and any pass the press did NOT see stay live:
 *  - its version (a block edit by another tab moves it), and
 *  - its set of live pass ids. ADDING a pass does NOT move the block's version (add_electrolysis_pass writes only the entries), so the version cannot see it: a live pass outside
 *    the set the caller saw is another tab's, is never voided here, and refuses the retire. Checked right before the first void and again right before the block is retired.
 * The retire commands themselves take no version, so what remains is the gap between the last read and the command. A retired area is not checked: a retry finishes it, and a pass
 * added after the block was retired is voided at the end and reported (`latePass`).
 */
async function retireLegacyArea(input: { supabase: Awaited<ReturnType<typeof createClient>>; clientId: string; sessionId: string; blockId: string; expectedUpdatedAt: string | null; expectedPassIds: string[] }): Promise<{ ok: boolean; latePass: boolean; changed?: boolean }> {
  const readBlock = async (): Promise<{ live: boolean; moved: boolean } | null> => {
    const { data, error } = await input.supabase.from("session_blocks").select("updated_at, deleted_at").eq("id", input.blockId).maybeSingle();
    if (error || !data) return null;
    const live = data.deleted_at === null;
    return { live, moved: live && (input.expectedUpdatedAt === null || data.updated_at !== input.expectedUpdatedAt) };
  };
  const livePassIds = async (): Promise<string[] | null> => {
    const { data, error } = await input.supabase.from("electrolysis_entries").select("id").eq("block_id", input.blockId).is("deleted_at", null);
    return error ? null : (data ?? []).map((e) => String(e.id));
  };
  const seen = new Set(input.expectedPassIds ?? []);
  // A live pass this press did not see (or no record of what it saw while the area is live) is never voided.
  const unseen = (ids: string[], live: boolean) => live && ids.some((id) => !seen.has(id));
  const voidIds = async (ids: string[]): Promise<boolean> => {
    for (const id of ids) {
      const form = new FormData();
      form.set("id", id);
      form.set("session_id", input.sessionId);
      form.set("client_id", input.clientId);
      form.set("reason", MULTIPLEX_CONVERT_RETIRE_REASON);
      try {
        await deleteElectrolysisEntryAction(form);
      } catch (err) {
        // Already voided (a retry, or another tab) is the state we want. Anything else stops here.
        if (!(err instanceof Error && /already been removed/i.test(err.message))) return false;
      }
    }
    return true;
  };
  const before = await readBlock();
  const ids = await livePassIds();
  if (!before || !ids) return { ok: false, latePass: false };
  if (before.moved || unseen(ids, before.live)) return { ok: false, latePass: false, changed: true };
  if (!(await voidIds(ids))) return { ok: false, latePass: false };
  // On an area that is ALREADY retired, a live pass is by definition one this press did not see (a late pass whose earlier cleanup failed): voiding it is reported, whichever call does it.
  const sweptUnseen = !before.live && ids.some((id) => !seen.has(id));
  // An unreadable (or missing) state is NOT "already retired": report it so the press is retried, never success with the old area still live.
  const mid = await readBlock();
  if (!mid) return { ok: false, latePass: false };
  if (mid.live) {
    // Every pass this press saw is voided now, so ANY live pass is one added since: refuse, leave it and the area live.
    const rest = await livePassIds();
    if (!rest) return { ok: false, latePass: false };
    if (mid.moved || rest.length > 0) return { ok: false, latePass: false, changed: true };
    const r = await softDeleteSessionBlockAction({ clientId: input.clientId, sessionId: input.sessionId, blockId: input.blockId, reason: MULTIPLEX_CONVERT_RETIRE_REASON });
    if (!r.ok) return { ok: false, latePass: false };
  }
  // A pass added after the block was retired would stay live on a retired block: void it now, and say so.
  const lateIds = await livePassIds();
  if (!lateIds || !(await voidIds(lateIds))) return { ok: false, latePass: false };
  return { ok: true, latePass: sweptUnseen || lateIds.length > 0 };
}

/**
 * FINISH an interrupted switch: RETIRE-ONLY, it NEVER creates. The server proves the twin is live, native MultiPlex, in this session and studio, and LATER than the
 * legacy area, and that the legacy area is live with no machine identity. Only then is the legacy area retired by the same photo-safe route.
 */
export async function finishMultiplexSwitchAction(input: { clientId: string; sessionId: string; legacyBlockId: string; twinBlockId: string; legacyUpdatedAt: string; legacyPassIds: string[] }): Promise<{ ok: true; notice?: string } | { ok: false; error: string }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return { ok: false, error: "Inactive practitioners cannot log sessions." };
  try {
    await assertSessionForClient(studio.id, input.clientId, input.sessionId);
  } catch (cause) {
    if (cause instanceof SessionLineageError) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
    throw cause;
  }
  const supabase = await createClient();
  const { data: rows, error } = await supabase
    .from("session_blocks")
    .select("id, session_id, studio_id, sort_order, updated_at, deleted_at, delete_reason, machine_profile_id, studio_machine_id, machine_mode_key, probe_key, probe_lot_number, primary_area, side")
    .eq("studio_id", studio.id)
    .eq("session_id", input.sessionId)
    .in("id", [input.legacyBlockId, input.twinBlockId]);
  if (error) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  const legacy = (rows ?? []).find((r) => r.id === input.legacyBlockId);
  const twin = (rows ?? []).find((r) => r.id === input.twinBlockId);
  if (
    !legacy || !twin || legacy.id === twin.id ||
    legacy.machine_profile_id !== null || legacy.studio_machine_id !== null ||
    (legacy.deleted_at !== null && legacy.delete_reason !== MULTIPLEX_CONVERT_RETIRE_REASON) ||
    twin.deleted_at !== null || twin.machine_profile_id !== XCELL_PUR_PROFILE_ID || twin.machine_mode_key !== XCELL_MULTIPLEX_MODE_KEY ||
    !(Number(twin.sort_order) > Number(legacy.sort_order))
  ) {
    return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  }
  // THE PAIR IS PROVEN BY THE CONVERSION'S OWN RECORD: the keyed create's claim maps `mpx-convert-<legacy id>[-gN]` to the area it made (read here with the
  // practitioner's own session, never trusted from the browser). That holds however the shared fields were edited in the same Save. THE RECORD IS THE ONLY PROOF: there is no look-alike match.
  const { data: claimRows, error: claimErr } = await supabase
    .from("treatment_area_create_claims")
    .select("idempotency_key, block_id")
    .eq("session_id", input.sessionId)
    .like("idempotency_key", "mpx-convert-%");
  const claims = (claimRows ?? []).flatMap((r) => {
    const oldId = convertClaimOldId(String(r.idempotency_key));
    return oldId && typeof r.block_id === "string" ? [{ oldId, newId: r.block_id, generation: convertClaimGeneration(String(r.idempotency_key)) }] : [];
  });
  // THE SAME PAIR PREDICATE the banner uses: ANY recorded replacement of this area is accepted (not only the highest generation); a failed claim read refuses.
  if (!pairsWith(legacy as never, twin as never, claims, !claimErr)) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  if (legacy.deleted_at === null && (typeof input.legacyUpdatedAt !== "string" || !validPassIds(input.legacyPassIds))) return { ok: false, error: OUT_OF_DATE };
  // THE VERSION THE BANNER SAW: the earlier area changed since (another tab edited it) is refused with the area left live.
  if (legacy.deleted_at === null && legacy.updated_at !== input.legacyUpdatedAt) return { ok: false, error: CHANGED_ELSEWHERE };
  const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: legacy.id, expectedUpdatedAt: input.legacyUpdatedAt, expectedPassIds: input.legacyPassIds ?? [] });
  if (!retired.ok && retired.changed) return { ok: false, error: CHANGED_ELSEWHERE };
  if (retired.ok && retired.latePass) return { ok: true, notice: MULTIPLEX_CONVERT_LATE_PASS };
  return retired.ok ? { ok: true } : { ok: false, error: "The earlier area could not be fully removed yet. Nothing new was made. Press Remove this earlier area again to finish." };
}

/** How many live photos are attached to this area, for the panel's line about them. Read-only. */
export async function areaPhotoCountAction(input: { clientId: string; sessionId: string; blockId: string }): Promise<{ ok: true; count: number } | { ok: false }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active) return { ok: false };
  try {
    await assertSessionForClient(studio.id, input.clientId, input.sessionId);
  } catch (cause) {
    if (cause instanceof SessionLineageError) return { ok: false };
    throw cause;
  }
  const supabase = await createClient();
  const { count, error } = await supabase
    .from("treatment_images")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studio.id)
    .eq("client_id", input.clientId)
    .eq("session_id", input.sessionId)
    .eq("session_block_id", input.blockId)
    .is("deleted_at", null);
  return error ? { ok: false } : { ok: true, count: count ?? 0 };
}
