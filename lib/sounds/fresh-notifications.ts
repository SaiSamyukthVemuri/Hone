export type FreshNotifications = { viewer: string; notifications: readonly { id: string; type: string }[] };
type Listener = (fresh: FreshNotifications) => void;
const listeners = new Set<Listener>();

export function onFreshNotifications(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function emitFreshNotifications({ viewer, notifications }: FreshNotifications): void {
  for (const listener of listeners) {
    try { listener({ viewer, notifications }); } catch { continue; }
  }
}
