import { displayArea } from "@/lib/sessions/display-area";
import { BILATERAL_LABEL } from "@/lib/sessions/side-labels";
import type { SessionBlockSide } from "@/lib/types/database";

export type Laterality =
  | "left"
  | "right"
  | "bilateral"
  | "midline"
  | "not_applicable";

export const LATERALITY_VALUES: ReadonlyArray<Laterality> = [
  "left",
  "right",
  "bilateral",
  "midline",
  "not_applicable",
];

export const LATERALITY_LABELS: Record<Laterality, string> = {
  left: "Left",
  right: "Right",
  bilateral: BILATERAL_LABEL,
  midline: "Midline",
  not_applicable: "N/A",
};

export function isLaterality(v: unknown): v is Laterality {
  return typeof v === "string" && (LATERALITY_VALUES as readonly string[]).includes(v);
}

export type BlockArea = {
  area: string;
  laterality: Laterality;
};

export function legacySideToLaterality(
  side: SessionBlockSide | string | null | undefined,
): Laterality {
  switch (side) {
    case "left":
      return "left";
    case "right":
      return "right";
    case "bilateral":
      return "bilateral";
    case "center":
      return "midline";
    default:
      return "not_applicable";
  }
}

export function lateralityToLegacySide(lat: Laterality): SessionBlockSide | null {
  switch (lat) {
    case "left":
      return "left";
    case "right":
      return "right";
    case "bilateral":
      return "bilateral";
    case "midline":
      return "center";
    case "not_applicable":
      return "n/a";
    default:
      return null;
  }
}

function withLaterality(laterality: Laterality, a: string): string {
  switch (laterality) {
    case "left":
      return `Left ${a}`;
    case "right":
      return `Right ${a}`;
    case "bilateral":
      return `Bilateral ${a}`;
    case "midline":
      return `Midline ${a}`;
    case "not_applicable":
    default:
      return a;
  }
}

export function formatAreaLabel(area: BlockArea): string {
  return withLaterality(area.laterality, displayArea(area.area.trim()));
}

function formatAreaValue(area: BlockArea): string {
  return withLaterality(area.laterality, area.area.trim());
}

export function blockAreasLabel(
  structuredAreas: ReadonlyArray<BlockArea> | null | undefined,
  legacy: { primary_area?: string | null; side?: SessionBlockSide | string | null },
): string | null {
  const areas = resolveBlockAreas(structuredAreas ?? null, legacy);
  if (areas.length === 0) return null;
  return areas.map(formatAreaLabel).join(" · ");
}

export function exportBlockAreaColumns(
  structuredAreas: ReadonlyArray<BlockArea> | null | undefined,
  legacy: { primary_area?: string | null; side?: SessionBlockSide | string | null },
): { block_areas: string | null; block_areas_label: string | null } {
  const areas = resolveBlockAreas(structuredAreas ?? null, legacy);
  if (areas.length === 0) return { block_areas: null, block_areas_label: null };
  return {
    block_areas: areas.map(formatAreaValue).join("; "),
    block_areas_label: areas.map(formatAreaLabel).join("; "),
  };
}

export function resolveBlockAreas(
  childRows: ReadonlyArray<BlockArea> | null | undefined,
  legacy: { primary_area?: string | null; side?: SessionBlockSide | string | null },
): BlockArea[] {
  if (childRows && childRows.length > 0) {
    return childRows.map((r) => ({ area: r.area, laterality: r.laterality }));
  }
  const area = (legacy.primary_area ?? "").trim();
  if (!area) return [];
  return [{ area, laterality: legacySideToLaterality(legacy.side) }];
}

export function deriveLegacyProjection(areas: ReadonlyArray<BlockArea>): {
  primaryArea: string | null;
  side: SessionBlockSide | null;
} {
  if (areas.length === 0) return { primaryArea: null, side: null };
  const primaryArea = areas[0].area.trim() || null;
  const first = areas[0].laterality;
  const allSame = areas.every((a) => a.laterality === first);
  return { primaryArea, side: allSame ? lateralityToLegacySide(first) : null };
}
