import "server-only";
import { getResendTransport, FROM_ADDRESS } from "@/lib/email/client";
import { isE2eFakeResendEnabled, isHarnessRecipient } from "@/lib/email/e2e-fake-resend";
import { deliverStudioWelcome, studioWelcomeDeps, welcomeRecipientAllowed, type StudioWelcomeResult } from "@/lib/email/send-studio-welcome";
import { buildStudioWelcomeEmail } from "@/lib/email/templates/studio-welcome";
import {
  claimWelcomeEmailAttempt,
  recordWelcomeEmailResult,
} from "@/lib/onboarding/state";
import type { PlanKey } from "@/lib/subscriptions/plans";
import type { createAdminClient } from "@/lib/supabase/admin-server";

// Truthful application result, never claims success unless THIS invocation sent.
export type WelcomeEmailResult =
  | "sent"
  | "failed"
  | "not_configured"
  | "already_in_progress";

export type OwnerWelcomeParams = {
  studioId: string;
  ownerDisplayName: string | null;
  ownerEmail: string;
  studioName: string;
  /** Null when not known: the email then names no plan. */
  plan: PlanKey | null;
  /** true while the owner has not accepted their invitation: the link is the acceptance page. */
  invited: boolean;
  /** The deployment's own origin (getRequiredAppOrigin). */
  origin: string;
};

// Bounded error marker: welcome_email_error:<stage>:<safe_code>. NEVER logs the
// provider error object, the recipient address, or any DB error text.
function markError(stage: string, code: string): void {
  console.error(`welcome_email_error:${stage}:${code}`);
}

// The operator's explicit RESEND of the "Welcome to Hone" email (Sam, 6 Dec, #1878: the same branded email as the
// automatic one; for an owner who has not joined, its link is the invitation's acceptance page). Records the outcome via
// the attempt-id state machine (not_sent -> sending -> sent | failed; never "delivered"). Never throws. Every Supabase
// error is inspected: a claim/stamp failure NEVER masquerades as success, and a caller that lost the single-flight race
// returns already_in_progress (it sends nothing) rather than a false "sent". The same fail-closed recipient guard as the
// automatic send applies: outside the production origin only resend.dev test inboxes are mailed.
export async function deliverWelcomeEmail(
  admin: ReturnType<typeof createAdminClient>,
  params: OwnerWelcomeParams,
): Promise<WelcomeEmailResult> {
  const { studioId } = params;

  // Attempt-id single-flight claim.
  const claim = await claimWelcomeEmailAttempt(admin, studioId);
  if (claim.error) {
    // The claim RPC itself failed: do NOT send (dedup would be defeated) and do
    // NOT report success. Studio/invite creation stays successful.
    markError("claim", "write_failed");
    return "failed";
  }
  if (claim.attemptId === null) {
    // A live attempt already owns the send; this invocation sends nothing.
    return "already_in_progress";
  }
  const attemptId = claim.attemptId;

  if (!welcomeRecipientAllowed(params.origin, params.ownerEmail) &&
      !(isE2eFakeResendEnabled() && isHarnessRecipient(params.ownerEmail))) {
    markError("recipient", "refused");
    const rec = await recordWelcomeEmailResult(admin, studioId, attemptId, "failed");
    if (rec.error) markError("stamp", "write_failed");
    return "failed";
  }

  const transport = getResendTransport();
  if (!transport) {
    // Not configured (dev/preview): nothing sent; revert 'sending' -> not_sent.
    const rec = await recordWelcomeEmailResult(admin, studioId, attemptId, "not_sent");
    if (rec.error) markError("stamp", "write_failed");
    return "not_configured";
  }

  let sendStatus: "sent" | "failed";
  const { subject, html, text } = buildStudioWelcomeEmail({
    studioId: params.studioId,
    studioName: params.studioName,
    ownerName: params.ownerDisplayName,
    plan: params.plan,
    invited: params.invited,
    paid: false,
    origin: params.origin,
  });
  try {
    const { error } = await transport.emails.send({
      from: FROM_ADDRESS,
      to: params.ownerEmail,
      subject,
      html,
      text,
    });
    if (error) {
      sendStatus = "failed";
      markError("send", "provider_rejected");
    } else {
      sendStatus = "sent";
    }
  } catch {
    sendStatus = "failed";
    markError("send", "provider_exception");
  }

  // Compare-and-set on the attempt id: a newer retry (rec.applied === false with
  // no error) legitimately supersedes this attempt's result; a write error is
  // logged. Either way we report what THIS send actually did.
  const rec = await recordWelcomeEmailResult(admin, studioId, attemptId, sendStatus);
  if (rec.error) markError("stamp", "write_failed");
  return sendStatus;
}

const onboardingStatus = (result: StudioWelcomeResult): "sent" | "not_sent" | "failed" =>
  result === "sent" ? "sent" : result === "not_configured" ? "not_sent" : "failed";

// Admin create (Sam, 6 Dec, #1878): every operator-made studio owes its owner ONE "Welcome to Hone" email, whatever its
// onboarding mode. 0430's owe_studio_welcome_email records the debt durably (one row per studio, ever), and the send goes
// through the same claim, key and recipient guard as a paid studio's, so a later cron retry can never send a second one.
// Guided-onboarding (v2) studios also get their studio_onboarding status stamped, as before; other studios get no row.
// If the owe command itself fails (0430 not applied yet), a v2 studio falls back to the explicit sender above, which is
// exactly one email because nothing was owed; a non-v2 studio sends nothing, as before. Never throws.
export async function welcomeNewAdminStudio(
  admin: ReturnType<typeof createAdminClient>,
  params: OwnerWelcomeParams & { plan: PlanKey; onboarding: boolean },
): Promise<WelcomeEmailResult> {
  let owed: { error: unknown } | null = null;
  try {
    owed = await admin.rpc("owe_studio_welcome_email", { p_studio: params.studioId, p_plan: params.plan });
  } catch {
    owed = null;
  }
  if (!owed || owed.error) {
    markError("owe", "write_failed");
    return params.onboarding ? deliverWelcomeEmail(admin, params) : "failed";
  }
  const attempt = params.onboarding ? await claimWelcomeEmailAttempt(admin, params.studioId) : null;
  if (attempt?.error) markError("claim", "write_failed");
  const result = await deliverStudioWelcome(params.studioId, studioWelcomeDeps(admin, params.origin));
  if (attempt?.attemptId) {
    const rec = await recordWelcomeEmailResult(admin, params.studioId, attempt.attemptId, onboardingStatus(result));
    if (rec.error) markError("stamp", "write_failed");
  }
  return result === "sent" ? "sent" : result === "not_configured" ? "not_configured" : "failed";
}
