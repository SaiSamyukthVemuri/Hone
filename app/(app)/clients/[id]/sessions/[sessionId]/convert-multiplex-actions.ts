"use server";

import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { assertSessionForClient, SessionLineageError } from "@/lib/sessions/session-lineage";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { XCELL_MULTIPLEX_MODE_KEY } from "@/lib/machines/xcell-route";
import {
  MULTIPLEX_CONVERT_CHANGED,
  MULTIPLEX_CONVERT_FAILED,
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
import { createTreatmentAreaWithEntryAction, updateTreatmentAreaWithEntryAction } from "./block-actions";
import { readingsForBlockAction, recordSetupSubmissionAction } from "./machine-setup-actions";
import { createHash } from "node:crypto";
import type { InitialSetupInput } from "./block-actions";

export type ConvertSharedFields = Partial<Pick<Parameters<typeof createTreatmentAreaWithEntryAction>[0],
  "minutesPerformed" | "probeOptionKey" | "probeLotNumber" | "probeLotConfirmed" | "probeInventoryItemId" | "areas" | "readings" |
  "toleranceRating" | "reactionType" | "reactionNotes" | "cautionForNextSession" | "cautionNote" | "numbingStatus" | "numbingNotes">>;

export type ConvertToMultiplexResult =
  | { ok: true; newBlockId: string; notice?: string }
  | {
      ok: false;
      error: string;
      partial?: boolean;
      unresolved?: boolean;
      replacementToken?: string;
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
const OUT_OF_DATE = "This page is out of date. Reload, then try again.";
const validPassIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const ALREADY_SWITCHED = "This area changed in another tab. Reload the chart to see it. Nothing was changed.";
const STALE_REFUSED ="This settings block was changed elsewhere. Reload the session and re-apply your edit.";
const LOT_TOO_LONG = "The lot number is too long (120 characters at most). Nothing was changed.";
const MULTIPLEX_CONVERT_MANY_GROUPS = "This MultiPlex area holds more than one set of readings, so the readings cannot be changed from this switch. Open the MultiPlex area and record them there. Nothing was changed.";
const NO_AREA = "Choose a treatment area before saving treatment details.";
const CARRY_COLUMNS =
  "id, session_id, updated_at, deleted_at, delete_reason, machine_profile_id, studio_machine_id, machine_mode_key, minutes_performed, probe_key, probe_label, probe_type, probe_size, primary_area, side, custom_area_detail, block_name, block_notes, probe_lot_number, probe_inventory_item_id, probe_lot_confirmed, tolerance_rating, reaction_type, reaction_notes, caution_for_next_session, caution_note, numbing_status, numbing_notes";

type CarryPayload = ReturnType<typeof buildLegacyCarry>["payload"];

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

function captureKey(oldId: string, newId: string, readings: unknown, channels: unknown, revision: number): string {
  const h = createHash("sha256").update(`${oldId}|${newId}|${revision}|${JSON.stringify(readings)}|${JSON.stringify(channels)}`).digest("hex");
  return `mpx-capture-${h.slice(0, 32)}`;
}

export async function convertAreaToMultiplexAction(input: {
  clientId: string;
  sessionId: string;
  blockId: string;
  multiplexDeviceId: string;
  generation?: number;
  shared?: ConvertSharedFields;
  expectedUpdatedAt?: string | null;
  legacyPassIds: string[];
  replacementToken?: string | null;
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
  if (old.machine_profile_id !== null || old.studio_machine_id !== null) {
    return { ok: false, error: "This area already has a machine recorded, so it cannot be switched." };
  }

  const [{ data: areaRows, error: areaErr }, { data: entryRows, error: entryErr }] = await Promise.all([
    supabase.from("session_block_areas").select("area, laterality, display_order").eq("session_block_id", old.id).order("display_order", { ascending: true }),
    supabase
      .from("electrolysis_entries")
      .select("id, deleted_at, hairs_treated, comments, observation_chips")
      .eq("block_id", old.id)
      .or(`deleted_at.is.null,delete_reason.eq."${MULTIPLEX_CONVERT_RETIRE_REASON}"`)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(1),
  ]);
  if (areaErr || entryErr) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  if (old.deleted_at === null && !validPassIds(input.legacyPassIds)) return { ok: false, error: OUT_OF_DATE };
  if (old.deleted_at === null && (!input.expectedUpdatedAt || old.updated_at !== input.expectedUpdatedAt)) return { ok: false, error: STALE_REFUSED };
  if (old.deleted_at === null) {
    const { data: caps, error: capsErr } = await supabase.from("treatment_setup_captures").select("id").eq("session_block_id", old.id).limit(1);
    if (capsErr) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
    if ((caps ?? []).length > 0) return { ok: false, error: HAS_CAPTURES_UNCHANGED };
    const { data: liveRows, error: liveErr } = await supabase.from("electrolysis_entries").select("id").eq("block_id", old.id).eq("session_id", input.sessionId).is("deleted_at", null);
    if (liveErr) return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
    const live = new Set((liveRows ?? []).map((r) => String(r.id)));
    const seen = new Set(input.legacyPassIds);
    if (live.size !== seen.size || [...seen].some((id) => !live.has(id))) return { ok: false, error: STALE_REFUSED };
  }
  const { payload: base } = buildLegacyCarry(
    { ...old, structured_areas: (areaRows ?? []).map((a) => ({ area: a.area as string, laterality: a.laterality as never })) },
    (entryRows ?? []) as never,
  );
  const overlaid = overlayShared(base, input.shared);
  if (!overlaid.ok) return { ok: false, error: READ_REFUSED };
  const payload = overlaid.payload;
  const withSetup = input.initialSetup != null && input.initialSetup.groups.length > 0;
  if ((payload.probeLotNumber ?? "").trim().length > 120) return { ok: false, error: LOT_TOO_LONG };
  if (payload.areas.length === 0 && withSetup) return { ok: false, error: NO_AREA };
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
  if (payload.probeInventoryItemId) {
    const { data: item, error: itemErr } = await supabase
      .from("record_keeping_sterile_items")
      .select("lot_number, probe_key, expiry_date, date_discarded")
      .eq("studio_id", studio.id)
      .eq("id", payload.probeInventoryItemId)
      .maybeSingle();
    const todayIso = new Date().toISOString().slice(0, 10);
    const lotSame = !itemErr && !!item && String(item.lot_number ?? "").trim() === String(payload.probeLotNumber ?? "").trim() && String(item.lot_number ?? "").trim() !== "";
    const probeSame = !!item && String(item.probe_key ?? "").trim() === String(payload.probeOptionKey ?? "").trim() && String(payload.probeOptionKey ?? "").trim() !== "";
    const notCurrent = !!item && (item.date_discarded != null || (item.expiry_date != null && String(item.expiry_date) < todayIso));
    if (!(lotSame && probeSame && (!notCurrent || payload.probeLotConfirmed))) payload.probeInventoryItemId = null;
  }
  if (old.deleted_at !== null && old.delete_reason !== MULTIPLEX_CONVERT_RETIRE_REASON) {
    return { ok: false, error: MULTIPLEX_CONVERT_FAILED };
  }

  const { data: claimRows, error: claimErr } = await supabase
    .from("treatment_area_create_claims")
    .select("idempotency_key, block_id")
    .eq("session_id", input.sessionId)
    .like("idempotency_key", `mpx-convert-${old.id}%`);
  if (claimErr) return { ok: false, error: MULTIPLEX_CONVERT_UNKNOWN };
  const claims = (claimRows ?? []).flatMap((r) => {
    const oldId = convertClaimOldId(String(r.idempotency_key));
    return oldId === old.id.toLowerCase() && typeof r.block_id === "string" ? [{ oldId, newId: r.block_id, generation: convertClaimGeneration(String(r.idempotency_key)) }] : [];
  });
  const createWith = (key: string) =>
    createTreatmentAreaWithEntryAction({
      ...payload,
      clientId: input.clientId,
      sessionId: input.sessionId,
      mode: null,
      apilusModality: null,
      energyLevel: null,
      machineFrequency: null,
      createKey: key,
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
    const liveTwins = (claimed ?? [])
      .filter((b) => b.deleted_at === null && pairsWith({ id: old.id, sort_order: Number(old.sort_order ?? 0) } as never, b as never, claims, true))
      .sort((x, y) => gen(y.id as string) - gen(x.id as string));
    if (liveTwins[0]) {
      return adoptExistingReplacement({ supabase, studioId: studio.id, input, oldId: old.id, targetId: liveTwins[0].id as string, payload, withSetup });
    }
  }
  // The earlier area is already retired and no live replacement pairs with it: the switch finished in
  // another tab and its MultiPlex area was then removed. A Save from a stale tab must not recreate it.
  if (old.deleted_at !== null) return { ok: false, error: ALREADY_SWITCHED };

  const generation = claims.length > 0 ? Math.max(...claims.map((c) => c.generation ?? 0)) + 1 : 0;
  const key = multiplexConvertKey(old.id, generation);
  const created = await createWith(key);
  if (!created.ok) {
    if (/already used|save key|retry key/i.test(created.error)) return { ok: false, error: MULTIPLEX_CONVERT_CHANGED, nextGeneration: generation + 1 };
    return { ok: false, error: created.error, ...(created.unresolved ? { partial: true, unresolved: true } : {}) };
  }
  const newBlockId = created.block.id;

  const { data: made, error: madeErr } = await supabase.from("session_blocks").select("id, deleted_at").eq("studio_id", studio.id).eq("id", newBlockId).maybeSingle();
  if (madeErr || !made) return { ok: false, error: MULTIPLEX_CONVERT_UNKNOWN, partial: true, unresolved: true };
  if (made.deleted_at !== null) {
    return { ok: false, error: MULTIPLEX_CONVERT_NEW_AREA_REMOVED, nextGeneration: generation + 1 };
  }

  const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: old.id, expectedUpdatedAt: input.expectedUpdatedAt ?? null, expectedPassIds: input.legacyPassIds ?? [] });
  if (!retired.ok) {
    if (retired.hasCaptures) return { ok: false, error: HAS_CAPTURES_KEPT };
    if (retired.changed) return { ok: false, error: CHANGED_ELSEWHERE };
    const mine = canonNormalize(toCanonInput(payload, withSetup ? (input.initialSetup!.groups.flatMap((g) => g.readings) as CanonReadingInput[]) : []));
    const v = await versionOfConfirmed(supabase, studio.id, input, newBlockId, [mine]);
    if (v.kind === "changed") return { ok: false, error: CHANGED_ELSEWHERE };
    return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true, ...(v.kind === "confirmed" ? { replacementToken: v.token } : {}) };
  }
  return { ok: true, newBlockId };
}

type ConvertInputShape = Parameters<typeof convertAreaToMultiplexAction>[0];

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

type ReplacementState = {
  target: OldBlock;
  firstEntryId: string | null;
  groupKey: string | null;
  top: number;
  canon: CanonReplacement;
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
const HAS_CAPTURES_UNCHANGED = "This area has recorded machine settings, so it can't be switched to MultiPlex. It stays as it is. Nothing was changed.";
const HAS_CAPTURES_KEPT = "This area has recorded machine settings, so it can't be switched to MultiPlex. It stays as it is, and the new MultiPlex area is kept.";
const NO_MACHINE = "The new MultiPlex area has no machine recorded, so this switch cannot be finished from here. Reload the chart.";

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
  if (read.kind === "many") return { ok: false, error: MULTIPLEX_CONVERT_MANY_GROUPS };
  const T = read.value;
  const t = T.target;
  if (!t.studio_machine_id || !t.machine_mode_key || t.machine_profile_id !== XCELL_PUR_PROFILE_ID) return { ok: false, error: NO_MACHINE };
  const sent = ctx.withSetup ? input.initialSetup!.groups : [];
  const canonForm = canonNormalize(toCanonInput(payload, sent.flatMap((g) => g.readings as CanonReadingInput[])));
  const midway: CanonReplacement = { ...canonForm, readings: T.canon.readings };
  const confirmedStates = [T.canon, canonForm, midway];
  const partialWithVersion = async (error: string, extra: { unresolved?: boolean } = {}): Promise<ConvertToMultiplexResult> => {
    const v = await versionOfConfirmed(supabase, ctx.studioId, input, targetId, confirmedStates);
    if (v.kind === "changed") return { ok: false, error: CHANGED_ELSEWHERE };
    return { ok: false, error, partial: true, ...extra, ...(v.kind === "confirmed" ? { replacementToken: v.token } : {}) };
  };
  const retire = async (): Promise<ConvertToMultiplexResult> => {
    const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: ctx.oldId, expectedUpdatedAt: input.expectedUpdatedAt ?? null, expectedPassIds: input.legacyPassIds ?? [] });
    if (!retired.ok && retired.hasCaptures) return { ok: false, error: HAS_CAPTURES_KEPT };
    if (!retired.ok && retired.changed) return { ok: false, error: CHANGED_ELSEWHERE };
    if (!retired.ok) return partialWithVersion(MULTIPLEX_CONVERT_PARTIAL);
    return { ok: true, newBlockId: targetId };
  };

  const plan = planRetry({ submittedToken: input.replacementToken, tokenOfT: T.token, canonT: T.canon, canonForm });
  if (plan.kind === "finish") return retire();
  if (plan.kind === "refuse") {
    const error = plan.why === "readings_removed" ? READINGS_REMOVED : input.replacementToken ? CHANGED_ELSEWHERE : TOKENLESS_DIFFERS;
    const token = plan.token === "submitted" ? input.replacementToken : undefined;
    return { ok: false, error, ...(token ? { replacementToken: token } : {}) };
  }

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
      customAreaDetail: payload.customAreaDetail,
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
      return /changed elsewhere|stale/i.test(res.error ?? "") ? { ok: false, error: CHANGED_ELSEWHERE } : { ok: false, error: res.error, replacementToken: T.token };
    }
    confirmedVersion = res.block.updated_at;
  }
  if (plan.readings) {
    const again = await readReplacement(supabase, ctx.studioId, input, targetId);
    if (again.kind !== "ok") return { ok: false, error: MULTIPLEX_CONVERT_PARTIAL, partial: true };
    if (again.value.top !== T.top || !readingsEqual(again.value.canon, T.canon)) return { ok: false, error: CHANGED_ELSEWHERE };
    const groups = sent.map((g) => (T.groupKey ? { groupKey: T.groupKey, newGroupRef: null, channels: g.channels, readings: g.readings } : g));
    const rec = await recordSetupSubmissionAction({
      blockId: targetId,
      machineId: t.studio_machine_id,
      modeKey: t.machine_mode_key,
      idempotencyKey: captureKey(ctx.oldId, targetId, canonForm.readings, sent.map((g) => g.channels), T.top),
      groups: groups as never,
      clientId: input.clientId,
      sessionId: input.sessionId,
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

async function retireLegacyArea(input: { supabase: Awaited<ReturnType<typeof createClient>>; clientId: string; sessionId: string; blockId: string; expectedUpdatedAt: string | null; expectedPassIds: string[] }): Promise<{ ok: boolean; changed?: boolean; hasCaptures?: boolean }> {
  const { data, error } = await input.supabase.rpc("retire_multiplex_legacy_area", {
    p_session_id: input.sessionId,
    p_client_id: input.clientId,
    p_block_id: input.blockId,
    p_expected_updated_at: input.expectedUpdatedAt,
    p_seen_pass_ids: input.expectedPassIds ?? [],
    p_reason: MULTIPLEX_CONVERT_RETIRE_REASON,
  });
  if (error) return { ok: false };
  if (data === "changed") return { ok: false, changed: true };
  if (data === "has_captures") return { ok: false, hasCaptures: true };
  if (data === "retired" || data === "already_retired") return { ok: true };
  return { ok: false };
}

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
  const { data: claimRows, error: claimErr } = await supabase
    .from("treatment_area_create_claims")
    .select("idempotency_key, block_id")
    .eq("session_id", input.sessionId)
    .like("idempotency_key", "mpx-convert-%");
  const claims = (claimRows ?? []).flatMap((r) => {
    const oldId = convertClaimOldId(String(r.idempotency_key));
    return oldId && typeof r.block_id === "string" ? [{ oldId, newId: r.block_id, generation: convertClaimGeneration(String(r.idempotency_key)) }] : [];
  });
  if (!pairsWith(legacy as never, twin as never, claims, !claimErr)) return { ok: false, error: MULTIPLEX_FINISH_REFUSED };
  if (legacy.deleted_at === null && (typeof input.legacyUpdatedAt !== "string" || !validPassIds(input.legacyPassIds))) return { ok: false, error: OUT_OF_DATE };
  if (legacy.deleted_at === null && legacy.updated_at !== input.legacyUpdatedAt) return { ok: false, error: CHANGED_ELSEWHERE };
  const retired = await retireLegacyArea({ supabase, clientId: input.clientId, sessionId: input.sessionId, blockId: legacy.id, expectedUpdatedAt: input.legacyUpdatedAt, expectedPassIds: input.legacyPassIds ?? [] });
  if (!retired.ok && retired.hasCaptures) return { ok: false, error: HAS_CAPTURES_KEPT };
  if (!retired.ok && retired.changed) return { ok: false, error: CHANGED_ELSEWHERE };
  return retired.ok ? { ok: true } : { ok: false, error: "The earlier area could not be fully removed yet. Nothing new was made. Press Remove this earlier area again to finish." };
}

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
