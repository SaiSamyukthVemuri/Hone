import {
  fetchAllRows,
  type FetchAllRowsOptions,
  type PageFactory,
  type PageResult,
} from "./paginate";

function rowId<T>(row: T): string {
  return (row as { id?: string }).id as string;
}

export const EXPORT_PROVENANCE: unique symbol = Symbol("hone.export.provenance");

export type QueryProvenance = {
  readonly resource: string;
  readonly select: string;
};

export type ExportRead<T> = PageResult<T> & {
  readonly [EXPORT_PROVENANCE]: QueryProvenance;
};

export function readFinalSelect(page: unknown): string | null {
  const url = (page as { url?: unknown } | null | undefined)?.url;
  if (!url || typeof url !== "object") return null;
  const params = (url as { searchParams?: unknown }).searchParams;
  if (!params || typeof (params as URLSearchParams).get !== "function") return null;
  return (params as URLSearchParams).get("select");
}

function brand<T>(result: PageResult<T>, provenance: QueryProvenance): ExportRead<T> {
  return Object.defineProperty({ ...result }, EXPORT_PROVENANCE, {
    value: provenance,
    enumerable: false,
    writable: false,
    configurable: false,
  }) as ExportRead<T>;
}

export async function fetchExportRows<T>(
  resource: string,
  makePage: PageFactory<T>,
  opts: FetchAllRowsOptions<T> = {},
): Promise<ExportRead<T>> {
  let observed: string | null = null;
  let disagreement: string | null = null;
  let unreadable = false;

  const observedPage: PageFactory<T> = (from, to) => {
    const page = makePage(from, to);
    const select = readFinalSelect(page);
    if (select === null) {
      unreadable = true;
    } else if (observed === null) {
      observed = select;
    } else if (observed !== select) {
      disagreement ??= `page selects disagree: "${observed}" then "${select}"`;
    }
    return page;
  };

  const result = await fetchAllRows<T>(observedPage, {
    ...opts,
    rowKey: opts.rowKey ?? rowId,
  });

  if (unreadable || observed === null) {
    return brand(
      {
        data: null,
        error: {
          message: `export: could not read the executed SELECT for "${resource}"; refusing to audit a query it cannot see`,
        },
      },
      { resource, select: "" },
    );
  }
  if (disagreement) {
    return brand(
      { data: null, error: { message: `export: ${resource} ${disagreement}` } },
      { resource, select: observed },
    );
  }
  return brand(result, { resource, select: observed });
}

export type RpcPageFactory<T> = (afterId: string | null, limit: number) => PromiseLike<PageResult<T>>;

export type RpcSourceSpec = {
  readonly keyColumn: string;
  readonly returns: readonly string[];
};

export const EXPORT_RPC_PAGE_LIMIT = 1000;
const MAX_RPC_PAGES = 10_000;

export function emptyExportRpcRead<T>(resource: string, source: RpcSourceSpec): ExportRead<T> {
  return brand<T>({ data: [], error: null }, { resource, select: source.returns.join(", ") });
}

export async function fetchExportRpcRows<T extends Record<string, unknown>>(
  resource: string,
  source: RpcSourceSpec,
  call: RpcPageFactory<T>,
  limit: number = EXPORT_RPC_PAGE_LIMIT,
): Promise<ExportRead<T>> {
  const select = source.returns.join(", ");
  const fail = (message: string): ExportRead<T> =>
    brand<T>({ data: null, error: { message: `export: ${resource} ${message}` } }, { resource, select });
  const declared = new Set(source.returns);
  if (!declared.has(source.keyColumn)) return fail(`declares key column "${source.keyColumn}" that it does not return`);

  const rows: T[] = [];
  let after: string | null = null;
  let lastKey: string | null = null;
  for (let page = 0; page < MAX_RPC_PAGES; page += 1) {
    let result: PageResult<T>;
    try {
      result = await call(after, limit);
    } catch {
      return fail("read failed");
    }
    if (result.error) {
      const failed = fail(`read failed: ${result.error.message}`);
      const code = (result.error as { code?: string }).code;
      if (code) (failed.error as { code?: string }).code = code;
      return failed;
    }
    if (!Array.isArray(result.data)) return fail("read returned no data");
    for (const row of result.data) {
      const keys = new Set(Object.keys(row));
      const missing = source.returns.filter((c) => !keys.has(c));
      const extra = [...keys].filter((c) => !declared.has(c));
      if (missing.length > 0) return fail(`function did not return declared column(s): ${missing.join(", ")}`);
      if (extra.length > 0) return fail(`function returned undeclared column(s): ${extra.join(", ")}`);
      const key = row[source.keyColumn];
      if (typeof key !== "string" || key.length === 0) return fail(`row has no usable ${source.keyColumn}`);
      if (lastKey !== null && key <= lastKey) return fail(`${source.keyColumn} did not strictly increase between rows (refusing to return a partial table)`);
      lastKey = key;
      rows.push(row);
    }
    if (result.data.length < limit) return brand<T>({ data: rows, error: null }, { resource, select });
    const last = result.data[result.data.length - 1][source.keyColumn] as string;
    if (after !== null && last <= after) return fail(`${source.keyColumn} did not advance between pages (refusing to return a partial table)`);
    after = last;
  }
  return fail("exceeded the page budget (refusing to return a partial table)");
}

export function mapExportRows<A, B>(
  read: ExportRead<A>,
  fn: (rows: A[]) => B[],
): ExportRead<B> {
  const provenance = read[EXPORT_PROVENANCE];
  return brand<B>(
    { data: read.data === null ? null : fn(read.data), error: read.error },
    provenance,
  );
}

export function rowsForResource<T>(resource: string, read: ExportRead<T>): T[] {
  const provenance = provenanceOf(read);
  if (!provenance) {
    throw new Error(
      `export: rows written as ${resource} carry no query provenance, so they cannot be attributed to a query`,
    );
  }
  if (provenance.resource !== resource) {
    throw new Error(
      `export: rows produced for ${provenance.resource} cannot be written as ${resource}`,
    );
  }
  return read.data ?? [];
}

export function provenanceOf(value: unknown): QueryProvenance | null {
  if (value === null || typeof value !== "object") return null;
  const provenance = (value as Record<symbol, unknown>)[EXPORT_PROVENANCE];
  if (!provenance || typeof provenance !== "object") return null;
  const { resource, select } = provenance as Partial<QueryProvenance>;
  if (typeof resource !== "string" || typeof select !== "string") return null;
  return { resource, select };
}

export function selectedColumnsByResource(
  reads: ReadonlyArray<ExportRead<unknown>>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const read of reads) {
    const { resource, select } = read[EXPORT_PROVENANCE];
    out[resource] = select
      .split(",")
      // A column read under a PostgREST cast (`value_numeric::text`, so a numeric never passes through a JavaScript number) is still that column.
      .map((column) => column.trim().replace(/::[a-z_]+(\[\])?$/i, ""))
      .filter((column) => column.length > 0);
  }
  return out;
}
