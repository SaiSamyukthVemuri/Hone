export type MergeableBlockRow = {
  id: string;
  created_at?: string | Date | number | null;
};

function usableId(row: unknown): string | null {
  if (row == null || typeof row !== "object") return null;
  const id = (row as { id?: unknown }).id;
  return typeof id === "string" && id.trim() !== "" ? id : null;
}

function createdAtRank(row: MergeableBlockRow): number {
  const raw = row.created_at;
  if (raw == null || raw === "") return Number.NEGATIVE_INFINITY;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? Number.NEGATIVE_INFINITY : raw.getTime();
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : Number.NEGATIVE_INFINITY;
  }
  if (typeof raw !== "string") return Number.NEGATIVE_INFINITY;
  const t = new Date(raw).getTime();
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

function populatedFieldCount(row: MergeableBlockRow): number {
  let n = 0;
  for (const value of Object.values(row as Record<string, unknown>)) {
    if (value !== null && value !== undefined) n += 1;
  }
  return n;
}

export function mergeMemoryBlockRows<T extends MergeableBlockRow>(
  direct: readonly T[] | null | undefined,
  childMatched: readonly T[] | null | undefined,
  cap: number,
): T[] {
  const byId = new Map<string, T>();

  for (const source of [direct ?? [], childMatched ?? []]) {
    for (const row of source) {
      const id = usableId(row);
      if (id == null) continue;
      const existing = byId.get(id);
      if (existing == null) {
        byId.set(id, row);
        continue;
      }
      if (populatedFieldCount(row) > populatedFieldCount(existing)) {
        byId.set(id, row);
      }
    }
  }

  const merged = [...byId.values()].sort((a, b) => {
    const rankA = createdAtRank(a);
    const rankB = createdAtRank(b);
    if (rankA !== rankB) return rankB > rankA ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  if (!Number.isFinite(cap) || cap <= 0) return [];
  return merged.slice(0, Math.floor(cap));
}
