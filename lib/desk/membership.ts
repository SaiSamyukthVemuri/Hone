export type ReceptionistRow = { id: string; studio_id: string; display_name: string };

export type DeskMembership =
  | { kind: "none" }
  | { kind: "choose" }
  | { kind: "one" | "selected"; value: { studioId: string; receptionistId: string; displayName: string } };

function toValue(row: ReceptionistRow) {
  return { studioId: row.studio_id, receptionistId: row.id, displayName: row.display_name };
}

export function resolveDeskMembership(rows: readonly ReceptionistRow[], selectedStudioId: string | null): DeskMembership {
  if (rows.length === 0) return { kind: "none" };
  if (rows.length === 1) return { kind: "one", value: toValue(rows[0]) };
  if (selectedStudioId) {
    const match = rows.find((r) => r.studio_id === selectedStudioId);
    if (match) return { kind: "selected", value: toValue(match) };
  }
  return { kind: "choose" };
}
