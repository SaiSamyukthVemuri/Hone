// ===========================================================================
// HON-84 + HON-70: ONE operator email per paid studio
// ===========================================================================
//
// When a verified paid signup's first invoice is collected, apply_hone_billing_invoice creates the studio and, in the same
// transaction, ONE row in hone_paid_studio_alerts (0389). This module sends the email for that row AFTER the commit:
//
// * ROUTED through the HON-84 table (paid_studio_created -> the ops list). Never a form value or the database.
// * ONE KEY per studio, the same bytes every time (a pure function of the row and the configured origin), through the bounded
//   in-call retry. A replayed invoice.paid, a second Checkout event or a reloaded return page finds the row already sent and
//   sends nothing. A row left unsent (provider down, list not configured) is retried by the scheduled subscription-emails worker.
// * CONTENT: "paid studio created" (a different email from the owner-activation alert), the plan, its monthly amount, the
//   creation time and ONE link to the Admin studio list (sign-in required). No record id (#828 G-24: operator email carries no
//   studio UUID), owner, studio name, address, client data or Stripe ids.
// * NEVER THROWS, and never changes the webhook's answer to Stripe.
// ===========================================================================

import { resolveOperatorAlertRoute } from "@/lib/platform-alerts/routing";
import {
  OPS_ALERT_EMAIL_RETRY,
  outcomeFromProviderResult,
  sendWithBoundedRetry,
  type RetryPolicy,
} from "@/lib/platform-alerts/retry";
import { escapeHtml } from "@/lib/email/markdown-lite";
import { PLANS, parsePlanKey } from "./plans";
import type { PaidInvoiceCommand } from "./paid-signup";

export type PaidStudioAlertClaim = { studio: string; plan: string; created: string; lease: string };
export type PaidStudioAlertStore = {
  /** The unsent alert of this attempt, or (null) the oldest due one; leased for two minutes. */
  claim(attempt: string | null): Promise<PaidStudioAlertClaim | null>;
  finish(studio: string, lease: string, sent: boolean): Promise<void>;
};
type AlertTransport = {
  emails: {
    send: (
      payload: { from: string; to: string[]; subject: string; html: string; text: string },
      options?: { idempotencyKey: string },
    ) => Promise<{ data?: { id?: string } | null; error: { name?: string; statusCode?: number | null } | null } | null | undefined>;
  };
};
export type PaidStudioAlertDeps = {
  store: PaidStudioAlertStore;
  transport: AlertTransport | null;
  env: Readonly<Record<string, string | undefined>>;
  origin: string;
  from: string;
  retry?: RetryPolicy;
};
export type PaidStudioAlertResult = "sent" | "none" | "not_sent";

export function paidStudioAlertKey(studioId: string): string {
  return "hone-paid-studio-created-" + studioId;
}

export function renderPaidStudioAlert(alert: { studio: string; plan: string; created: string }, origin: string) {
  const key = parsePlanKey(alert.plan);
  const plan = key ? PLANS[key] : null;
  const amount = plan ? `$${(plan.unitAmount / 100).toFixed(2)} USD per month` : "amount unavailable";
  const created = new Date(alert.created).toISOString();
  let base = origin;
  while (base.endsWith("/")) base = base.slice(0, -1);
  // #828 G-24: the list, never the studio's own page, so the email carries no record id.
  const link = base + "/admin/studios";
  const lines = [
    "Paid studio created: payment was confirmed for a verified paid signup and its Hone studio was created.",
    "",
    `Plan: ${plan?.label ?? "Unknown"}, ${amount}`,
    `Created: ${created} (UTC)`,
    "",
    "Find it in Admin, Studios (sign-in required):",
    link,
  ];
  const html = lines.filter((l) => l !== "").map((l) => (l === link ? `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>` : `<p>${escapeHtml(l)}</p>`)).join("");
  // One subject per studio (plan and creation minute), so separate studios never collapse into one mail thread.
  const subject = `Paid Hone studio created (${plan?.label ?? "Unknown"}, ${created.slice(0, 16).replace("T", " ")} UTC)`;
  return { subject, text: lines.join("\n"), html };
}

export async function deliverPaidStudioAlert(attempt: string | null, deps: PaidStudioAlertDeps): Promise<PaidStudioAlertResult> {
  let claim: PaidStudioAlertClaim | null;
  try {
    claim = await deps.store.claim(attempt);
  } catch {
    return "not_sent";
  }
  if (!claim) return "none";
  let sent = false;
  try {
    const route = resolveOperatorAlertRoute("paid_studio_created", deps.env);
    const transport = deps.transport;
    if (route.ok && transport) {
      const message = renderPaidStudioAlert(claim, deps.origin);
      const key = paidStudioAlertKey(claim.studio);
      const payload = { from: deps.from, to: [...route.recipients], subject: message.subject, html: message.html, text: message.text };
      const result = await sendWithBoundedRetry(
        async () => outcomeFromProviderResult(await transport.emails.send(payload, { idempotencyKey: key })),
        deps.retry ?? OPS_ALERT_EMAIL_RETRY,
      );
      sent = result.status === "accepted";
    }
  } catch {
    sent = false;
  }
  try {
    await deps.store.finish(claim.studio, claim.lease, sent);
  } catch {
    // The lease lapses by itself after two minutes; the worker retries under the same key.
  }
  return sent ? "sent" : "not_sent";
}

/** Called by the billing webhook after apply_hone_billing_invoice: drain this attempt's alert (first delivery or replay). */
export async function alertAfterBillingApply(
  command: PaidInvoiceCommand,
  result: string,
  deliver: (attempt: string | null) => Promise<PaidStudioAlertResult>,
): Promise<void> {
  if (command.p_kind !== "initial_paid" || command.p_restart) return;
  if (!["provisioned", "already_provisioned", "duplicate"].includes(result)) return;
  try {
    await deliver(command.p_attempt);
  } catch {
    // Never changes the webhook's answer.
  }
}
