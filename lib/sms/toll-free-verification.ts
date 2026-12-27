import { TOLL_FREE_E164, type TollfreeBusinessType, type TollfreeInquiryStarter } from "@/lib/sms/provider/types";
import { NEEDS_PAID_PLAN, PLAN_NOT_READ } from "@/lib/sms/sender-picker-copy";
import { honeNotificationEmail, honePrimaryProfileSid } from "@/lib/sms/twilio-account";

export type TollFreeVerificationRefusal =
  | "not_owner"
  | "no_waiting_number"
  | "invalid_input"
  | "provisioning_off"
  | "not_configured"
  | "rate_limited"
  | "in_review"
  | "approved"
  | "with_hone"
  | "no_paid_plan"
  | "plan_unreadable"
  | "unavailable";

export type StartTollFreeVerificationResult =
  | { ok: true; sessionId: string; sessionToken: string }
  | { ok: false; reason: Exclude<TollFreeVerificationRefusal, "rate_limited" | "in_review" | "approved" | "with_hone" | "no_paid_plan" | "plan_unreadable"> | "closed_by_twilio" };

const BUSINESS_TYPES: readonly TollfreeBusinessType[] = ["sole_proprietor", "business"];
const VERIFIABLE_STATUSES = new Set(["awaiting_verification", "active"]);

export function verifiableTollFreeNumber(sender: { status: string; phone_number: string | null } | null): string | null {
  const phone = sender?.phone_number ?? null;
  return sender && VERIFIABLE_STATUSES.has(sender.status) && phone && TOLL_FREE_E164.test(phone) ? phone : null;
}

export function tollFreeFormConfigured(env: Readonly<Record<string, string | undefined>>): boolean {
  return honeNotificationEmail(env) !== null;
}

export async function startTollFreeVerification(input: {
  actor: { role: string; studioId: string };
  sender: { status: string; phone_number: string | null } | null;
  starter: TollfreeInquiryStarter | null;
  env: Readonly<Record<string, string | undefined>>;
  businessType: unknown;
  correction?: boolean;
  approvedCustomerProfileSid?: string | null;
}): Promise<StartTollFreeVerificationResult> {
  if (input.actor.role !== "owner") return { ok: false, reason: "not_owner" };
  const phone = verifiableTollFreeNumber(input.sender);
  if (!phone) return { ok: false, reason: "no_waiting_number" };
  // Constraint: a correction names no business type, so the answer already in Twilio's form is never replaced.
  const businessType = input.correction ? null : BUSINESS_TYPES.find((t) => t === input.businessType);
  if (businessType === undefined) return { ok: false, reason: "invalid_input" };
  if (!input.starter) return { ok: false, reason: "provisioning_off" };
  const notificationEmail = honeNotificationEmail(input.env);
  if (!notificationEmail) return { ok: false, reason: "not_configured" };
  const profile = businessType === "sole_proprietor" ? null : (input.approvedCustomerProfileSid ?? null);
  // Security: Twilio takes only the studio's own approved profile, never Hone's primary one.
  if (profile && profile === honePrimaryProfileSid(input.env)) return { ok: false, reason: "not_configured" };
  const out = await input.starter.startTollfreeInquiry({
    phoneNumber: phone,
    notificationEmail,
    businessType,
    ...(profile ? { customerProfileSid: profile } : {}),
  });
  if (!out.ok) return { ok: false, reason: out.code === "tollfree_request_closed" ? "closed_by_twilio" : "unavailable" };
  return { ok: true, sessionId: out.session.inquiryId, sessionToken: out.session.sessionToken };
}

export function verificationStartMessage(reason: TollFreeVerificationRefusal): string {
  switch (reason) {
    case "not_owner":
      return "Only studio owners can submit the number's verification.";
    case "no_waiting_number":
      return "This studio has no toll-free number waiting for verification.";
    case "invalid_input":
      return "Choose whether you work for yourself or as a registered business.";
    case "provisioning_off":
    case "not_configured":
      return "Number verification is not available yet. Email reminders still go out as usual.";
    case "rate_limited":
      return "Too many tries for now. Wait a few minutes, then try again.";
    case "in_review":
      return "Twilio is already reviewing this request. There is nothing more to send.";
    case "approved":
      return "Your number is already approved.";
    case "with_hone":
      return "This request can't be corrected here. Hone has been told and is looking into it.";
    case "no_paid_plan":
      return NEEDS_PAID_PLAN;
    case "plan_unreadable":
      return PLAN_NOT_READ;
    case "unavailable":
      return "The verification form could not be opened just now. Try again in a few minutes; email reminders still go out as usual.";
  }
}
