import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  sendWaitlistEmailIdempotent,
  type IdempotentEmailTransport,
} from "@/lib/email/new-client-waitlist-send";
import { studioEmailIdentity } from "@/lib/email/studio-identity";
import { buildWaitlistInvitationEmail } from "@/lib/email/templates/waitlist-invitation";
import { emailWaitlistReference } from "@/lib/email/waitlist-reference";
import { buildWaitlistRecipientProofEmail } from "@/lib/email/templates/waitlist-recipient-proof";
import {
  challengeMailability,
  classifyDelivery,
  invitationExpiryLabel,
  invitationIsLive,
  invitationSendWindow,
  retryableRefusal,
  terminalRefusal,
  proofWindowMinutes,
  type DeliveryDisposition,
} from "./policy";
import { buildDeliveryLogRecord, type DeliveryLogRecord } from "./log-safety";



export type DeliveryResult = {
  disposition: DeliveryDisposition;
  log: DeliveryLogRecord;
};

export type DeliveryStudio = {
  id: string;
  name?: string | null;
  timezone?: string | null;
  postcare_contact_email?: string | null;
  owner_email?: string | null;
};

export async function sendWaitlistInvitationEmail(args: {
  noticeAdmin?: SupabaseClient;
  studio: DeliveryStudio;
  invitationId: string;
  recipientEmail: string;
  invitationUrl: string;
  issuedAt: Date;
  expiresAt: Date;
  textsReconsentUrl?: string | null;
  now?: Date;
  transport?: IdempotentEmailTransport | null;
}): Promise<DeliveryResult> {
  const now = args.now ?? new Date();

  if (!invitationIsLive(args.expiresAt, now)) {
    const disposition = terminalRefusal("invitation_expired", "invitation");
    return {
      disposition,
      log: buildDeliveryLogRecord({
        kind: "invitation",
        studioId: args.studio.id,
        invitationId: args.invitationId,
        disposition: disposition.reason,
      }),
    };
  }

  const window = invitationSendWindow(args.issuedAt, now);
  if (!window.eligible) {
    const disposition =
      window.disposition === "terminal"
        ? terminalRefusal(window.reason, "invitation")
        : retryableRefusal(window.reason);
    return {
      disposition,
      log: buildDeliveryLogRecord({
        kind: "invitation",
        studioId: args.studio.id,
        invitationId: args.invitationId,
        disposition: disposition.reason,
      }),
    };
  }

  const email = buildWaitlistInvitationEmail({
    studioName: args.studio.name ?? "",
    invitationUrl: args.invitationUrl,
    expiresAtLabel: invitationExpiryLabel(args.expiresAt, args.studio.timezone),
    invitationReference: emailWaitlistReference(args.invitationId),
    textsReconsentUrl: args.textsReconsentUrl ?? null,
  });

  const outcome = await sendWaitlistEmailIdempotent({
    notice: args.noticeAdmin ? { admin: args.noticeAdmin, purpose: "waitlist_invitation" } : undefined,
    namespace: "client",
    studioId: args.studio.id,
    eventScope: args.invitationId,
    to: args.recipientEmail,
    subject: email.subject,
    html: email.html,
    text: email.text,
    payloadCarriesSecret: true,
    ...(args.transport !== undefined ? { transport: args.transport } : {}),
  });

  const disposition = classifyDelivery(outcome, "invitation");
  return {
    disposition,
    log: buildDeliveryLogRecord({
      kind: "invitation",
      studioId: args.studio.id,
      invitationId: args.invitationId,
      disposition: disposition.reason,
      providerMessageId:
        outcome.status === "accepted" ? outcome.messageId : null,
    }),
  };
}

export async function sendWaitlistRecipientProofEmail(args: {
  studio: DeliveryStudio;
  invitationId: string;
  challengeId: string;
  recipientEmail: string;
  code: string;
  issuedAt: Date;
  expiresAt: Date;
  action: "book" | "decline";
  now?: Date;
  transport?: IdempotentEmailTransport | null;
}): Promise<DeliveryResult> {
  const now = args.now ?? new Date();

  const mailability = challengeMailability(args.issuedAt, args.expiresAt, now);
  if (!mailability.mailable) {
    const disposition =
      mailability.reason === "clock_disagreement"
        ? retryableRefusal(`challenge_${mailability.reason}`)
        : terminalRefusal(`challenge_${mailability.reason}`, "recipient_proof");
    return {
      disposition,
      log: buildDeliveryLogRecord({
        kind: "recipient_proof",
        studioId: args.studio.id,
        invitationId: args.invitationId,
        challengeId: args.challengeId,
        disposition: disposition.reason,
      }),
    };
  }

  const email = buildWaitlistRecipientProofEmail({
    studioName: args.studio.name ?? "",
    code: args.code,
    windowMinutes: proofWindowMinutes(args.issuedAt, args.expiresAt),
    action: args.action,
  });

  const outcome = await sendWaitlistEmailIdempotent({
    namespace: "client",
    studioId: args.studio.id,
    eventScope: args.challengeId,
    to: args.recipientEmail,
    subject: email.subject,
    html: email.html,
    text: email.text,
    studioIdentity: studioEmailIdentity(args.studio),
    payloadCarriesSecret: true,
    ...(args.transport !== undefined ? { transport: args.transport } : {}),
  });

  const disposition = classifyDelivery(outcome, "recipient_proof");
  return {
    disposition,
    log: buildDeliveryLogRecord({
      kind: "recipient_proof",
      studioId: args.studio.id,
      invitationId: args.invitationId,
      challengeId: args.challengeId,
      disposition: disposition.reason,
      providerMessageId:
        outcome.status === "accepted" ? outcome.messageId : null,
    }),
  };
}
