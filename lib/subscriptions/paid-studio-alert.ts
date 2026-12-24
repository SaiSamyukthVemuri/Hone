import { escapeHtml } from "@/lib/email/escape-html";
import type { SignupAlertMessage, SignupAlertSummary } from "@/lib/platform-alerts/signup-alert";
import { PLANS, parsePlanKey, subscriptionMoney } from "./plans";
import type { PaidInvoiceCommand } from "./paid-signup";
import type { InvoiceRefusal, InvoiceTaxConcern } from "./invoice-check";

export type PaidSignupAlertClaim = { attempt: string; studio: string; plan: string; created: string };
export type PaidSignupAlertStore = {
  claim(attempt: string | null): Promise<PaidSignupAlertClaim | null>;
  finish(attempt: string, settled: boolean): Promise<void>;
};
export type PaidSignupAlertDeps = {
  store: PaidSignupAlertStore;
  send: (studioId: string, render: () => SignupAlertMessage) => Promise<SignupAlertSummary>;
  origin: string;
};
export type PaidSignupAlertDrain = "settled" | "retry" | "none";

export function renderPaidStudioAlert(alert: { plan: string; created: string }, origin: string): Required<SignupAlertMessage> {
  const key = parsePlanKey(alert.plan);
  const plan = key ? PLANS[key] : null;
  const amount = plan ? `${subscriptionMoney(plan.unitAmount)} per month` : "amount unavailable";
  const created = new Date(alert.created).toISOString();
  let base = origin;
  while (base.endsWith("/")) base = base.slice(0, -1);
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
  const html = lines
    .filter((l) => l !== "")
    .map((l) => (l === link ? `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>` : `<p>${escapeHtml(l)}</p>`))
    .join("");
  const subject = `Paid Hone studio created (${plan?.label ?? "Unknown"}, ${created.slice(0, 16).replace("T", " ")} UTC)`;
  return { subject, text: lines.join("\n"), html };
}

export function paidSignupAlertSettled(summary: SignupAlertSummary): boolean {
  return summary.sent === 1 || (summary.claimed === 0 && !summary.skipped);
}

export async function drainPaidSignupAlert(attempt: string | null, deps: PaidSignupAlertDeps): Promise<PaidSignupAlertDrain> {
  let claim: PaidSignupAlertClaim | null;
  try {
    claim = await deps.store.claim(attempt);
  } catch {
    return "retry";
  }
  if (!claim) return "none";
  let settled = false;
  try {
    const owed = claim;
    settled = paidSignupAlertSettled(await deps.send(owed.studio, () => renderPaidStudioAlert(owed, deps.origin)));
  } catch {
    settled = false;
  }
  try {
    await deps.store.finish(claim.attempt, settled);
  } catch {
  }
  return settled ? "settled" : "retry";
}

export type UnappliedInvoiceReason = "subscription_not_recognized" | "restart_not_recognized" | "subscription_status" | "not_fully_collected";

type InvoiceRef = { attempt_id: string | null; subscription_id: string; invoice_id: string };

export type BillingOperatorAlert =
  | {
      event: "paid_invoice_refused_for_operator";
      stripeEventId: string;
      details: { attempt_id: string; subscription_id: string; invoice_id: string; kind: PaidInvoiceCommand["p_kind"]; restart: boolean };
    }
  | {
      event: "paid_invoice_unrecognized_for_operator";
      stripeEventId: string;
      details: InvoiceRef & { reason: InvoiceRefusal };
    }
  | {
      event: "paid_invoice_not_applied_for_operator";
      stripeEventId: string;
      details: InvoiceRef & { reason: UnappliedInvoiceReason };
    }
  | {
      event: "failed_renewal_refused_for_operator";
      stripeEventId: string;
      details: InvoiceRef & { reason?: InvoiceRefusal | UnappliedInvoiceReason };
    }
  | {
      event: "subscription_tax_off_for_operator";
      stripeEventId: string;
      details: InvoiceRef & { tax_status: string };
    }
  | {
      event: "subscription_tax_not_collected_for_operator";
      stripeEventId: null;
      details: { country: string | null; state: string | null; tax_reason: string; month: string };
    }
  | {
      event: "subscription_tax_address_for_operator";
      stripeEventId: string;
      details: { attempt_id: string; subscription_id: string; renews_at: string };
    }
  | {
      event: "subscription_invoice_unfinished_for_operator";
      stripeEventId: string;
      details: InvoiceRef & { code: string };
    }
  | {
      event: "first_tax_without_email_for_operator";
      stripeEventId: string;
      details: { attempt_id: string; subscription_id: string; invoice_id: string; taxes: string };
    }
  | {
      event: "paid_signup_held_for_operator";
      stripeEventId: string;
      details: { attempt_id: string; subscription_id: string; invoice_id: string };
    };

