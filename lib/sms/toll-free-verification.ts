import { TOLL_FREE_E164, type TollfreeBusinessType, type TollfreeInquiryStarter } from "@/lib/sms/provider/types";

export type TollFreeVerificationRefusal =
  | "not_owner"
  | "no_waiting_number"
  | "invalid_input"
  | "provisioning_off"
  | "not_configured"
  | "unavailable";

export type StartTollFreeVerificationResult =
  | { ok: true; sessionId: string; sessionToken: string }
  | { ok: false; reason: TollFreeVerificationRefusal };

const BUSINESS_TYPES: readonly TollfreeBusinessType[] = ["sole_proprietor", "business"];
const VERIFIABLE_STATUSES = new Set(["awaiting_verification", "active"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function verifiableTollFreeNumber(sender: { status: string; phone_number: string | null } | null): string | null {
  const phone = sender?.phone_number ?? null;
  return sender && VERIFIABLE_STATUSES.has(sender.status) && phone && TOLL_FREE_E164.test(phone) ? phone : null;
}

export function tollFreeFormConfigured(env: Readonly<Record<string, string | undefined>>): boolean {
  return EMAIL.test(env.HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL?.trim() ?? "");
}

export async function startTollFreeVerification(input: {
  actor: { role: string; studioId: string };
  sender: { status: string; phone_number: string | null } | null;
  starter: TollfreeInquiryStarter | null;
  env: Readonly<Record<string, string | undefined>>;
  businessType: unknown;
  approvedCustomerProfileSid?: string | null;
}): Promise<StartTollFreeVerificationResult> {
  if (input.actor.role !== "owner") return { ok: false, reason: "not_owner" };
  const phone = verifiableTollFreeNumber(input.sender);
  if (!phone) return { ok: false, reason: "no_waiting_number" };
  const businessType = BUSINESS_TYPES.find((t) => t === input.businessType);
  if (!businessType) return { ok: false, reason: "invalid_input" };
  if (!input.starter) return { ok: false, reason: "provisioning_off" };
  const notificationEmail = input.env.HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL?.trim() ?? "";
  if (!tollFreeFormConfigured(input.env)) return { ok: false, reason: "not_configured" };
  const profile = businessType === "business" ? (input.approvedCustomerProfileSid ?? null) : null;
  const out = await input.starter.startTollfreeInquiry({
    phoneNumber: phone,
    notificationEmail,
    businessType,
    ...(profile ? { customerProfileSid: profile } : {}),
  });
  if (!out.ok) return { ok: false, reason: "unavailable" };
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
    case "unavailable":
      return "The verification form could not be opened just now. Try again in a few minutes; email reminders still go out as usual.";
  }
}
