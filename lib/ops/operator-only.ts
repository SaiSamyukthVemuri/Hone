export type RoutableAlert = {
  studioId?: string | null;
  clientId?: string | null;
  stripeEventId?: string | null;
  stripePaymentIntentId?: string | null;
  manualFeeAttemptId?: string | null;
  safeDetails?: Record<string, unknown>;
};

const SENSITIVE_KEY =
  /(^|_)(amount\w*|\w*cents|currency|charge\w*|refund\w*|attempt_id|payment_intent\w*|setup_intent\w*|stripe\w*|customer\w*|client_id|dispute\w*|receipt\w*|price\w*|fee\w*|phone\w*|email\w*|\w*name|balance\w*|total\w*|owed|paid|deposit\w*|tips?)($|_)/;

const FREE_TEXT_KEY = /^(error|err|err_message|error_message|provider_error|provider_message|error_safe|failure_message)$/;

function snake(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function hasSensitiveKey(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== "object" || depth > 4) return false;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = snake(k);
    if (SENSITIVE_KEY.test(key) || FREE_TEXT_KEY.test(key)) return true;
    if (hasSensitiveKey(v, depth + 1)) return true;
  }
  return false;
}

export function isMemberSensitiveAlert(input: RoutableAlert): boolean {
  return Boolean(
    input.clientId ||
      input.stripeEventId ||
      input.stripePaymentIntentId ||
      input.manualFeeAttemptId ||
      hasSensitiveKey(input.safeDetails),
  );
}

export function routeOperatorOnly(input: RoutableAlert): {
  studioId: string | null;
  clientId: string | null;
  safeDetails: Record<string, unknown> | undefined;
} {
  const studioId = input.studioId ?? null;
  const clientId = input.clientId ?? null;
  if (studioId === null || !isMemberSensitiveAlert(input)) {
    return { studioId, clientId, safeDetails: input.safeDetails };
  }
  const safeDetails: Record<string, unknown> = { ...(input.safeDetails ?? {}) };
  if (safeDetails.studio_id === undefined) safeDetails.studio_id = studioId;
  if (clientId !== null && safeDetails.client_id === undefined) safeDetails.client_id = clientId;
  return { studioId: null, clientId: null, safeDetails };
}
