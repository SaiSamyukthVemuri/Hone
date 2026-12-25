import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import type { RecordedPaymentReference } from "@/lib/billing/recorded-payment-receipt";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isReceiptRouteId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function receiptViewHref(clientId: string, attemptId: string, sessionId?: string | null): string {
  const base = `/clients/${encodeURIComponent(clientId)}/receipts/${encodeURIComponent(attemptId)}`;
  return sessionId && isReceiptRouteId(sessionId) ? `${base}?session=${sessionId}` : base;
}

export function receiptDownloadHref(clientId: string, attemptId: string, studioId: string): string {
  const query = new URLSearchParams({ [PAGE_STUDIO_PARAM]: studioId });
  return `${receiptViewHref(clientId, attemptId)}/download?${query}`;
}

export function selectedReceiptDownloadHref(clientId: string, studioId: string): string {
  const query = new URLSearchParams({ [PAGE_STUDIO_PARAM]: studioId });
  return `/clients/${encodeURIComponent(clientId)}/receipts/download?${query}`;
}

function recordedPaymentReceiptPath(clientId: string, reference: RecordedPaymentReference): string {
  return `/clients/${encodeURIComponent(clientId)}/receipts/recorded/${encodeURIComponent(reference.source)}/${encodeURIComponent(reference.id)}`;
}

export function recordedPaymentReceiptViewHref(clientId: string, reference: RecordedPaymentReference, sessionId?: string | null): string {
  const base = recordedPaymentReceiptPath(clientId, reference);
  return sessionId && isReceiptRouteId(sessionId) ? `${base}?session=${sessionId}` : base;
}

export function recordedPaymentReceiptDownloadHref(clientId: string, reference: RecordedPaymentReference, studioId: string): string {
  const query = new URLSearchParams({ [PAGE_STUDIO_PARAM]: studioId });
  return `${recordedPaymentReceiptPath(clientId, reference)}/download?${query}`;
}
