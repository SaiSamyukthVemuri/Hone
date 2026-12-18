
export type RankedReceptionist = { id: string; active: boolean; created_at: string };

export function receptionistsOverLimit(rows: readonly RankedReceptionist[], seatLimit: number): Set<string> {
  const active = rows
    .filter((r) => r.active)
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return new Set(active.slice(Math.max(0, seatLimit)).map((r) => r.id));
}
