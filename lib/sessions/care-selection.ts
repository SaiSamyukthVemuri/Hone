export type CareShortcut = { id: string; label: string };
export type CareAction = { id: string; shortcutId: string; label: string; recordedAt: string };
export type CareDraft = { add: ReadonlySet<string>; remove: ReadonlySet<string> };

export const EMPTY_CARE_DRAFT: CareDraft = { add: new Set(), remove: new Set() };
export const CARE_SELECTION_LIMIT = 40;
// Constraint: actions from archived shortcuts stay live; the loaded set can exceed one save.
export const CARE_RECORDED_LIMIT = 1000;

export function careDraftDirty(draft: CareDraft): boolean {
  return draft.add.size > 0 || draft.remove.size > 0;
}

export function toggleCareShortcut(draft: CareDraft, shortcutId: string): CareDraft {
  const add = new Set(draft.add);
  if (add.has(shortcutId)) add.delete(shortcutId);
  else add.add(shortcutId);
  return { add, remove: draft.remove };
}

export function toggleCareRemoval(draft: CareDraft, actionId: string): CareDraft {
  const remove = new Set(draft.remove);
  if (remove.has(actionId)) remove.delete(actionId);
  else remove.add(actionId);
  return { add: draft.add, remove };
}

export function offeredCareShortcuts(shortcuts: ReadonlyArray<CareShortcut>, live: ReadonlyArray<CareAction>): CareShortcut[] {
  const recorded = new Set(live.map((a) => a.shortcutId));
  return shortcuts.filter((s) => !recorded.has(s.id));
}

export function careSavePayload(
  live: ReadonlyArray<CareAction>,
  shortcuts: ReadonlyArray<CareShortcut>,
  draft: CareDraft,
): { seen: string[]; add: string[]; addLabels: string[]; remove: string[] } {
  const liveIds = new Set(live.map((a) => a.id));
  const offered = new Map(offeredCareShortcuts(shortcuts, live).map((s) => [s.id, s.label]));
  const add = [...draft.add].filter((id) => offered.has(id));
  return {
    seen: live.map((a) => a.id),
    add,
    addLabels: add.map((id) => offered.get(id) as string),
    remove: [...draft.remove].filter((id) => liveIds.has(id)),
  };
}
