import "server-only";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { FROM_ADDRESS, getResendTransport } from "@/lib/email/client";
import { deliverStudioMessage, studioMailDeps } from "@/lib/email/send-studio-invitation";
import { WELCOME_PRODUCTION_ORIGIN } from "@/lib/email/send-studio-welcome";
import { buildStudioAccessEmail, type AccessBilling, type AccessNoticeKind } from "@/lib/email/templates/studio-access";
import { subscriptionTestInboxAllowed } from "@/lib/subscriptions/plans";
import { runCommand, type Operator } from "./server";

export type AccessNotice = { kind: AccessNoticeKind; closure: string; studioId: string; studioName: string; billing: AccessBilling };

// Security: outside the live site every such email says [Test] and only the approved inbox gets one.
export async function tellOwner(operator: Operator, notice: AccessNotice): Promise<string> {
  const origin = getRequiredAppOrigin();
  const { subject, html, text } = buildStudioAccessEmail({ ...notice, origin });
  const live = origin.replace(/\/+$/, "") === WELCOME_PRODUCTION_ORIGIN;
  const answer = await runCommand(operator, "queue_studio_access_notice", {
    p_closure: notice.closure, p_kind: notice.kind, p_message: { from: FROM_ADDRESS, subject: (live ? "" : "[Test] ") + subject, html, text },
  }, { action: "studio_access_notice_queued", id: notice.studioId });
  if (answer.status === "already") return "The owner has this email already.";
  if (answer.status === "no_owner") return "No owner has joined yet, so no email went out.";
  if (answer.status !== "queued" || typeof answer.message_id !== "string") return NOT_SENT;
  const inbox = process.env.HONE_BILLING_TEST_RECIPIENT?.trim();
  const mail = await deliverStudioMessage(answer.message_id, {
    ...studioMailDeps(operator.admin, origin), transport: getResendTransport("subscription"),
    testRecipients: inbox && subscriptionTestInboxAllowed(process.env, inbox) ? inbox : undefined,
  });
  if (mail === "sent") return "The owner got an email about it.";
  if (mail === "pending") return "The email to the owner did not go out yet. Hone tries it again.";
  if (mail === "uncertain") return "It is not certain that the email to the owner went out, so check with them.";
  return NOT_SENT;
}
const NOT_SENT = "No email went to the owner, so write to them yourself.";
