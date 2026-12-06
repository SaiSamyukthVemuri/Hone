// ===========================================================================
// HON-84 + HON-70: the paid path's half of the ONE signup email per new studio
// ===========================================================================
//
// Exactly one internal signup email per new studio, across both paths (#1955, 0413). The record of whether a studio was announced
// belongs to 0413 (public.studio_signup_alerts, written by its trigger when provisioning inserts the active owner, in the same
// transaction as the studio). This module only:
//
// * renders the paid content ("Paid Hone studio created": plan, monthly amount, creation time, the Admin studio LIST; no record
//   id, #828 G-24; no owner, studio name, client or Stripe data). Deterministic, so every attempt under the 0413 record's key
//   sends the same bytes;
// * asks sendStudioSignupAlert (lib/platform-alerts/signup-alert-server.ts) to send it for the provisioned studio;
// * keeps the paid path's RETRY state (0389, on the paid attempt): settled on `sent: 1`, or `claimed: 0` with no `skipped` (the
//   studio was already announced by either path, or is not owed); anything else stays owed and the subscription-emails worker
//   drains it again later. A final 0413 row is never claimed again, so a retry can never send twice.
//
// NEVER THROWS, and never changes the billing webhook's answer to Stripe.
// ===========================================================================

import { escapeHtml } from "@/lib/email/markdown-lite";
import type { SignupAlertMessage, SignupAlertSummary } from "@/lib/platform-alerts/signup-alert";
import { PLANS, parsePlanKey } from "./plans";
import type { PaidInvoiceCommand } from "./paid-signup";

export type PaidSignupAlertClaim = { attempt: string; studio: string; plan: string; created: string };
export type PaidSignupAlertStore = {
  /** This attempt's owed signup email (null: the oldest due one), held for two minutes; null when nothing is owed or due. */
  claim(attempt: string | null): Promise<PaidSignupAlertClaim | null>;
  /** settled: nothing more is owed. Otherwise owed again a few minutes later. */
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
  const amount = plan ? `$${(plan.unitAmount / 100).toFixed(2)} USD per month` : "amount unavailable";
  const created = new Date(alert.created).toISOString();
  let base = origin;
  while (base.endsWith("/")) base = base.slice(0, -1);
  // #828 G-24: the studio list, never the studio's own page, so the email carries no record id.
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
  // One subject per studio (plan and creation minute), so separate studios never collapse into one mail thread.
  const subject = `Paid Hone studio created (${plan?.label ?? "Unknown"}, ${created.slice(0, 16).replace("T", " ")} UTC)`;
  return { subject, text: lines.join("\n"), html };
}

/** The done rule of sendStudioSignupAlert: sent, or nothing claimed and nothing skipped. */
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
    // The hold lapses by itself after two minutes; the worker drains it again.
  }
  return settled ? "settled" : "retry";
}

/** Called by the billing webhook after apply_hone_billing_invoice: drain this attempt's email (first delivery or replay). */
export async function alertAfterBillingApply(
  command: PaidInvoiceCommand,
  result: string,
  drain: (attempt: string | null) => Promise<PaidSignupAlertDrain>,
): Promise<void> {
  if (command.p_kind !== "initial_paid" || command.p_restart) return;
  if (result === "held") {
    // 0424 (HON-87): a paid purchase the database would not bind or provision on its own. The subscription is kept on
    // the attempt; an operator resolves it with resolve_held_hone_signup. Ids only, no email or provider data.
    console.error(
      JSON.stringify({
        event: "paid_signup_held_for_operator",
        ops_alert: true,
        severity: "high",
        attempt_id: command.p_attempt,
        timestamp: new Date().toISOString(),
      }),
    );
    return;
  }
  if (!["provisioned", "bound_existing", "already_provisioned", "duplicate"].includes(result)) return;
  try {
    await drain(command.p_attempt);
  } catch {
    // Never changes the webhook's answer.
  }
}
