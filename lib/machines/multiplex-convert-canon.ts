// THE ONE REPRESENTATION OF "WHAT THE REPLACEMENT AREA HOLDS" for the in-place MultiPlex switch (HON-8). Pure: no I/O, no framework.
//
// WHY IT EXISTS. A retry after a partial switch has to decide whether the replacement already equals the form, and what to write if it does not. That is only
// correct if the form's intended state and the replacement's stored state are derived by the SAME rules the create used when it stored them. Before this module they
// were derived separately (the create's normalizers in block-actions.ts, a hand-written `comparable()` in the retry), and every drift between them was a defect:
// an empty numbing note the create stores as null, the machine placeholder sentinel, the capture key, the token.
//
// THE RULE. `canonNormalize` is the only function that turns "a form" or "stored rows projected into the form's shape" into the canonical value. It calls the create's own
// normalizers (lib/sessions/area-normalize.ts, moved out of block-actions.ts) rather than re-implementing them. `canonFromStored(rows) = canonNormalize(project(rows))`, so a legacy
// stored value is normalized the same way and never refuses forever. The token is the digest of the canonical value, so "equal" and "same version" cannot disagree.
import { createHash } from "node:crypto";
import { normalizeAreaSet, normalizeClinicalResponse, normalizedChips, normalizedComments } from "@/lib/sessions/area-normalize";

/** Bump when the canonical shape changes: a token from another version never validates. */
export const CANON_VERSION = "v2";

export type CanonReadingValue = { kind: "value"; value: number } | { kind: "text"; value: string } | { kind: "absent"; reason: string };
export type CanonReadingInput = { stageKey?: string | null; fieldKey: string; value: CanonReadingValue };

/** The FORM's shape; stored rows are projected into it. Every field optional: a missing one is the "not recorded" value. */
export type CanonInput = {
  minutesPerformed?: number | null;
  probeOptionKey?: string | null;
  probeLotNumber?: string | null;
  probeLotConfirmed?: boolean | null;
  probeInventoryItemId?: string | null;
  areas?: ReadonlyArray<{ area?: string | null; laterality?: string | null }> | null;
  toleranceRating?: number | null;
  reactionType?: string | null;
  reactionNotes?: string | null;
  cautionForNextSession?: boolean | null;
  cautionNote?: string | null;
  numbingStatus?: string | null;
  numbingNotes?: string | null;
  hairsTreated?: number | null;
  comments?: string | null;
  observationChips?: string[] | null;
  readings?: ReadonlyArray<CanonReadingInput> | null;
};

export type CanonShared = {
  minutesPerformed: number | null;
  probeKey: string | null;
  probeLot: string | null;
  probeLotConfirmed: boolean;
  probeInventoryItemId: string | null;
  /** "area|laterality", sorted. */
  areas: string[];
  toleranceRating: number | null;
  reactionType: string | null;
  reactionNotes: string | null;
  cautionForNextSession: boolean;
  cautionNote: string | null;
  numbingStatus: string | null;
  numbingNotes: string | null;
  hairsTreated: number | null;
  comments: string | null;
  /** Sorted. */
  chips: string[];
};

export type CanonReplacement = {
  v: typeof CANON_VERSION;
  shared: CanonShared;
  /** Sorted [ "stage|field", valueKey ] pairs of the one reading group's top revision. */
  readings: Array<[string, string]>;
};

const finiteOrNull = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) ? n : null);
const trimOrNull = (s: unknown): string | null => (typeof s === "string" && s.trim() !== "" ? s.trim() : null);

/** One spelling of a reading value. Numbers by their value (`-0` is `0`); text EXACTLY as recorded (the validator records it as given); an absence by its reason. */
export function readingValueKey(v: CanonReadingValue): string {
  if (v.kind === "value") return `n:${v.value === 0 ? 0 : v.value}`;
  if (v.kind === "text") return `t:${v.value}`;
  return `a:${v.reason}`;
}
export const readingKey = (r: { stageKey?: string | null; fieldKey: string }): string => `${r.stageKey ?? ""}|${r.fieldKey}`;

