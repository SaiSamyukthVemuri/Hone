import { isTreatmentAreaId, TREATMENT_AREA_LABEL } from "@/lib/waitlist/treatment-area-catalog";

const UNDERSCORE_CODE = /\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g;

function codeLabel(code: string): string {
  const id = code.toLowerCase();
  if (isTreatmentAreaId(id)) return TREATMENT_AREA_LABEL[id];
  const words = id.split("_").join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// Constraint: display only; a stored area value is never rewritten with this label.
export function displayArea(area: string): string {
  return area.replace(UNDERSCORE_CODE, codeLabel);
}
