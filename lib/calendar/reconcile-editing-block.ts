type Versioned = { id: string; updated_at: string };

export function reconcileEditingBlock<T extends Versioned>(editing: T | null, blocks: readonly T[]): T | null {
  if (!editing) return null;
  const fresh = blocks.find((b) => b.id === editing.id);
  if (!fresh) return null;
  return fresh.updated_at === editing.updated_at ? editing : fresh;
}