export function canonReadings(rows: ReadonlyArray<CanonReadingInput> | null | undefined): Array<[string, string]> {
  const m = new Map<string, string>();
  for (const r of rows ?? []) m.set(readingKey(r), readingValueKey(r.value));
  return [...m].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/**
 * THE ONLY NORMALIZER. Never refuses: a value the create would refuse is still given a canonical spelling (blank to null, trimmed), so a legacy stored value cannot make a retry
 * refuse forever; the create/update calls remain the validators of what is written. Idempotent: canonNormalize(toInput(canonNormalize(x))) equals canonNormalize(x).
 */
export function canonNormalize(input: CanonInput): CanonReplacement {
  const lot = trimOrNull(input.probeLotNumber);
  const probeKey = trimOrNull(input.probeOptionKey);
  const clinical = normalizeClinicalResponse({
    toleranceRating: input.toleranceRating ?? null,
    reactionType: input.reactionType ?? null,
    reactionNotes: input.reactionNotes ?? null,
    cautionForNextSession: Boolean(input.cautionForNextSession),
    cautionNote: input.cautionNote ?? null,
    numbingStatus: input.numbingStatus ?? null,
    numbingNotes: input.numbingNotes ?? null,
  });
  const c = clinical.ok
    ? clinical.columns
    : {
        // LENIENT FALLBACK for a value the create would refuse (a legacy stored value, or a form value the create will refuse itself): the same blank/trim rules, no validation.
        tolerance_rating: finiteOrNull(input.toleranceRating),
        reaction_type: trimOrNull(input.reactionType),
        reaction_notes: trimOrNull(input.reactionNotes),
        caution_for_next_session: Boolean(input.cautionForNextSession) || trimOrNull(input.cautionNote) !== null,
        caution_note: trimOrNull(input.cautionNote),
        numbing_status: trimOrNull(input.numbingStatus),
        numbing_notes: trimOrNull(input.numbingStatus) === "used" ? trimOrNull(input.numbingNotes) : null,
      };
  const areaSet = normalizeAreaSet(input.areas ?? []);
  const areas = areaSet.ok
    ? areaSet.value.map((a) => `${a.area}|${a.laterality}`)
    : (input.areas ?? []).map((a) => `${(a.area ?? "").trim()}|${a.laterality ?? ""}`).filter((s) => !s.startsWith("|"));
  return {
    v: CANON_VERSION,
    shared: {
      minutesPerformed: finiteOrNull(input.minutesPerformed),
      probeKey,
      probeLot: lot,
      // A cleared lot or probe drops the link and the confirmation with it, exactly as the switch does before it creates.
      probeLotConfirmed: Boolean(input.probeLotConfirmed) && lot !== null,
      probeInventoryItemId: lot !== null && probeKey !== null ? trimOrNull(input.probeInventoryItemId) : null,
      areas: [...areas].sort(),
      toleranceRating: c.tolerance_rating,
      reactionType: c.reaction_type,
      reactionNotes: c.reaction_notes,
      cautionForNextSession: c.caution_for_next_session,
      cautionNote: c.caution_note,
      numbingStatus: c.numbing_status,
      numbingNotes: c.numbing_notes,
      hairsTreated: finiteOrNull(input.hairsTreated),
      comments: normalizedComments({ comments: input.comments ?? null }),
      chips: [...normalizedChips({ observationChips: input.observationChips ?? null })].sort(),
    },
    readings: canonReadings(input.readings),
  };
}

/** The canonical value as a form-shaped input again (the idempotence property: normalizing it changes nothing). */
export function canonToInput(c: CanonReplacement): CanonInput {
  const s = c.shared;
  return {
    minutesPerformed: s.minutesPerformed,
    probeOptionKey: s.probeKey,
    probeLotNumber: s.probeLot,
    probeLotConfirmed: s.probeLotConfirmed,
    probeInventoryItemId: s.probeInventoryItemId,
    areas: s.areas.map((a) => ({ area: a.slice(0, a.lastIndexOf("|")), laterality: a.slice(a.lastIndexOf("|") + 1) })),
    toleranceRating: s.toleranceRating,
    reactionType: s.reactionType,
    reactionNotes: s.reactionNotes,
    cautionForNextSession: s.cautionForNextSession,
    cautionNote: s.cautionNote,
    numbingStatus: s.numbingStatus,
    numbingNotes: s.numbingNotes,
    hairsTreated: s.hairsTreated,
    comments: s.comments,
    observationChips: s.chips,
    readings: c.readings.map(([k, v]) => {
      const i = k.indexOf("|");
      const value: CanonReadingValue = v.startsWith("n:") ? { kind: "value", value: Number(v.slice(2)) } : v.startsWith("t:") ? { kind: "text", value: v.slice(2) } : { kind: "absent", reason: v.slice(2) };
      return { stageKey: k.slice(0, i) || null, fieldKey: k.slice(i + 1), value };
    }),
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
export const canonEqual = (a: CanonReplacement, b: CanonReplacement): boolean => same(a, b);
export const sharedEqual = (a: CanonReplacement, b: CanonReplacement): boolean => same(a.shared, b.shared);
export const readingsEqual = (a: CanonReplacement, b: CanonReplacement): boolean => same(a.readings, b.readings);

/** The replacement's VERSION: the digest of its canonical value, prefixed with the canon version so a token of another shape never validates. */
export function canonToken(c: CanonReplacement): string {
  return `${CANON_VERSION}:${createHash("sha256").update(JSON.stringify(c)).digest("hex").slice(0, 32)}`;
}

/** A reading the replacement holds that the form no longer has (a clear, or a single-field removal): a capture cannot express a removal. */
export function readingsRemoved(t: CanonReplacement, form: CanonReplacement): boolean {
  const have = new Set(form.readings.map(([k]) => k));
  return t.readings.some(([k]) => !have.has(k));
}

export type RetryPlan =
  | { kind: "finish" }
  | { kind: "apply"; shared: boolean; readings: boolean }
  | {
      kind: "refuse";
      why: "changed_elsewhere" | "readings_removed";
      /** Which version the refusal hands back: NONE (a stale or version-less form is never given the replacement's current one; it must reload) or the one it was SENT (readings_removed only). */
      token: "none" | "submitted";
    };

/**
 * THE DECISION, as two tables and one rule (a replacement that is live and recorded for this area exists, and the fixed prefix of gates has already passed):
 *
 *   EQUAL (the form's canon is the replacement's), any token  -> finish: write nothing, retire.
 *   STALE token (sent, and not the replacement's)             -> refuse changed_elsewhere, hand back NO token.
 *   NO token                                                  -> refuse changed_elsewhere, hand back NO token (reload); never overwrite.
 *   VALID token   a reading the form no longer has            -> refuse readings_removed, keep the submitted token.
 *                 otherwise                                   -> apply: diff the FORM against the replacement (no three-way diff).
 */
export function planRetry(i: { submittedToken?: string | null; tokenOfT: string; canonT: CanonReplacement; canonForm: CanonReplacement }): RetryPlan {
  const { submittedToken, tokenOfT, canonT, canonForm } = i;
  // EQUAL FIRST, whatever the token: the replacement already holds exactly what the form holds, so there is nothing to overwrite and nothing to disagree about. This is what recovers an answer that was
  // lost AFTER the write committed (the form still carries the version from before it): it finishes the retire and writes nothing.
  if (canonEqual(canonT, canonForm)) return { kind: "finish" };
  if (submittedToken && submittedToken !== tokenOfT) return { kind: "refuse", why: "changed_elsewhere", token: "none" };
  if (!submittedToken) return { kind: "refuse", why: "changed_elsewhere", token: "none" };
  if (readingsRemoved(canonT, canonForm)) return { kind: "refuse", why: "readings_removed", token: "submitted" };
  return { kind: "apply", shared: !sharedEqual(canonT, canonForm), readings: !readingsEqual(canonT, canonForm) };
}

/**
 * THE CLOSED WORLD of columns the create can write for a native MultiPlex area (session_blocks, session_block_areas, electrolysis_entries). Every column of those three tables is either
 * compared by the canon (CANON_COLUMNS, and the CanonShared field that carries it) or EXCLUDED with the reason it need not be. tests/lib/machines/multiplex-convert-canon.test.ts fails on a
 * column that is in neither list (a new column added to the create must be decided here), and the DB property test checks the lists against information_schema.
 */
export const CANON_COLUMNS: Record<string, Record<string, keyof CanonShared>> = {
  session_blocks: {
    minutes_performed: "minutesPerformed",
    probe_key: "probeKey",
    probe_lot_number: "probeLot",
    probe_lot_confirmed: "probeLotConfirmed",
    probe_inventory_item_id: "probeInventoryItemId",
    tolerance_rating: "toleranceRating",
    reaction_type: "reactionType",
    reaction_notes: "reactionNotes",
    caution_for_next_session: "cautionForNextSession",
    caution_note: "cautionNote",
    numbing_status: "numbingStatus",
    numbing_notes: "numbingNotes",
  },
  session_block_areas: { area: "areas", laterality: "areas" },
  electrolysis_entries: { hairs_treated: "hairsTreated", comments: "comments", observation_chips: "chips" },
};
const BOOKKEEPING = "bookkeeping: identity, ordering, audit or timestamps; not part of what the practitioner entered";
const LEGACY_READING = "a legacy reading: NULL on a native area by design (the readings live in the reading groups, compared as `readings`)";
const MIRROR = "mirrors a block value that is compared on session_blocks";
const CARRIED_AS_STORED = "carried as stored from the earlier area by the server; not a form field, so not compared";
const DERIVED_PROBE = "derived server-side from probe_key by the catalog; probe_key is compared";
export const CANON_EXCLUDED: Record<string, Record<string, string>> = {
  session_blocks: {
    id: BOOKKEEPING, studio_id: BOOKKEEPING, session_id: BOOKKEEPING, sort_order: BOOKKEEPING, created_at: BOOKKEEPING, updated_at: BOOKKEEPING, deleted_at: BOOKKEEPING, deleted_by: BOOKKEEPING,
    delete_reason: BOOKKEEPING, started_at: BOOKKEEPING, ended_at: BOOKKEEPING,
    mode: LEGACY_READING, apilus_modality: LEGACY_READING, energy_level: LEGACY_READING, machine_frequency: LEGACY_READING, probe_type: "legacy free-text probe, never carried", probe_size: "legacy free-text probe, never carried",
    probe_brand: DERIVED_PROBE, probe_material: DERIVED_PROBE, probe_piece_type: DERIVED_PROBE, probe_shank: DERIVED_PROBE, probe_size_value: DERIVED_PROBE, probe_length: DERIVED_PROBE, probe_label: DERIVED_PROBE,
    primary_area: "legacy projection derived from the area rows, which are compared", side: "legacy projection derived from the area rows, which are compared",
    // Carried from the EARLIER AREA by the server (never a form field): the form cannot change them, so a retry has nothing of the practitioner's to compare. The create writes all three;
    // a retry's update writes the detail again from the same source and never writes the name or notes.
    custom_area_detail: CARRIED_AS_STORED, block_name: CARRIED_AS_STORED, block_notes: CARRIED_AS_STORED,
    machine_profile_id: "identity: read from the replacement itself, never compared or written by a retry", studio_machine_id: "identity: read from the replacement itself, never compared or written by a retry",
    machine_mode_key: "identity: read from the replacement itself, never compared or written by a retry",
  },
  session_block_areas: { id: BOOKKEEPING, session_block_id: BOOKKEEPING, studio_id: BOOKKEEPING, display_order: "order of the rows; the set is compared sorted", created_at: BOOKKEEPING },
  electrolysis_entries: {
    id: BOOKKEEPING, session_id: BOOKKEEPING, block_id: BOOKKEEPING, created_at: BOOKKEEPING, deleted_at: BOOKKEEPING, deleted_by: BOOKKEEPING, delete_reason: BOOKKEEPING,
    area: "legacy single-area text, derived", areas: "legacy projection derived from the area rows, which are compared", probe_size: MIRROR, probe_type: MIRROR, probe_lot_id: "unused by the switch (written NULL)",
    mode: LEGACY_READING, intensity: LEGACY_READING, duration_seconds: LEGACY_READING, pulse_count: LEGACY_READING, pulse_delay_seconds: LEGACY_READING, apilus_modality: LEGACY_READING,
    energy_level: LEGACY_READING, machine_frequency: LEGACY_READING, galvanic_ma: LEGACY_READING, galvanic_duration_seconds: LEGACY_READING, galvanic_intensity_percent: LEGACY_READING,
    thermolysis_intensity_percent: LEGACY_READING, thermolysis_duration_seconds: LEGACY_READING, units_of_lye: LEGACY_READING, minutes_performed: MIRROR,
  },
};
