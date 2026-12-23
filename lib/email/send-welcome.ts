import "server-only";
import { getResendTransport, FROM_ADDRESS } from "@/lib/email/client";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { buildWelcomeEmail, type WelcomeEmailParams } from "@/lib/email/templates/welcome";
import {
  claimWelcomeEmailAttempt,
  recordWelcomeEmailResult,
} from "@/lib/onboarding/state";
import type { createAdminClient } from "@/lib/supabase/admin-server";

export type WelcomeEmailResult =
  | "sent"
  | "failed"
  | "not_configured"
  | "already_in_progress";

function markError(stage: string, code: string): void {
  console.error(`welcome_email_error:${stage}:${code}`);
}

export async function deliverWelcomeEmail(
  admin: ReturnType<typeof createAdminClient>,
  params: { studioId: string } & WelcomeEmailParams,
): Promise<WelcomeEmailResult> {
  const { studioId, ...emailParams } = params;

  const claim = await claimWelcomeEmailAttempt(admin, studioId);
  if (claim.error) {
    markError("claim", "write_failed");
    return "failed";
  }
  if (claim.attemptId === null) {
    return "already_in_progress";
  }
  const attemptId = claim.attemptId;

  const transport = getResendTransport();
  if (!transport) {
    const rec = await recordWelcomeEmailResult(admin, studioId, attemptId, "not_sent");
    if (rec.error) markError("stamp", "write_failed");
    return "not_configured";
  }

  let sendStatus: "sent" | "failed";
  const { subject, html, text } = buildWelcomeEmail({ ...emailParams, signInUrl: `${getRequiredAppOrigin()}/login` });
  try {
    const { error } = await transport.emails.send({
      from: FROM_ADDRESS,
      to: emailParams.ownerEmail,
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
