export const PRINT_PAGE_SIZE = 1000;
export const PRINT_MAX_PAGES = 50;

export type PageResult<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

export async function readAllPages<T extends { id: string }>(
  page: (after: string | null) => PageResult<T>,
  opts: { pageSize?: number; maxPages?: number } = {},
): Promise<T[] | null> {
  const pageSize = opts.pageSize ?? PRINT_PAGE_SIZE;
  const maxPages = opts.maxPages ?? PRINT_MAX_PAGES;
  const out: T[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  for (let p = 0; p < maxPages; p += 1) {
    const { data, error } = await page(after);
    if (error || !data) return null;
    if (data.length > pageSize) return null;
    if (data.length === 0) return out;
    let prev: string | null = after;
    for (const row of data) {
      if (typeof row.id !== "string" || row.id.length === 0 || seen.has(row.id)) return null;
      if (prev !== null && row.id <= prev) return null;
      seen.add(row.id);
      prev = row.id;
    }
    out.push(...data);
    after = prev;
  }
  return null;
}
