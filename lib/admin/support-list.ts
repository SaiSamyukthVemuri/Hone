import { supportHistory, type SupportSession } from "@/lib/support-access/support";
import { one, type RawParams } from "./business/period";
import { readPage } from "./business/transactions";

export const SUPPORT_GROUPS = { open: "Open now", waiting: "Waiting for the owner", ended: "Ended", stopped: "Stopped early", not_allowed: "Not allowed" } as const;
export type SupportGroup = keyof typeof SUPPORT_GROUPS;
export const SUPPORT_ROWS = 20;
export type SupportQuery = { group: SupportGroup; page: number };
export const supportQuery = (params: RawParams): SupportQuery =>
  ({ group: Object.hasOwn(SUPPORT_GROUPS, one(params.show)) ? (one(params.show) as SupportGroup) : "open", page: readPage(params.page) });
export const supportHref = ({ group, page = 1 }: { group: SupportGroup; page?: number }) => {
  const params = new URLSearchParams();
  if (group !== "open") params.set("show", group);
  if (page > 1) params.set("page", String(page));
  const text = params.toString();
  return "/admin/support-access" + (text ? "?" + text : "");
};

export type SupportRow = SupportSession & { studioId: string; studio: string };
export type SupportOverview = { rows: SupportRow[]; counts: Record<SupportGroup, number> };
// Constraint: an unreadable answer throws, so access is never shown as closed when it is unknown.
export function supportOverview(data: unknown): SupportOverview {
  const { rows, counts } = (data ?? {}) as { rows?: { studio_id: string; studio: string }[]; counts?: Partial<Record<SupportGroup, number>> };
  if (!Array.isArray(rows) || !counts || typeof counts !== "object") throw new Error("support_overview_unreadable");
  const { sessions } = supportHistory(rows);
  return {
    rows: sessions.map((session, i) => ({ ...session, studioId: rows[i]!.studio_id, studio: rows[i]!.studio })),
    counts: Object.fromEntries(Object.keys(SUPPORT_GROUPS).map((key) => [key, Number(counts[key as SupportGroup] ?? 0)])) as Record<SupportGroup, number>,
  };
}
