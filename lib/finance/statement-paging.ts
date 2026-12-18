export const STUDIO_VISITS_PAGE_SIZE = 8;

export function parsePageParam(raw: string | string[] | undefined): number {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === "string" && /^[1-9]\d{0,5}$/.test(v) ? Number(v) : 1;
}

export function latestFirst(a: { startsAt: string; appointmentId: string }, b: { startsAt: string; appointmentId: string }): number {
  const ta = Date.parse(a.startsAt);
  const tb = Date.parse(b.startsAt);
  const fa = Number.isFinite(ta);
  const fb = Number.isFinite(tb);
  if (fa && fb && ta !== tb) return tb - ta;
  if (fa !== fb) return fa ? -1 : 1;
  return a.appointmentId < b.appointmentId ? -1 : a.appointmentId > b.appointmentId ? 1 : 0;
}

export type PageSlice<T> = { items: T[]; page: number; pages: number; from: number; to: number; total: number };

export function slicePage<T>(list: readonly T[], requested: number, size = STUDIO_VISITS_PAGE_SIZE): PageSlice<T> {
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, requested), pages);
  const start = (page - 1) * size;
  const items = list.slice(start, start + size);
  return { items, page, pages, from: total === 0 ? 0 : start + 1, to: start + items.length, total };
}
