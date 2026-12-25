export type CareProvidedRow = { session_id: string; label_snapshot: string; recorded_at: string };

export function careProvidedLabelsBySession(rows: ReadonlyArray<CareProvidedRow>): Map<string, string[]> {
  const sorted = [...rows].sort((a, b) => (a.recorded_at < b.recorded_at ? -1 : a.recorded_at > b.recorded_at ? 1 : 0));
  const out = new Map<string, string[]>();
  for (const row of sorted) {
    const list = out.get(row.session_id) ?? [];
    list.push(row.label_snapshot);
    out.set(row.session_id, list);
  }
  return out;
}

export function careProvidedLine(labels: ReadonlyArray<string> | null | undefined): string | null {
  if (!labels || labels.length === 0) return null;
  return `Care provided: ${labels.join(", ")}`;
}
