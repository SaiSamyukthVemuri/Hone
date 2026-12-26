export const ID_CHUNK = 80;

export const ROW_CAP = 1000;

export function chunkIds<T>(ids: readonly T[], size: number = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

export type ChunkRead<Row> = { data: Row[] | null; error: unknown };

export async function readInChunks<Row>(
  ids: readonly string[],
  read: (chunk: string[]) => PromiseLike<ChunkRead<Row>>,
  atOnce = Infinity,
): Promise<{ ok: true; rows: Row[] } | { ok: false }> {
  const chunks = chunkIds(ids);
  const parts: Array<ChunkRead<Row>> = [];
  while (parts.length < chunks.length) parts.push(...await Promise.all(chunks.slice(parts.length, parts.length + atOnce).map((c) => read(c))));
  const rows: Row[] = [];
  for (const p of parts) {
    if (p.error) return { ok: false };
    if ((p.data?.length ?? 0) >= ROW_CAP) return { ok: false };
    rows.push(...(p.data ?? []));
  }
  return { ok: true, rows };
}
