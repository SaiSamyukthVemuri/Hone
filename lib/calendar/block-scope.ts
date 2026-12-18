export type BlockScopeNames = Readonly<Record<string, string>>;

export const ALL_PRACTITIONERS_LABEL = "All practitioners";

export function calendarBlockScopeLabel(
  practitionerId: string | null | undefined,
  names: BlockScopeNames,
): string {
  if (!practitionerId) return ALL_PRACTITIONERS_LABEL;
  const name = names[practitionerId];
  return name ? `Only ${name}` : "A former practitioner";
}

export function blockScopeNamesFor(
  capacityEnabled: boolean,
  activePractitioners: ReadonlyArray<{ id: string; display_name: string | null }>,
): BlockScopeNames | undefined {
  if (!capacityEnabled) return undefined;
  const names: Record<string, string> = {};
  for (const p of activePractitioners) names[p.id] = p.display_name?.trim() || "Practitioner";
  return names;
}

export type QuickBlockScope =
  | { kind: "self"; name: string }
  | { kind: "choose"; options: ReadonlyArray<{ id: string; name: string }>; defaultValue: string };

export const ALL_PRACTITIONERS_SCOPE_VALUE = "all";

export function quickBlockScopeFor(args: {
  names: BlockScopeNames | undefined;
  isOwner: boolean;
  currentPractitionerId: string;
  currentPractitionerName: string;
}): QuickBlockScope | undefined {
  if (!args.names) return undefined;
  if (!args.isOwner) {
    return { kind: "self", name: args.names[args.currentPractitionerId] ?? args.currentPractitionerName };
  }
  return {
    kind: "choose",
    options: Object.entries(args.names).map(([id, name]) => ({ id, name })),
    defaultValue: "",
  };
}

export function liveScopedRows<T extends { practitioner_id: string | null }>(
  capacityEnabled: boolean,
  rows: ReadonlyArray<T>,
): T[] {
  return capacityEnabled ? [...rows] : rows.filter((row) => row.practitioner_id == null);
}
