import type { BlockArea, Laterality } from "@/lib/sessions/block-areas";

export const CUSTOM_AREA_MAX = 60;

export function normalizeCustomArea(raw: string | null | undefined): string {
  const collapsed = (raw ?? "").replace(/\s+/g, " ").trim();
  if (collapsed.length <= CUSTOM_AREA_MAX) return collapsed;
  return collapsed.slice(0, CUSTOM_AREA_MAX).trim();
}

export function canCommitCustomArea(raw: string | null | undefined): boolean {
  return normalizeCustomArea(raw).length > 0;
}

export function areaAlreadySelected(
  value: ReadonlyArray<BlockArea>,
  area: string,
): boolean {
  const key = normalizeCustomArea(area).toLowerCase();
  if (key.length === 0) return false;
  return value.some((a) => a.area.trim().toLowerCase() === key);
}

export type AreaCommit =
  | { status: "blank"; value: ReadonlyArray<BlockArea> }
  // The area is already selected: the set is returned UNCHANGED (one
  // submission never adds a second row for the same area).
  | { status: "duplicate"; value: ReadonlyArray<BlockArea>; area: string }
  // Exactly one row appended, at the end, with the default N/A laterality.
  | { status: "added"; value: ReadonlyArray<BlockArea>; area: string };

export function commitAreaToSet(
  value: ReadonlyArray<BlockArea>,
  raw: string | null | undefined,
  laterality: Laterality = "not_applicable",
): AreaCommit {
  const area = normalizeCustomArea(raw);
  if (area.length === 0) return { status: "blank", value };
  if (areaAlreadySelected(value, area)) return { status: "duplicate", value, area };
  return { status: "added", value: [...value, { area, laterality }], area };
}
