import "server-only";
import { getResendTransport, FROM_ADDRESS } from "@/lib/email/client";
import { isE2eFakeResendEnabled, isHarnessRecipient } from "@/lib/email/e2e-fake-resend";
import { deliverStudioWelcome, studioWelcomeDeps, welcomeMayStillBeHeld, welcomeRecipientAllowed, type StudioWelcomeResult } from "@/lib/email/send-studio-welcome";
import { buildStudioWelcomeEmail } from "@/lib/email/templates/studio-welcome";
import {
  claimWelcomeEmailAttempt,
  recordWelcomeEmailResult,
} from "@/lib/onboarding/state";
import type { PlanKey } from "@/lib/subscriptions/plans";
import type { createAdminClient } from "@/lib/supabase/admin-server";

export type WelcomeEmailResult =
  | "sent"
  | "failed"
  | "not_configured"
  | "already_in_progress"
  | "recently_tried"
  | "not_checked";

export type OwnerWelcomeParams = {
  studioId: string;
  ownerDisplayName: string | null;
  ownerEmail: string;
  studioName: string;
  plan: PlanKey | null;
  invited: boolean;
  origin: string;
};

function markError(stage: string, code: string): void {
  console.error(`welcome_email_error:${stage}:${code}`);
}

export async function deliverWelcomeEmail(
  admin: ReturnType<typeof createAdminClient>,
  params: OwnerWelcomeParams,
): Promise<WelcomeEmailResult> {
  const { studioId } = params;

  const claim = await claimWelcomeEmailAttempt(admin, studioId);
  if (claim.error) {
    markError("claim", "write_failed");
    return "failed";
  }
  if (claim.attemptId === null) {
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

  const rec = await recordWelcomeEmailResult(admin, studioId, attemptId, sendStatus);
  if (rec.error) markError("stamp", "write_failed");
  return sendStatus;
}

const welcomeResult = (result: StudioWelcomeResult): WelcomeEmailResult =>
  result === "sent" ? "sent" : result === "not_configured" ? "not_configured" : "failed";

async function welcomeOnItsWay(admin: ReturnType<typeof createAdminClient>, studioId: string, askedAt: number): Promise<"recently_tried" | "not_checked" | null> {
  try {
    const { data, error } = await admin
      .from("studio_onboarding")
      .select("welcome_email_status, welcome_email_last_attempted_at")
      .eq("studio_id", studioId)
      .maybeSingle();
    if (!error) return welcomeMayStillBeHeld(data, askedAt) ? "recently_tried" : null;
  } catch {
  }
  markError("note", "read_failed");
  return "not_checked";
}

export async function deliverOwnerWelcome(
  admin: ReturnType<typeof createAdminClient>,
  params: OwnerWelcomeParams,
): Promise<WelcomeEmailResult> {
  const askedAt = Date.now();
  // Constraint: an email still owed must leave from its queue, or the five-minute job sends it a second time.
  const owed = await deliverStudioWelcome(params.studioId, studioWelcomeDeps(admin, params.origin));
  if (owed !== "none") return welcomeResult(owed);
  // Constraint: "none" also means that another try holds the row right now, and that one still sends it.
  return (await welcomeOnItsWay(admin, params.studioId, askedAt)) ?? deliverWelcomeEmail(admin, params);
}

export async function welcomeNewAdminStudio(
  admin: ReturnType<typeof createAdminClient>,
  params: OwnerWelcomeParams & { plan: PlanKey },
): Promise<WelcomeEmailResult> {
  let owed: { error: unknown } | null = null;
  try {
    owed = await admin.rpc("owe_studio_welcome_email", { p_studio: params.studioId, p_plan: params.plan });
  } catch {
    owed = null;
  }
  if (!owed || owed.error) {
    markError("owe", "write_failed");
    return "failed";
  }
  return welcomeResult(await deliverStudioWelcome(params.studioId, studioWelcomeDeps(admin, params.origin)));
}
