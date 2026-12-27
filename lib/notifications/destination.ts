import type { PractitionerNotification, PractitionerNotificationEventType } from "@/lib/types/database";
import { safeInAppHref } from "./safe-href";

export type StoredNotification = Pick<PractitionerNotification, "event_type" | "appointment_id" | "client_id" | "href" | "dedupe_key" | "created_at">;

export type NotificationTarget =
  | { kind: "appointment"; appointmentId: string; followMoves: boolean }
  | { kind: "intake"; clientId: string; intakeId: string | null; submittedBy: string }
  | { kind: "client_billing"; clientId: string }
  | { kind: "client"; clientId: string }
  | { kind: "waitlist_reply"; invitationId: string | null; followUpId: string | null }
  | { kind: "page"; href: string }
  | { kind: "gone" }
  | { kind: "details" };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const HAS_ID = new RegExp(UUID, "i");
const INTAKE_ID = new RegExp(`[?&]intake=(${UUID})(?:[&#]|$)`, "i");
const GONE: NotificationTarget = { kind: "gone" };
const DETAILS: NotificationTarget = { kind: "details" };

// Constraint: a row that lost its record keeps its old link, which must not be followed.
const lost = (n: StoredNotification) => (n.href ? GONE : DETAILS);

const appointment = (followMoves: boolean) => (n: StoredNotification): NotificationTarget =>
  n.appointment_id ? { kind: "appointment", appointmentId: n.appointment_id, followMoves } : lost(n);

const billing = (n: StoredNotification): NotificationTarget => (n.client_id ? { kind: "client_billing", clientId: n.client_id } : lost(n));

const waitlistReply = (field: "invitationId" | "followUpId", prefix: string) => {
  const key = new RegExp(`^${prefix}:(${UUID})$`, "i");
  return (n: StoredNotification): NotificationTarget => {
    const id = key.exec(n.dedupe_key ?? "")?.[1];
    return id ? { kind: "waitlist_reply", invitationId: null, followUpId: null, [field]: id } : lost(n);
  };
};

function storedPage(n: StoredNotification): NotificationTarget {
  const href = safeInAppHref(n.href);
  if (!href) return DETAILS;
  return HAS_ID.test(href) ? GONE : { kind: "page", href };
}

const TARGETS: Record<PractitionerNotificationEventType, (n: StoredNotification) => NotificationTarget> = {
  new_booking: appointment(false),
  appointment_cancelled: appointment(false),
  appointment_rescheduled: appointment(true),
  intake_submitted: (n) =>
    n.client_id ? { kind: "intake", clientId: n.client_id, intakeId: INTAKE_ID.exec(safeInAppHref(n.href) ?? "")?.[1] ?? null, submittedBy: n.created_at } : lost(n),
  card_added: billing,
  card_replaced: billing,
  waitlist_offer_declined: waitlistReply("invitationId", "waitlist-decline"),
  waitlist_withdrawal_requested: waitlistReply("followUpId", "waitlist-withdrawal"),
  texting_ready: storedPage,
  texting_needs_changes: storedPage,
  texting_update: storedPage,
};

function unknownType(n: StoredNotification): NotificationTarget {
  if (n.appointment_id) return { kind: "appointment", appointmentId: n.appointment_id, followMoves: false };
  if (n.client_id) return { kind: "client", clientId: n.client_id };
  return storedPage(n);
}

export function notificationTarget(n: StoredNotification): NotificationTarget {
  return Object.hasOwn(TARGETS, n.event_type) ? TARGETS[n.event_type as PractitionerNotificationEventType](n) : unknownType(n);
}

export const notificationHref = (id: string): string => `/notifications/${id}`;
