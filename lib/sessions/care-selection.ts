export type CareShortcut = { id: string; label: string };
export type CareAction = { id: string; shortcutId: string; label: string; recordedAt: string };
// Constraint: add maps each selected shortcut id to the wording shown when it was selected.
export type CareDraft = { add: ReadonlyMap<string, string>; remove: ReadonlySet<string> };

export const EMPTY_CARE_DRAFT: CareDraft = { add: new Map(), remove: new Set() };
export const CARE_SELECTION_LIMIT = 40;
// Constraint: actions from archived shortcuts stay live; the loaded set can exceed one save.
export const CARE_RECORDED_LIMIT = 1000;

export function careDraftDirty(draft: CareDraft): boolean {
  return draft.add.size > 0 || draft.remove.size > 0;
}

export function toggleCareShortcut(draft: CareDraft, shortcut: CareShortcut): CareDraft {
  const add = new Map(draft.add);
  if (add.has(shortcut.id)) add.delete(shortcut.id);
  else add.set(shortcut.id, shortcut.label);
  return { add, remove: draft.remove };
}

export function toggleCareRemoval(draft: CareDraft, actionId: string): CareDraft {
  const remove = new Set(draft.remove);
  if (remove.has(actionId)) remove.delete(actionId);
  else remove.add(actionId);
  return { add: draft.add, remove };
}

export function offeredCareShortcuts(
  shortcuts: ReadonlyArray<CareShortcut>,
  live: ReadonlyArray<CareAction>,
  draft: CareDraft,
): CareShortcut[] {
  const recorded = new Set(live.map((a) => a.shortcutId));
  const listed = new Set(shortcuts.map((s) => s.id));
  const withdrawn = [...draft.add].filter(([id]) => !listed.has(id)).map(([id, label]) => ({ id, label }));
  return [...shortcuts.map((s) => ({ id: s.id, label: draft.add.get(s.id) ?? s.label })), ...withdrawn].filter((s) => !recorded.has(s.id));
}

// Constraint: sent with the wording selected, so the save is refused if the shortcut changed.
export function careSavePayload(
  live: ReadonlyArray<CareAction>,
  draft: CareDraft,
): { seen: string[]; add: string[]; addLabels: string[]; remove: string[] } {
  const liveIds = new Set(live.map((a) => a.id));
  const recorded = new Set(live.map((a) => a.shortcutId));
  const add = [...draft.add].filter(([id]) => !recorded.has(id));
  return {
    seen: live.map((a) => a.id),
    add: add.map(([id]) => id),
    addLabels: add.map(([, label]) => label),
    remove: [...draft.remove].filter((id) => liveIds.has(id)),
  };
}
