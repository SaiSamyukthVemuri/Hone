import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildJourney, MESSAGE_SETTINGS, type StepId } from "@/lib/message-preview/journey";
import { inputFor } from "./harness";

const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");

const STEP_FOR_BUILDER: Record<string, StepId> = {
  buildClientConfirmationEmail: "confirmation",
  buildBookingConfirmationSms: "confirmation",
  buildCancellationEmail: "studio_cancels",
  buildAppointmentMovedEmail: "studio_moves",
  build24hReminderEmail: "reminder_24h",
  build24hReminderSms: "reminder_24h",
  build2hReminderEmail: "reminder_2h",
  build2hReminderSms: "reminder_2h",
  buildIntakeReminderEmail: "reminder_24h",
  buildIntakeRequestEmail: "intake_request",
  buildPostcareEmail: "aftercare",
  buildNewClientWaitlistClientEmail: "waitlist_join",
  buildWaitlistJoinAckSms: "waitlist_join",
  buildWaitlistInvitationEmail: "waitlist_invitation",
  buildWaitlistInvitationSms: "waitlist_invitation",
  buildPaymentReceiptEmail: "card_receipt",
  renderReceiptEmail: "card_receipt",
  buildCardDeclinedEmail: "card_declined",
  buildConsentRequestEmail: "consent_request",
};

const APPOINTMENT_EMAILS = "lib/email/send-appointment.ts";
const STEPS_FOR_SENDER: Record<string, StepId[]> = {
  [`${APPOINTMENT_EMAILS} sendBookingConfirmationToClient`]: ["confirmation", "client_moves"],
  [`${APPOINTMENT_EMAILS} sendCancellationEmail`]: ["studio_cancels"],
  [`${APPOINTMENT_EMAILS} send24hReminderToClient`]: ["reminder_24h"],
  [`${APPOINTMENT_EMAILS} send2hReminderToClient`]: ["reminder_2h"],
  [`${APPOINTMENT_EMAILS} sendIntakeReminderToClient`]: ["reminder_24h", "reminder_2h"],
  [`${APPOINTMENT_EMAILS} sendAppointmentReminderOperation`]: ["reminder_24h", "reminder_2h"],
  [`${APPOINTMENT_EMAILS} sendPostcareToClient`]: ["aftercare"],
  [`${APPOINTMENT_EMAILS} sendIntakeUpdateRequestToClient`]: ["intake_request"],
  "lib/email/notify-appointment-moved.ts notifyAppointmentMoved": ["studio_moves"],
  "lib/email/client-cancel-confirmation.ts sendClientSelfCancelConfirmation": ["client_cancels"],
  "lib/billing/payment-receipt.ts sendPaymentChargeReceipt": ["card_receipt"],
  "lib/billing/recorded-receipt-email.ts sendRecordedPaymentReceipt": ["recorded_receipt"],
  "lib/sms/send-appointment.ts sendWithLedgerRow": ["confirmation", "reminder_24h", "reminder_2h"],
  "app/book/[slug]/waitlist-actions.ts sendClientAcknowledgement": ["waitlist_join"],
  "lib/waitlist/delivery/join-ack-sms.ts sendWaitlistJoinAckSms": ["waitlist_join"],
  "lib/waitlist/delivery/send.ts sendWaitlistInvitationEmail": ["waitlist_invitation"],
  "lib/waitlist/delivery/sms.ts sendWaitlistInvitationSms": ["waitlist_invitation"],
};

