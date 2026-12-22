import "server-only";
import * as Sentry from "@sentry/nextjs";
import { opsAlertSentryOn } from "@/lib/ops/monitoring-flags";

const EVENT = /^[a-z][a-z0-9_]{0,63}$/;
const ROUTE = /^(?:\/(?:[a-z][a-z0-9_-]{0,40}|\[[a-zA-Z]{1,30}\]))+$/;

export async function forwardCriticalOpsAlertToSentry(alert: { event: string; route?: string | null }): Promise<void> {
  if (!opsAlertSentryOn()) return;
  try {
    Sentry.captureMessage("Hone critical ops alert", {
      level: "fatal",
      tags: {
        ops_event: EVENT.test(alert.event) ? alert.event : "unrecognized_event",
        ops_route: alert.route == null ? "none" : ROUTE.test(alert.route) ? alert.route : "unrecognized_route",
      },
      fingerprint: ["hone-ops-alert", EVENT.test(alert.event) ? alert.event : "unrecognized_event"],
    });
    await Sentry.flush(2000);
  } catch { }
}
