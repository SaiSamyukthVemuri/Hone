import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let href = location.hash.slice(1) || "/calendar?view=day";
let pending = "";

const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function go(next: string) {
  pending = next;
  emit();
  location.hash = next;
}
export function settled() {
  if (!pending) return;
  pending = "";
  emit();
}
addEventListener("hashchange", () => {
  href = location.hash.slice(1);
  emit();
});

export const useHref = () => useSyncExternalStore(subscribe, () => href);
export const usePendingHref = () => useSyncExternalStore(subscribe, () => pending);
