export const UNREAD_MAX = 100;

export type UnreadNotification = { id: string; title: string; body: string | null; created_at: string };
export type SafetyAlert = { id: string; text: string; href: string };
export type BellFeed = { items: UnreadNotification[]; alerts: SafetyAlert[] | null };

const hasStrings = (value: unknown, ...keys: string[]) =>
  typeof value === "object" && value !== null && keys.every((key) => typeof (value as Record<string, unknown>)[key] === "string");

export function parseBellFeed(body: unknown): BellFeed | null {
  const { items, alerts } = (body ?? {}) as { items?: unknown; alerts?: unknown };
  if (!Array.isArray(items) || !items.every((n) => hasStrings(n, "id", "title", "created_at"))) return null;
  const readable = Array.isArray(alerts) && alerts.every((a) => hasStrings(a, "id", "text", "href"));
  return { items: items as UnreadNotification[], alerts: readable ? (alerts as SafetyAlert[]) : null };
}
