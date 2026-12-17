import "server-only";
import { Redis } from "@upstash/redis";
import { recordOpsAlert, type OpsAlertInput } from "@/lib/ops/alerts";
import { silentFailureSignalsOn } from "@/lib/ops/monitoring-flags";

export type StripeSignatureFailure = "signature_invalid" | "secret_unavailable";
type CounterStore = { incrWithin(key: string, windowSeconds: number): Promise<number> };

const WINDOW_SECONDS = 600;
const ALERT_AT: Record<StripeSignatureFailure, number> = { signature_invalid: 3, secret_unavailable: 1 };

export function createStripeSignatureFailureSignal(deps: { store: CounterStore | null; record: (alert: OpsAlertInput) => Promise<void> }) {
  return async (reason: StripeSignatureFailure): Promise<void> => {
    if (!silentFailureSignalsOn() || !deps.store) return;
    const failures = await deps.store.incrWithin(`ops:stripe_webhook_signature:${reason}`, WINDOW_SECONDS);
    if (failures !== ALERT_AT[reason]) return;
    await deps.record({
      severity: "critical",
      event: "stripe_webhook_signature_failing",
      message: "Stripe webhooks are failing signature checks, so payment events are not being recorded.",
      route: "/api/stripe/webhook",
      safeDetails: { reason, failures_in_window: failures },
    });
  };
}

function upstashCounter(): CounterStore | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  const redis = new Redis({ url, token });
  return {
    async incrWithin(key, windowSeconds) {
      const n = await redis.incr(key);
      if (n === 1) await redis.expire(key, windowSeconds);
      return n;
    },
  };
}

export async function signalStripeSignatureFailure(reason: StripeSignatureFailure): Promise<void> {
  if (!silentFailureSignalsOn()) return;
  try {
    await createStripeSignatureFailureSignal({ store: upstashCounter(), record: recordOpsAlert })(reason);
  } catch { }
}
