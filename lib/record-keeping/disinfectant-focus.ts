export function disinfectantRecordAnchor(recordId: string): string {
  return `disinfectant-${recordId}`;
}

// Security: the id is a URL parameter; tenancy is enforced by RLS and the studio filter.
export function disinfectantNoticeHref(recordId: string): string {
  return `/records?section=disinfectants&record=${encodeURIComponent(recordId)}#${disinfectantRecordAnchor(recordId)}`;
}

export function resolveFocusedDisinfectantId(
  requested: string | undefined,
  listedIds: ReadonlyArray<string>,
): string | null {
  if (!requested) return null;
  return listedIds.includes(requested) ? requested : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRecordUuid(value: string): boolean {
  return UUID.test(value);
}

export function placeFocusedRecord<T extends { id: string }>(
  listed: ReadonlyArray<T>,
  requested: string | undefined,
  fetched: T | null,
): ReadonlyArray<T> {
  if (!requested || !fetched || fetched.id !== requested) return listed;
  if (listed.some((r) => r.id === fetched.id)) return listed;
  return [fetched, ...listed];
}
