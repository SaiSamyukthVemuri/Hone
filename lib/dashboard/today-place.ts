import type { FoldsShown } from "@/lib/dashboard/today-list";

export const TODAY_PLACE_KEY = "hone.today.place";

export type TodayPlace = {
  key: string;
  throughRow: boolean;
  row: string | null;
  offset: number;
  pageTop: number;
  open: string[];
  shown: FoldsShown;
};

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function todayPlaceKey(at: { studioId: string; practitionerId: string; day: string; scope: string }): string {
  return [at.studioId, at.practitionerId, at.day, at.scope].join(":");
}

function isPlace(value: unknown): value is TodayPlace {
  const place = value as Partial<TodayPlace> | null;
  return (
    typeof place === "object" && place !== null &&
    typeof place.key === "string" &&
    typeof place.throughRow === "boolean" &&
    (place.row === null || typeof place.row === "string") &&
    [place.offset, place.pageTop].every((n) => typeof n === "number" && Number.isFinite(n)) &&
    Array.isArray(place.open) && place.open.every((id) => typeof id === "string") &&
    typeof place.shown?.waiting === "boolean" && typeof place.shown.finished === "boolean"
  );
}

export function saveTodayPlace(store: Store, place: TodayPlace): void {
  try {
    store.setItem(TODAY_PLACE_KEY, JSON.stringify(place));
  } catch {
    return;
  }
}

export function readTodayPlace(store: Store, key: string, cameBack: boolean): TodayPlace | null {
  try {
    const place: unknown = JSON.parse(store.getItem(TODAY_PLACE_KEY) ?? "null");
    return isPlace(place) && place.key === key && (place.throughRow || cameBack) ? place : null;
  } catch {
    return null;
  }
}

export function forgetTodayPlace(store: Store): void {
  try {
    store.removeItem(TODAY_PLACE_KEY);
  } catch {
    return;
  }
}
