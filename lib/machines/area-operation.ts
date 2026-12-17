export const AREA_OP_PARAM = "area_op";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isAreaOperationId(value: unknown): value is string {
  return typeof value === "string" && UUID_V4.test(value);
}

type ReadableParams = {
  getAll(name: string): string[];
  entries(): IterableIterator<[string, string]> | Iterable<[string, string]>;
};

export function readAreaOperationId(
  search: ReadableParams | string | null | undefined,
): string | null {
  if (search == null) return null;
  const params =
    typeof search === "string" ? new URLSearchParams(search) : search;
  const found = params.getAll(AREA_OP_PARAM);
  if (found.length !== 1) return null;
  return isAreaOperationId(found[0]) ? found[0] : null;
}

export function areaOperationSearch(
  search: ReadableParams | string | null | undefined,
  id: string | null,
): string {
  const params = new URLSearchParams(
    search == null
      ? ""
      : typeof search === "string"
        ? search
        :
          Array.from(search.entries()),
  );
  params.delete(AREA_OP_PARAM);
  if (id !== null) {
    if (!isAreaOperationId(id)) {
      throw new Error("area operation id must be a v4 uuid");
    }
    params.set(AREA_OP_PARAM, id);
  }
  return params.toString();
}

export function readAreaOperationIdFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  return readAreaOperationId(new URL(window.location.href).searchParams);
}

export function readAreaOperationIdAtMount(
  routerSearch: ReadableParams | string | null | undefined,
): string | null {
  if (typeof window === "undefined") return readAreaOperationId(routerSearch);
  return readAreaOperationIdFromLocation();
}

export function syncAreaOperationParam(id: string | null): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const next = areaOperationSearch(url.searchParams, id);
  const current = url.searchParams.toString();
  if (current === next) return;
  window.history.replaceState(
    window.history.state,
    "",
    `${url.pathname}${next ? `?${next}` : ""}${url.hash}`,
  );
}

export function settledAreaOperationHref(settledId: string): string | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  if (isAreaOperationId(settledId) && readAreaOperationId(url.searchParams) === settledId) {
    url.searchParams.delete(AREA_OP_PARAM);
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function clearAreaOperationParamIfOwned(ownedId: string | null): void {
  if (ownedId !== null && isAreaOperationId(ownedId) && readAreaOperationIdFromLocation() === ownedId) {
    syncAreaOperationParam(null);
  }
}
