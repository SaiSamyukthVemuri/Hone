// THE CREATE PATH'S OWN NORMALIZERS, as pure functions with no I/O, so the create (block-actions.ts) and the in-place MultiPlex switch's retry comparison
// (lib/machines/multiplex-convert-canon.ts) use ONE set of rules for "what gets stored". A "use server" file may only export async functions, so they live here.
// Moved verbatim from block-actions.ts (HON-8); behaviour is unchanged.
import { normalizeChips } from "@/lib/observation-chips";
import { isLaterality, type BlockArea, type Laterality } from "@/lib/sessions/block-areas";
import {
  isNumbingStatus,
  isReactionType,
  isToleranceRating,
  normalizeNumbingNotes,
  type NumbingStatus,
  type ReactionType,
} from "@/lib/sessions/clinical-response";

// PR #190 (clinical memory, migration 0082). Structured client
// response per block. All optional; the DB CHECKs are the backstop,
// this validator surfaces clean errors. A caution note implies the
// caution flag so a practitioner who types a note but misses the
// checkbox still gets the flag on the next visit.
export type ClinicalResponseInput = {
  toleranceRating?: number | null;
  reactionType?: string | null;
  reactionNotes?: string | null;
  cautionForNextSession?: boolean;
  cautionNote?: string | null;
  // PR #279: whether the client used numbing (factual record). "" / null /
  // undefined -> Not recorded (NULL).
  numbingStatus?: string | null;
  // 0156: optional free-text numbing note. Kept ONLY when numbingStatus ===
  // 'used'; trimmed; blank -> NULL. Never used to infer the status.
  numbingNotes?: string | null;
};

export type ClinicalResponseColumns = {
  tolerance_rating: number | null;
  reaction_type: ReactionType | null;
  reaction_notes: string | null;
  caution_for_next_session: boolean;
  caution_note: string | null;
  numbing_status: NumbingStatus | null;
  numbing_notes: string | null;
};

export function normalizeClinicalResponse(
  input: ClinicalResponseInput,
):
  | { ok: true; columns: ClinicalResponseColumns }
  | { ok: false; error: string } {
  const rating = input.toleranceRating ?? null;
  if (rating !== null && !isToleranceRating(rating)) {
    return {
      ok: false,
      error: "Tolerance rating must be a whole number from 1 to 5.",
    };
  }
  const reaction = input.reactionType || null;
  if (reaction !== null && !isReactionType(reaction)) {
    return { ok: false, error: "Pick a skin response from the list." };
  }
  const reactionNotes = input.reactionNotes?.trim() || null;
  const cautionNote = input.cautionNote?.trim() || null;
  const cautionFlag = Boolean(input.cautionForNextSession) || cautionNote !== null;
  const numbing = input.numbingStatus || null;
  if (numbing !== null && !isNumbingStatus(numbing)) {
    return { ok: false, error: "Pick a numbing option from the list." };
  }
  // 0156: the optional numbing note is preserved ONLY when numbing was actually
  // used; trimmed, blank/whitespace -> NULL (shared pure helper). Status 'none'
  // or NULL/not-recorded stores NULL: a note without "used" is discarded, never
  // used to infer that numbing was used, and no placeholder is ever fabricated.
  const numbingNotes = normalizeNumbingNotes(numbing, input.numbingNotes);
  return {
    ok: true,
    columns: {
      tolerance_rating: rating,
      reaction_type: reaction,
      reaction_notes: reactionNotes,
      caution_for_next_session: cautionFlag,
      caution_note: cautionNote,
      numbing_status: numbing,
      numbing_notes: numbingNotes,
    },
  };
}


// ---------------------------------------------------------------------------
// Multi-area + per-area laterality (migration 0128, session_block_areas).
// ---------------------------------------------------------------------------
const AREA_MAX = 60;

export type AreaSetInput = ReadonlyArray<{ area?: string | null; laterality?: string | null }>;

// Validate + canonicalize the submitted area set: each area is 1..60 chars
// (canonical or a custom "Other" value, matching primary_area's flexibility);
// laterality is one of the approved values; duplicate (area, laterality) pairs
// are rejected (the DB unique enforces this too). Order is preserved.
export function normalizeAreaSet(
  input: AreaSetInput,
): { ok: true; value: BlockArea[] } | { ok: false; error: string } {
  const out: BlockArea[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const area = (raw.area ?? "").trim();
    if (area.length === 0) continue; // blank rows are dropped, not an error
    if (area.length > AREA_MAX) {
      return { ok: false, error: `Treatment area must be ${AREA_MAX} characters or fewer.` };
    }
    const lat = raw.laterality ?? "";
    if (!isLaterality(lat)) {
      return { ok: false, error: "Choose a side for every selected area." };
    }
    const key = area.toLowerCase() + ":" + lat;
    if (seen.has(key)) {
      return { ok: false, error: `"${area}" is selected twice with the same side.` };
    }
    seen.add(key);
    out.push({ area, laterality: lat as Laterality });
  }
  return { ok: true, value: out };
}


export function normalizedComments(r: { comments?: string | null }): string | null {
  return typeof r.comments === "string" && r.comments.trim().length > 0
    ? r.comments.trim()
    : null;
}

// Structured observation chips for the DB write: always a canonical, deduped
// array (never null: the column is jsonb NOT NULL default []). Unknown/garbage
// values collapse to [] rather than corrupting the clinical record.
export function normalizedChips(r: { observationChips?: string[] | null }): string[] {
  return normalizeChips(r.observationChips);
}

/**
 * THE STORED FREE-TEXT AREA DETAIL for a write that may carry a structured area set (HON-8). The detail ("left jaw corner") is KEPT beside the area rows: the chart title
 * renders "Left Chin · left jaw corner", the edit form sends the stored value back, and a whole-session copy already stores both. Only a save that removes every area
 * (`areaRows` is an empty set) clears it. `areaRows` null is the legacy single-area path, which always stored the detail.
 */
export function areaDetailColumn(areaRows: ReadonlyArray<unknown> | null, detail: string | null): string | null {
  return areaRows !== null && areaRows.length === 0 ? null : detail;
}

/** A carried free-text value as stored: trimmed, blank to null. */
export function trimmedOrNull(v: string | null | undefined): string | null {
  const t = (v ?? "").trim();
  return t.length === 0 ? null : t;
}
