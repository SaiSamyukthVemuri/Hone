// HON-140. Where a payment's in-app receipt lives. One spelling for the link and
// the page, so they cannot drift. `session` only builds the page's Back link; it
// grants nothing and the page validates it before use.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isReceiptRouteId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function receiptViewHref(clientId: string, attemptId: string, sessionId?: string | null): string {
  const base = `/clients/${encodeURIComponent(clientId)}/receipts/${encodeURIComponent(attemptId)}`;
  return sessionId && isReceiptRouteId(sessionId) ? `${base}?session=${sessionId}` : base;
}
