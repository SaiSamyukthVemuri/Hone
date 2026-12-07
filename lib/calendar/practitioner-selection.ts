export const SELECTION_PARAM = "people";
export const EMPTY_SELECTION_MESSAGE = "Select a practitioner to view their calendar.";

export type SelectionMode = "all" | "some" | "none";

export type PractitionerSelection = {
  mode: SelectionMode;
  ids: ReadonlySet<string>;
};

const NONE = "none";

function splitIds(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function parseSelection(
  raw: string | string[] | null | undefined,
  listedIds: ReadonlyArray<string>,
): PractitionerSelection {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const listed = new Set(listedIds);
  if (value === undefined || value === null || value.trim() === "") {
    return { mode: "all", ids: listed };
  }
  if (value.trim() === NONE) return { mode: "none", ids: new Set() };
  const picked = [...new Set(splitIds(value))].filter((id) => listed.has(id));
  if (picked.length === 0) return { mode: "none", ids: new Set() };
  if (picked.length >= listed.size) return { mode: "all", ids: listed };
  return { mode: "some", ids: new Set(picked) };
}

export function serializeSelection(
  selectedIds: Iterable<string>,
  listedIds: ReadonlyArray<string>,
): string | undefined {
  const listed = new Set(listedIds);
  const picked = [...new Set(selectedIds)].filter((id) => listed.has(id));
  if (picked.length === 0) return NONE;
  if (picked.length >= listed.size) return undefined;
  return listedIds.filter((id) => picked.includes(id)).join(",");
}

export function isSelected(selection: PractitionerSelection, practitionerId: string | null): boolean {
  if (selection.mode === "all") return true;
  return practitionerId !== null && selection.ids.has(practitionerId);
}

export function filterBySelection<T extends { practitioner_id: string | null }>(
  rows: ReadonlyArray<T>,
  selection: PractitionerSelection,
): T[] {
  if (selection.mode === "all") return rows as T[];
  if (selection.mode === "none") return [];
  return rows.filter((r) => r.practitioner_id !== null && selection.ids.has(r.practitioner_id));
}

export function selectedPractitioners<T extends { id: string }>(
  listed: ReadonlyArray<T>,
  selection: PractitionerSelection,
): T[] {
  return listed.filter((p) => isSelected(selection, p.id));
}

export function withSelection(href: string, param: string | undefined): string {
  if (param === undefined) return href;
  const [path, query = ""] = href.split("?");
  const params = new URLSearchParams(query);
  params.set(SELECTION_PARAM, param);
  return `${path}?${params.toString()}`;
}

export const SELECTION_STORAGE_PREFIX = "hone:calendar:selection:v1:";
export const SIDEBAR_STORAGE_KEY = "hone:calendar:sidebar:v1";
const ID_RE = /^[0-9a-zA-Z-]+$/;
const ALL = "all";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function sanitizeStoredSelection(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw === ALL || raw === NONE) return raw;
  const ids = [...new Set(splitIds(raw))];
  if (ids.length === 0 || !ids.every((id) => ID_RE.test(id))) return null;
  return ids.join(",");
}

export function selectionStorageKey(studioId: string, viewerId: string | null | undefined): string | null {
  if (!viewerId || !ID_RE.test(viewerId) || !studioId) return null;
  return `${SELECTION_STORAGE_PREFIX}${studioId}:${viewerId}`;
}

export function readStoredSelection(
  storage: StorageLike | null | undefined,
  studioId: string,
  viewerId: string | null | undefined,
): string | null {
  try {
    const key = selectionStorageKey(studioId, viewerId);
    return key === null ? null : sanitizeStoredSelection(storage?.getItem(key));
  } catch {
    return null;
  }
}

export function clearLegacySelection(storage: Pick<Storage, "removeItem"> | null | undefined, studioId: string): void {
  try {
    if (!studioId) return;
    storage?.removeItem(SELECTION_STORAGE_PREFIX + studioId);
  } catch {
    // storage unavailable: nothing was stored here to remove.
  }
}

export function writeStoredSelection(
  storage: StorageLike | null | undefined,
  studioId: string,
  viewerId: string | null | undefined,
  param: string | undefined,
): void {
  try {
    const key = selectionStorageKey(studioId, viewerId);
    if (key === null) return;
    storage?.setItem(key, param ?? ALL);
  } catch {
    // storage unavailable (private window, blocked): the URL alone carries the selection.
  }
}

export function restoreParam(stored: string | null): string | null {
  return stored === null || stored === ALL ? null : stored;
}

export function firstVisitParam(
  stored: string | null,
  ownFirstId: string | null | undefined,
  listedIds: ReadonlyArray<string>,
): string | null {
  if (stored !== null) return restoreParam(stored);
  if (!ownFirstId || listedIds.length < 2 || !listedIds.includes(ownFirstId)) return null;
  return serializeSelection([ownFirstId], listedIds) ?? null;
}

export function decideFirstVisit(input: {
  decided: boolean;
  hasParam: boolean;
  readStored: () => string | null;
  ownFirstId: string | null | undefined;
  listedIds: ReadonlyArray<string>;
}): { decided: true; param: string | null } {
  if (input.hasParam || input.decided) return { decided: true, param: null };
  return { decided: true, param: firstVisitParam(input.readStored(), input.ownFirstId, input.listedIds) };
}

export function miniCalendarHref(view: "day" | "week" | "month", date: string): string {
  if (view === "day") return `/calendar?view=day&day=${date}`;
  if (view === "month") return `/calendar?view=month&month=${date.slice(0, 7)}-01&day=${date}`;
  return `/calendar?view=week&day=${date}`;
}
