export function toastIds(arrivals: readonly string[], dismissed: readonly string[]): string[] {
  const gone = new Set(dismissed);
  return [...new Set(arrivals)].filter((id) => !gone.has(id));
}

export function dismissAll(dismissed: readonly string[], ids: readonly string[]): string[] {
  return [...new Set([...dismissed, ...ids])];
}

export function toastText(count: number): string {
  return count === 1 ? "1 new notification" : `${count} new notifications`;
}

export function visibleToastIds(
  arrivals: readonly string[],
  dismissed: readonly string[],
  live: { onNotificationsPage: boolean; persistedUnread: number },
): string[] {
  if (live.onNotificationsPage || live.persistedUnread === 0) return [];
  return toastIds(arrivals, dismissed);
}
