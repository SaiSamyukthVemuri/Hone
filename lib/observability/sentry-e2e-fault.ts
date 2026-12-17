import "server-only";
import type { ErrorEvent } from "@sentry/nextjs";
import {
  E2E_ROUTE_FAULT_CANARY,
  isE2eRouteFaultEnabled,
} from "@/lib/reliability/e2e-route-fault";
import { scrubErrorEvent } from "@/lib/observability/sentry-scrub";

export const E2E_FAULT_DEPLOYMENT_GUARD_SENTINEL =
  "must never be set in a deployed environment";

function errorTexts(event: ErrorEvent): string[] {
  const texts: string[] = [];
  if (typeof event.message === "string") texts.push(event.message);
  const logentry = (event as { logentry?: { message?: unknown } }).logentry;
  if (typeof logentry?.message === "string") texts.push(logentry.message);
  for (const ex of event.exception?.values ?? []) {
    if (typeof ex.value === "string") texts.push(ex.value);
  }
  return texts;
}

export function isDeliberateE2eFaultEvent(
  event: ErrorEvent,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const texts = errorTexts(event);

  if (texts.some((t) => t.includes(E2E_FAULT_DEPLOYMENT_GUARD_SENTINEL))) {
    return false;
  }

  if (!isE2eRouteFaultEnabled(env)) return false;

  return texts.some((t) => t.includes(E2E_ROUTE_FAULT_CANARY));
}

export function beforeSendWithE2eFaultSuppression(
  event: ErrorEvent,
): ErrorEvent | null {
  if (isDeliberateE2eFaultEvent(event)) return null;
  return scrubErrorEvent(event);
}
