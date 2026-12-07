import "server-only";
import { replaceDecodedMatches, type Detector } from "@/lib/logging/encoded-match";
import { getResendTransport, FROM_ADDRESS } from "@/lib/email/client";
import { SAFE_STRIPE_ID_PREFIXES } from "@/lib/ops/redact";
import { randomUUID } from "node:crypto";
import { resolveOperatorAlertRoute } from "@/lib/platform-alerts/routing";
import { outcomeFromProviderResult, sendWithBoundedRetry } from "@/lib/platform-alerts/retry";

type TextOnlyAlertTransport = {
  emails: {
    send: (
      args: { from: string; to: string[]; subject: string; text: string },
      options?: { idempotencyKey?: string },
    ) => Promise<{ data?: { id?: string } | null; error: { name?: string } | null } | null | undefined>;
  };
};

export type CriticalAlertEmailInput = {
  event: string;
  message: string;
  createdAtIso: string;
  studioId?: string | null;
  appointmentId?: string | null;
  clientId?: string | null;
  stripeEventId?: string | null;
  stripePaymentIntentId?: string | null;
  route?: string | null;
};

const ADMIN_ALERTS_URL = "https://hone.care/admin/ops-alerts";

const RECORD_ID_PLACEHOLDER = "[id]";
const RECORD_ID_REDACTED = "[Redacted]";
const RECORD_ID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
function replaceEncodedAware(text: string, detectors: readonly Detector[]): string {
  return text
    .split(/(\s+)/)
    .map((token) => {
      if (!token.includes("%")) {
        return detectors.reduce((t, { re, placeholder }) => t.replace(re, placeholder), token);
      }
      return replaceDecodedMatches(token, detectors) ?? RECORD_ID_REDACTED;
    })
    .join("");
}
const OTHER_STRIPE_ID_PREFIXES: readonly string[] = [
  "pm", "dp", "du", "src", "ba", "btok", "tok", "cn", "fee", "fr", "file", "link",
  "ich", "iauth", "ipi", "ic", "ii", "la", "or", "pr", "promo", "pi", "ps", "trr", "tu",
  "txi", "we", "whsec", "wb", "sub_sched", "plink", "pyr", "pmc", "cbtxn",
];
const STRIPE_ID_RE = new RegExp(
  `(?:${[...new Set([...SAFE_STRIPE_ID_PREFIXES, ...OTHER_STRIPE_ID_PREFIXES])]
    .sort((a, b) => b.length - a.length)
    .join("|")})_[A-Za-z0-9]{6,}`,
  "g",
);
const GENERIC_STRIPE_ID_RE = /[a-z]{2,12}_(?=[A-Za-z0-9]*[A-Z0-9])[A-Za-z0-9]{10,}/g;

function withoutRecordIds(text: string): string {
  try {
    return replaceEncodedAware(text, [
      { re: RECORD_ID_RE, placeholder: RECORD_ID_PLACEHOLDER },
      { re: STRIPE_ID_RE, placeholder: "[stripe-id]" },
      { re: GENERIC_STRIPE_ID_RE, placeholder: "[stripe-id]" },
    ]);
  } catch {
    return "[message withheld: see the alert]";
  }
}

let missingEnvWarned = false;

function environmentLabel(): string {
  return process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "unknown";
}

const PRODUCTION_HOSTS = new Set(["hone.care", "www.hone.care"]);
export function alertDeployment(): { nonProduction: boolean; host: string | null; adminUrl: string } {
  const raw = process.env.NEXT_PUBLIC_APP_ORIGIN?.trim();
  let origin: URL | null = null;
  if (raw) { try { origin = new URL(raw); } catch { origin = null; } }
  const nonProduction = origin !== null && !PRODUCTION_HOSTS.has(origin.hostname);
  return { nonProduction, host: origin?.hostname ?? null, adminUrl: nonProduction && origin ? `${origin.origin}/admin/ops-alerts` : ADMIN_ALERTS_URL };
}

export async function notifyCriticalOpsAlert(
  input: CriticalAlertEmailInput,
): Promise<void> {
  try {
    const route = resolveOperatorAlertRoute("ops_critical", { OPS_ALERT_EMAILS: process.env.OPS_ALERT_EMAILS });
    if (!route.ok && route.code !== "recipient_not_configured") {
      console.warn(
        JSON.stringify({
          event: route.code === "recipient_not_allowlisted" ? "ops_alert_email_disabled_recipients_invalid" : "ops_alert_email_disabled_not_routed",
          environment: environmentLabel(),
          timestamp: new Date().toISOString(),
        }),
      );
      return;
    }
    if (route.ok && route.dropped > 0) {
      console.warn(
        JSON.stringify({
          event: "ops_alert_email_recipients_dropped",
          dropped: route.dropped,
          kept: route.recipients.length,
          timestamp: new Date().toISOString(),
        }),
      );
    }
    const recipients = route.ok ? [...route.recipients] : [];
    if (recipients.length === 0) {
      if (!missingEnvWarned) {
        missingEnvWarned = true;
        console.warn(
          JSON.stringify({
            event: "ops_alert_email_disabled_env_missing",
            environment: environmentLabel(),
            timestamp: new Date().toISOString(),
          }),
        );
      }
      return;
    }
    const transport = getResendTransport() as unknown as TextOnlyAlertTransport | null;
    if (!transport) {
      console.warn(
        JSON.stringify({
          event: "ops_alert_email_disabled_no_resend_key",
          environment: environmentLabel(),
          timestamp: new Date().toISOString(),
        }),
      );
      return;
    }

    const deployment = alertDeployment();
    const text = [
      ...(deployment.nonProduction ? [
        `STAGING / TEST ALERT: this came from a non-production Hone deployment (${deployment.host}), not from hone.care.`,
        "",
      ] : []),
      `CRITICAL ops alert: ${input.event}`,
      "",
      withoutRecordIds(input.message),
      "",
      `Created: ${input.createdAtIso}`,
      `Environment: ${environmentLabel()}`,
      "",
      "Record and payment details are on the alert itself, not in this email.",
      `Review and resolve: ${deployment.adminUrl}`,
    ].join("\n");

    const payload = {
      from: FROM_ADDRESS,
      to: recipients,
      subject: deployment.nonProduction ? `[Hone STAGING TEST] CRITICAL ${input.event}` : `[Hone CRITICAL] ${input.event}`,
      text,
    };
    const idempotencyKey = `ops-alert/${randomUUID()}`;
    const result = await sendWithBoundedRetry(async () =>
      outcomeFromProviderResult(await transport.emails.send(payload, { idempotencyKey })),
    );
    if (result.status !== "accepted") {
      console.error(
        JSON.stringify({
          event: "ops_alert_email_send_failed",
          origin_event: input.event,
          outcome: result.status,
          code: result.status === "refused" ? result.code : null,
          attempts: result.attempts,
          timestamp: new Date().toISOString(),
        }),
      );
    }
  } catch {
    console.error(
      JSON.stringify({
        event: "ops_alert_email_threw",
        origin_event: input.event,
        timestamp: new Date().toISOString(),
      }),
    );
  }
}
