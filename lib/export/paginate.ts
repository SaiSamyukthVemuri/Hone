export const EXPORT_PAGE_SIZE = 1000;

export const EXPORT_MAX_PAGES = 500;

export type PageResult<T> = {
  data: T[] | null;
  error: { message: string } | null;
};

export type PageFactory<T> = (from: number, to: number) => PromiseLike<PageResult<T>>;

export const EXPORT_MAX_READ_ATTEMPTS = 3;

export type FetchAllRowsOptions<T> = {
  pageSize?: number;
  maxPages?: number;
  rowKey?: (row: T) => string;
};

export async function fetchAllRows<T>(
  makePage: PageFactory<T>,
  opts: FetchAllRowsOptions<T> = {},
): Promise<PageResult<T>> {
  if (opts.rowKey) return fetchAllRowsWithBoundaryCheck(makePage, opts.rowKey, opts);
  const pageSize = opts.pageSize ?? EXPORT_PAGE_SIZE;
  const maxPages = opts.maxPages ?? EXPORT_MAX_PAGES;
  const all: T[] = [];

  for (let page = 0; page < maxPages; page++) {
    const from = page * pageSize;
    const { data, error } = await makePage(from, from + pageSize - 1);
    if (error) return { data: null, error };
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < pageSize) return { data: all, error: null };
  }

  return pageLimitRefusal(maxPages, pageSize);
}

function pageLimitRefusal<T>(maxPages: number, pageSize: number): PageResult<T> {
  return {
    data: null,
    error: {
      message: `Export read exceeded ${maxPages} pages (${maxPages * pageSize} rows); refusing to return a partial table.`,
    },
  };
}

async function fetchAllRowsWithBoundaryCheck<T>(
  makePage: PageFactory<T>,
  rowKey: (row: T) => string,
  opts: { pageSize?: number; maxPages?: number },
): Promise<PageResult<T>> {
  const pageSize = opts.pageSize ?? EXPORT_PAGE_SIZE;
  const maxPages = opts.maxPages ?? EXPORT_MAX_PAGES;
  const capacity = maxPages * pageSize;
  if (pageSize < 2) {
    return {
      data: null,
      error: {
        message: `Export read with a row key needs a page size of at least 2 (got ${pageSize}); refusing to return a partial table.`,
      },
    };
  }

  attempts: for (let attempt = 0; attempt < EXPORT_MAX_READ_ATTEMPTS; attempt++) {
    const all: T[] = [];
    let boundaryKey: string | null = null;

    for (let page = 0; ; page++) {
      const from = page === 0 ? 0 : all.length - 1;
      const { data, error } = await makePage(from, from + pageSize - 1);
      if (error) return { data: null, error };
      const rows = data ?? [];

      if (page > 0) {
        if (rows.length === 0 || rowKey(rows[0]) !== boundaryKey) continue attempts;
        all.push(...rows.slice(1));
      } else {
        all.push(...rows);
      }
      if (all.length >= capacity) return pageLimitRefusal(maxPages, pageSize);
      if (rows.length < pageSize) return { data: all, error: null };

      const key = rowKey(rows[rows.length - 1]);
      if (typeof key !== "string" || key === "") {
        return {
          data: null,
          error: {
            message:
              "Export read has no row key at a page boundary (is the key column selected?); refusing to return a partial table.",
          },
        };
      }
      boundaryKey = key;
    }
  }

  return {
    data: null,
    error: {
      message: `Export read changed while it was being read (${EXPORT_MAX_READ_ATTEMPTS} attempts); refusing to return a partial table.`,
    },
  };
}

export function assertDeterministicOrder(
  table: string,
  orderedColumns: ReadonlyArray<string>,
  tiebreak = "id",
): void {
  if (orderedColumns[orderedColumns.length - 1] !== tiebreak) {
    throw new Error(
      `Export read of "${table}" paginates on a non-deterministic order ` +
        `[${orderedColumns.join(", ")}]; the final ordering column must be "${tiebreak}".`,
    );
  }
}
