const listeners = new Set<() => void>();

export function onCheckoutComplete(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function emitCheckoutComplete(): void {
  for (const listener of listeners) {
    try { listener(); } catch { continue; }
  }
}
