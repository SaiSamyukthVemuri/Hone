export const OWNER_ONLY_NOTIFICATION_EVENT_TYPES = [
  "card_added",
  "card_replaced",
  "waitlist_offer_declined",
  "waitlist_withdrawal_requested",
  "appointment_handed_over",
  "appointment_ready_for_checkout",
] as const;

const EXCLUDE = `(${OWNER_ONLY_NOTIFICATION_EVENT_TYPES.join(",")})`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CANCEL_RECIPIENT_KEY_PREFIX = "appointment_cancelled:";

export function scopeNotificationsToViewer<
  Q extends { not: (column: string, operator: string, value: unknown) => Q; or: (filters: string) => Q },
>(query: Q, viewerIsOwner: boolean, viewerPractitionerId: string): Q {
  if (!UUID.test(viewerPractitionerId)) throw new Error("scopeNotificationsToViewer: viewer id is not a uuid");
  const visible = [
    "event_type.neq.appointment_cancelled",
    "dedupe_key.is.null",
    `dedupe_key.not.like.${CANCEL_RECIPIENT_KEY_PREFIX}*`,
    `practitioner_id.eq.${viewerPractitionerId}`,
    ...(viewerIsOwner ? ["practitioner_id.is.null"] : []),
  ];
  const perRecipient = query.or(visible.join(","));
  return viewerIsOwner ? perRecipient : perRecipient.not("event_type", "in", EXCLUDE);
}
