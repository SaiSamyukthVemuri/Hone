import { FOLLOW_UP_REASONS, type FollowUpReason, type FollowUpRow } from "./follow-up-model";

export const FOLLOW_UP_PATH = "/dashboard/capacity";
export const FOLLOW_UP_PAGE_SIZE = 25;

export type FollowUpShow = "all" | FollowUpReason | "paused" | "finished" | "hidden";
export type FollowUpParams = { show: FollowUpShow; page: number };
type Raw = Record<string, string | string[] | undefined>;

const SHOWS: readonly string[] = [...FOLLOW_UP_REASONS, "paused", "finished", "hidden"];
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function isFollowUpView(raw: Raw): boolean {
  return first(raw.view) === "follow-up";
}

export function parseFollowUpParams(raw: Raw): FollowUpParams {
  const show = first(raw.show);
  const page = Number(first(raw.page));
  return { show: show !== undefined && SHOWS.includes(show) ? (show as FollowUpShow) : "all", page: Number.isSafeInteger(page) && page >= 1 ? page : 1 };
}

export function followUpHref(show: FollowUpShow = "all", page = 1): string {
  const q = new URLSearchParams({ view: "follow-up" });
  if (show !== "all") q.set("show", show);
  if (page > 1) q.set("page", String(page));
  return `${FOLLOW_UP_PATH}?${q}`;
}

export function pageOf<Row extends FollowUpRow>(rows: readonly Row[], page: number): { rows: Row[]; page: number; pageCount: number } {
  const pageCount = Math.max(1, Math.ceil(rows.length / FOLLOW_UP_PAGE_SIZE));
  const at = Math.min(page, pageCount);
  return { rows: rows.slice((at - 1) * FOLLOW_UP_PAGE_SIZE, at * FOLLOW_UP_PAGE_SIZE), page: at, pageCount };
}
