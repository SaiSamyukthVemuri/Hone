export function hashedNumberFor(studioId: string, slot: "A" | "B"): string {
  let h = 0x811c9dc5;
  for (const ch of `${studioId}:${slot}`) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return `+1416556${String(2000 + (h % 7000)).padStart(4, "0")}`;
}

const SLOTS = 7000;

export function makeNumberAllocator(start: number = Math.floor(Math.random() * SLOTS)) {
  const issued = new Map<string, string>();
  return (studioId: string, slot: "A" | "B"): string => {
    const key = `${studioId}:${slot}`;
    const existing = issued.get(key);
    if (existing) return existing;
    if (issued.size >= SLOTS) throw new Error("sms number allocator exhausted");
    const n = `+1416556${String(2000 + ((start + issued.size) % SLOTS)).padStart(4, "0")}`;
    issued.set(key, n);
    return n;
  };
}
