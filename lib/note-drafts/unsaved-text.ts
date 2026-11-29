import { useSyncExternalStore } from "react";

// In-memory only (no browser storage): which open editors on this page hold text the person typed that no Save has recorded. The "drafts could not be
// checked" notice reads it, so a Reload that would throw that text away asks first.
const dirty = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function setEditorUnsaved(id: string, value: boolean): void {
  if (value === dirty.has(id)) return;
  if (value) dirty.add(id);
  else dirty.delete(id);
  emit();
}

export function useAnyUnsavedText(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => dirty.size > 0,
    () => false,
  );
}
