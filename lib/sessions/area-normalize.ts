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

export type ClinicalResponseInput = {
  toleranceRating?: number | null;
  reactionType?: string | null;
  reactionNotes?: string | null;
  cautionForNextSession?: boolean;
  cautionNote?: string | null;
  numbingStatus?: string | null;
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

const AREA_MAX = 60;

export type AreaSetInput = ReadonlyArray<{ area?: string | null; laterality?: string | null }>;

export function normalizeAreaSet(
  input: AreaSetInput,
): { ok: true; value: BlockArea[] } | { ok: false; error: string } {
  const out: BlockArea[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const area = (raw.area ?? "").trim();
    if (area.length === 0) continue;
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

export function commentsForEntryEdit(r: { comments?: string | null }, updatingEntry: boolean): string | null {
  if (!updatingEntry) return normalizedComments(r);
  return typeof r.comments === "string" && r.comments.trim() ? r.comments : null;
}

export function normalizedChips(r: { observationChips?: string[] | null }): string[] {
  return normalizeChips(r.observationChips);
}

export function areaDetailColumn(areaRows: ReadonlyArray<unknown> | null, detail: string | null): string | null {
  return areaRows !== null && areaRows.length === 0 ? null : detail;
}

export function trimmedOrNull(v: string | null | undefined): string | null {
  const t = (v ?? "").trim();
  return t.length === 0 ? null : t;
}
