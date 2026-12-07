const GENERIC_BLOCK_NAME_RE = /^treatment\s+\d+$/i;

export function bucketize(blockName: string | null | undefined): string {
  if (!blockName) return "Other";
  const trimmed = blockName.trim();
  if (!trimmed) return "Other";
  if (trimmed.toLowerCase() === "main") return "Other";
  if (GENERIC_BLOCK_NAME_RE.test(trimmed)) return "Other";
  return trimmed;
}

export const AREA_BUCKET_SEPARATOR = " · ";

export type AreaBucketRow = {
  area: string;
  display_order?: number | null;
  created_at?: string | null;
  id?: string | null;
};

export type AreaBucketBlock = {
  block_name?: string | null;
  primary_area?: string | null;
  structured_areas?: ReadonlyArray<AreaBucketRow> | null;
};

function orderedAreas(rows: ReadonlyArray<AreaBucketRow>): AreaBucketRow[] {
  return [...rows].sort((a, b) => {
    const ao = a.display_order ?? 0;
    const bo = b.display_order ?? 0;
    if (ao !== bo) return ao - bo;
    const ac = a.created_at ?? "";
    const bc = b.created_at ?? "";
    if (ac !== bc) return ac < bc ? -1 : 1;
    const ai = a.id ?? "";
    const bi = b.id ?? "";
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });
}

export type MinutesBucketBlock = AreaBucketBlock & {
  minutes_performed?: number | null;
};

export type AreaMinutesBreakdown = {
  area: string;
  minutes: number;
  percentage: number;
};

export function buildAreaMinutesBreakdown(
  blocks: ReadonlyArray<MinutesBucketBlock>,
): AreaMinutesBreakdown[] {
  const minutesByArea = new Map<string, number>();
  let total = 0;
  for (const block of blocks) {
    const minutes = block.minutes_performed ?? 0;
    if (minutes === 0) continue;
    const area = resolveAreaBucketLabel(block);
    minutesByArea.set(area, (minutesByArea.get(area) ?? 0) + minutes);
    total += minutes;
  }
  if (total === 0) return [];

  const out: AreaMinutesBreakdown[] = [];
  for (const [area, minutes] of minutesByArea) {
    out.push({
      area,
      minutes,
      percentage: Math.round((minutes / total) * 100),
    });
  }
  out.sort((a, b) => b.minutes - a.minutes);
  return out;
}

export function resolveAreaBucketLabel(block: AreaBucketBlock): string {
  const rows = block.structured_areas ?? [];
  if (rows.length > 0) {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const row of orderedAreas(rows)) {
      const name = (row.area ?? "").trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(name);
    }
    if (names.length > 0) {
      const canonical = [...names].sort((a, b) => {
        const al = a.toLowerCase();
        const bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return canonical.join(AREA_BUCKET_SEPARATOR);
    }
  }
  const legacy = block.primary_area?.trim();
  if (legacy && legacy.length > 0) return legacy;
  return bucketize(block.block_name ?? null);
}