const UNAPPLIED: ReadonlySet<string> = new Set<UnappliedInvoiceReason>([
  "subscription_not_recognized", "restart_not_recognized", "subscription_status", "not_fully_collected",
]);
const isUnapplied = (reason: InvoiceRefusal | UnappliedInvoiceReason): reason is UnappliedInvoiceReason => UNAPPLIED.has(reason);

export function invoiceRefusalAlert(
  stripeEventId: string,
  reason: InvoiceRefusal | UnappliedInvoiceReason,
  failedRenewal: boolean,
  ref: InvoiceRef,
): BillingOperatorAlert {
  if (failedRenewal) return { event: "failed_renewal_refused_for_operator", stripeEventId, details: { ...ref, reason } };
  if (isUnapplied(reason)) return { event: "paid_invoice_not_applied_for_operator", stripeEventId, details: { ...ref, reason } };
  return { event: "paid_invoice_unrecognized_for_operator", stripeEventId, details: { ...ref, reason } };
}

export function taxConcernAlert(
  event: { id: string; created: number },
  concern: InvoiceTaxConcern,
  ref: InvoiceRef,
): BillingOperatorAlert {
  if (concern.kind === "tax_off") return { event: "subscription_tax_off_for_operator", stripeEventId: event.id, details: { ...ref, tax_status: concern.status } };
  // Constraint: a place without tax names no customer, so this alert carries no Stripe or purchase id.
  return {
    event: "subscription_tax_not_collected_for_operator",
    stripeEventId: null,
    details: { country: concern.country, state: concern.state, tax_reason: concern.reason, month: new Date(event.created * 1000).toISOString().slice(0, 7) },
  };
}

// Constraint: an unstored alert must fail the delivery; the retry answers "duplicate", so askAgain is read.
export async function alertAfterBillingApply(
  command: PaidInvoiceCommand,
  result: string,
  drain: (attempt: string | null) => Promise<PaidSignupAlertDrain>,
  record: (alert: BillingOperatorAlert) => Promise<boolean>,
  askAgain: () => Promise<string>,
): Promise<void> {
  if (result === "refused") {
    const stored = await record(command.p_kind === "renewal_failed" ? {
      event: "failed_renewal_refused_for_operator",
      stripeEventId: command.p_event,
      details: { attempt_id: command.p_attempt, subscription_id: command.p_subscription, invoice_id: command.p_invoice },
    } : {
      event: "paid_invoice_refused_for_operator",
      stripeEventId: command.p_event,
      details: {
        attempt_id: command.p_attempt,
        subscription_id: command.p_subscription,
        invoice_id: command.p_invoice,
        kind: command.p_kind,
        restart: Boolean(command.p_restart),
      },
    });
    if (!stored) throw new Error("billing_alert_unavailable");
    return;
  }
  if (command.p_kind !== "initial_paid" || command.p_restart) return;
  if (result === "held" || (result === "duplicate" && (await askAgain()) === "held")) {
    const stored = await record({
      event: "paid_signup_held_for_operator",
      stripeEventId: command.p_event,
      details: { attempt_id: command.p_attempt, subscription_id: command.p_subscription, invoice_id: command.p_invoice },
    });
    if (!stored) throw new Error("billing_alert_unavailable");
    return;
  }
  if (!["provisioned", "bound_existing", "already_provisioned", "duplicate"].includes(result)) return;
  try {
    await drain(command.p_attempt);
  } catch {
  }
}