const SENDER_NOT_PART_OF_A_VISIT: Record<string, string> = {
  "app/(app)/clients/[id]/portal-messages-actions.ts createPortalMessageAction": "tells the client a portal message is waiting",
  "app/(app)/clients/[id]/sms-consent-request-actions.ts requestSmsConsentFormAction": "asks the client to agree to texts, not about a visit",
  "app/(app)/settings/messages/email-templates/actions.ts sendTestEmailAction": "a test the owner sends to themselves",
  "app/(app)/settings/team/actions.ts sendInvitationEmail": "goes to a new team member",
  "app/book/[slug]/signup-actions.ts requestBookingSignupAction": "a sign-in link the client asks for",
  "app/book/[slug]/waitlist-actions.ts submitToDurableWaitlist": "goes to the studio",
  "app/book/[slug]/waitlist-actions.ts submitViaStudioNotification": "goes to the studio",
  "app/portal/login/actions.ts requestPortalMagicLinkAction": "a sign-in link the client asks for",
  "app/portal/portal-message-actions.ts createPortalMessageReplyAction": "goes to the studio",
  "lib/email/client.ts getResendTransport": "the shared way out for emails",
  "lib/email/new-client-waitlist-send.ts attempt": "the shared way out for waitlist emails",
  [`${APPOINTMENT_EMAILS} sendWithIdempotencyKey`]: "the shared way out for emails",
  [`${APPOINTMENT_EMAILS} sendEmailSafely`]: "the shared way out for emails",
  [`${APPOINTMENT_EMAILS} sendBookingNotificationToPractitioner`]: "goes to the studio",
  [`${APPOINTMENT_EMAILS} sendNoShowFollowupToClient`]: "has no caller",
  "lib/email/send-studio-welcome.ts deliverStudioWelcome": "goes to a new studio owner",
  "lib/email/send-studio-invitation.ts deliverStudioMessage": "goes to a studio owner, from Hone",
  "lib/email/send-welcome.ts deliverWelcomeEmail": "goes to a new studio owner",
  "lib/email/send-texting-email.ts send": "goes to the studio owner about setting up texts",
  "lib/ops/alert-email.ts notifyCriticalOpsAlert": "goes to the Hone team",
  "lib/legal/terms-notice-server.ts strictTransport": "goes to the studio owner about new Hone terms",
  "lib/subscriptions/send-notices.ts sendDueNotices": "goes to the studio owner about their Hone subscription",
  "lib/platform-alerts/signup-alert.ts sendOne": "goes to the Hone team",
  "lib/platform-leads/alert-delivery.ts cancellableTransport": "goes to the Hone team",
  "lib/portal/magic-link.ts issuePortalMagicLink": "a sign-in link the client asks for",
  "lib/waitlist/client-notices.ts defaultDeps": "off everywhere; needs a step before HONE_WAITLIST_CLIENT_EMAILS_ENABLED goes on",
  "lib/waitlist/decline-owner-email.ts sendOne": "goes to the studio",
  "lib/waitlist/delivery/send.ts sendWaitlistRecipientProofEmail": "a code the client asks for",
};

const NOT_PART_OF_A_VISIT: Record<string, string> = {
  buildPractitionerNotificationEmail: "goes to the studio",
  buildNewClientWaitlistStudioEmail: "goes to the studio",
  buildWaitlistDeclineOwnerEmail: "goes to the studio",
  buildInvitationEmail: "goes to a new team member",
  buildTermsNoticeEmail: "goes to the studio owner about new Hone terms",
  buildStudioAccessEmail: "goes to the studio owner when Hone suspends or opens the studio",
  buildStudioWelcomeEmail: "goes to a new studio owner",
  buildTextingEmail: "goes to the studio owner about setting up texts",
  buildStudioInvitationEmail: "goes to a new studio owner",
  buildAccessEndingEmail: "goes to a studio owner, from Hone",
  renderSystemEmail: "the frame for the team invitation",
  renderLockedEmail: "the frame for a code or a sign-in link the client asks for",
  buildPortalMagicLinkEmail: "a sign-in link the client asks for",
  buildWaitlistRecipientProofEmail: "a code the client asks for",
  buildPortalMessageNotificationEmail: "tells the client a portal message is waiting",
  buildPortalReplyNotificationEmail: "goes to the studio",
  buildNoShowFollowupEmail: "has no caller",
  buildRefundConfirmationEmail: "off everywhere; needs a step before HONE_CLIENT_REFUND_EMAIL_ENABLED goes on",
  buildWaitlistInvitationReminderEmail: "off everywhere; needs a step before HONE_WAITLIST_CLIENT_EMAILS_ENABLED goes on",
  buildWaitlistWithdrawnEmail: "off everywhere; needs a step before HONE_WAITLIST_CLIENT_EMAILS_ENABLED goes on",
};

const NOT_A_MESSAGE_SWITCH = [
  "email_templates_activated_at",
  "send_no_show_followup",
  "send_waitlist_invitation_reminder_email",
  "send_waitlist_withdrawn_email",
  "notify_practitioner_on_new_booking",
  "postcare_warning_signs_text",
  "postcare_product_recommendations_text",
  "postcare_review_url",
  "postcare_review_prompt_text",
  "postcare_contact_email",
  "cancellation_policy_text",
  "no_show_policy_text",
  "owner_email",
  "birthday_reminder_color",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sourceFiles(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []);
}

