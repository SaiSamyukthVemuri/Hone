import { AREAS, OTHER_AREA } from "@/lib/constants";

const CANONICAL_BY_LOWER = new Map(
  AREAS.map((a) => [a.toLowerCase(), a] as const),
);

export const TREATMENT_AREA_MAX = 60;

export function isCanonicalTreatmentArea(value: string | null | undefined): boolean {
  return CANONICAL_BY_LOWER.has((value ?? "").trim().toLowerCase());
}

export type AreaValidation =
  | { ok: true; value: string | null; custom: boolean }
  | { ok: false; error: string };

export function validateTreatmentArea(
  raw: string | null | undefined,
  areaIsCustom: boolean,
  maxLen: number = TREATMENT_AREA_MAX,
): AreaValidation {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) return { ok: true, value: null, custom: false };
  if (trimmed.length > maxLen) {
    return { ok: false, error: `Treatment area must be ${maxLen} characters or fewer.` };
  }
  const canonical = CANONICAL_BY_LOWER.get(trimmed.toLowerCase());
  if (canonical) {
    return { ok: true, value: canonical, custom: canonical === OTHER_AREA };
  }
  if (areaIsCustom) {
    return { ok: true, value: trimmed, custom: true };
  }
  return {
    ok: false,
    error:
      "That treatment area isn’t recognized. Pick one from the list, or choose “Other” to enter a custom area.",
  };
}
