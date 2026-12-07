export type DeliveryKind = "invitation" | "recipient_proof";

export type DeliveryLogInput = {
  kind: DeliveryKind;
  studioId: string;
  invitationId: string;
  challengeId?: string | null;
  disposition: string;
  providerMessageId?: string | null;
};

export type DeliveryLogRecord = {
  event: "waitlist_delivery";
  kind: DeliveryKind;
  studio_id: string;
  invitation_id: string;
  challenge_id: string | null;
  disposition: string;
  provider_message_id: string | null;
};

export function buildDeliveryLogRecord(
  input: DeliveryLogInput,
): DeliveryLogRecord {
  return {
    event: "waitlist_delivery",
    kind: input.kind,
    studio_id: input.studioId,
    invitation_id: input.invitationId,
    challenge_id: input.challengeId ?? null,
    disposition: input.disposition,
    provider_message_id: input.providerMessageId ?? null,
  };
}

export const DELIVERY_LOG_KEYS: readonly string[] = [
  "event",
  "kind",
  "studio_id",
  "invitation_id",
  "challenge_id",
  "disposition",
  "provider_message_id",
] as const;