const builders = [...sourceFiles("lib/email"), "lib/sms/templates.ts"].flatMap((f) => [...read(f).matchAll(/export (?:async )?(?:function|const) ((?:build|render)\w+(?:Email|Sms))\b/g)].map((m) => m[1]!));

const HANDS_OVER_TO_A_PROVIDER = /\b(?:sendEmailSafely|sendWaitlistEmailIdempotent|sendSmsSafely)\(|\.emails\.send\b/g;

function senders(): string[] {
  const found = new Set<string>();
  for (const file of ["app", "lib", "components"].flatMap(sourceFiles)) {
    const source = read(file);
    const functions = [...source.matchAll(/^(?:export )?(?:default )?(?:async )?function (\w+)/gm)];
    for (const call of source.matchAll(HANDS_OVER_TO_A_PROVIDER)) {
      if (/function $/.test(source.slice(0, call.index))) continue;
      const inside = functions.filter((f) => f.index < call.index).at(-1)?.[1] ?? "top level";
      found.add(`${file} ${inside}`);
    }
  }
  return [...found].sort();
}

describe("a new message or message setting has to be placed in the preview", () => {
  it("every place that hands an email or text to a provider is a step in the preview, or is listed as not part of a visit", () => {
    expect(senders()).toEqual([...Object.keys(STEPS_FOR_SENDER), ...Object.keys(SENDER_NOT_PART_OF_A_VISIT)].sort());
  });

  it("every email and text template is a step in the preview, or is listed as not part of a visit", () => {
    expect(builders.length).toBeGreaterThan(20);
    expect([...builders].sort()).toEqual([...Object.keys(STEP_FOR_BUILDER), ...Object.keys(NOT_PART_OF_A_VISIT)].sort());
  });

  it("every step named here is really shown", () => {
    const j = buildJourney(inputFor({ path: "waitlist_invited" }));
    if (!j.open) throw new Error(j.reason);
    const shown = [...j.before, ...j.after, ...j.changes, ...j.onRequest].map((s) => s.id);
    for (const step of new Set([...Object.values(STEP_FOR_BUILDER), ...Object.values(STEPS_FOR_SENDER).flat()])) expect(shown).toContain(step);
  });

  it("every studio column that sounds like a message setting is read by the preview, or is listed as something else", () => {
    const columns = new Set<string>();
    for (const f of readdirSync(path.join(process.cwd(), "supabase/migrations")).filter((n) => n.endsWith(".sql"))) {
      for (const alter of read(`supabase/migrations/${f}`).matchAll(/alter table\s+(?:if exists\s+)?(?:only\s+)?(?:public\.)?studios\b[^;]*;/gi)) {
        for (const add of alter[0].matchAll(/add column\s+(?:if not exists\s+)?(\w+)/gi)) columns.add(add[1]!);
      }
    }
    const type = read("lib/types/database.ts").match(/export type Studio = \{([\s\S]*?)\n\};/)![1]!;
    for (const m of type.matchAll(/^ {2}(\w+)\??:/gm)) columns.add(m[1]!);
    const sounds = [...columns].filter((c) => /send_|sms|text|email|remind|postcare|intake|notif|follow|fallback|booking_steps|client_(cancellation|reschedule)/.test(c));
    const known = new Set<string>([...MESSAGE_SETTINGS, ...NOT_A_MESSAGE_SWITCH]);
    expect(sounds.filter((c) => !known.has(c))).toEqual([]);
    expect([...known].filter((c) => !columns.has(c))).toEqual([]);
  });

  it("both ways of charging a card still email the receipt by themselves", () => {
    const callers = ["app", "lib"].flatMap(sourceFiles).filter((f) => /await autoSendReceiptAfterCharge\(/.test(read(f)));
    expect(callers.sort()).toEqual(["app/(app)/calendar/[id]/manual-fee-actions.ts", "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts"]);
  });

  it("the missed-visit email still has no caller, so the preview is right to say nothing goes", () => {
    const callers = ["app", "lib", "components"].flatMap(sourceFiles).filter((f) => /sendNoShowFollowupToClient\s*\(/.test(read(f).replace(/export async function sendNoShowFollowupToClient\s*\(/, "")));
    expect(callers).toEqual([]);
  });
});
