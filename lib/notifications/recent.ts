export const RECENT_MAX = 8;

export type RecentNotification = { id: string; title: string; body: string | null; href: string | null; created_at: string; unread: boolean };

export function parseRecent(body: unknown): RecentNotification[] | null {
  const items = (body as { items?: unknown } | null)?.items;
  return Array.isArray(items) && items.every((n) => typeof n?.id === "string" && typeof n.title === "string") ? (items as RecentNotification[]) : null;
}
