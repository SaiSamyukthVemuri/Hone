export type ClientSelfServicePolicy = {
  cancellation: boolean;
  reschedule: boolean;
  portal: boolean;
};

export const DEFAULT_CLIENT_SELF_SERVICE_POLICY: ClientSelfServicePolicy =
  Object.freeze({ cancellation: true, reschedule: true, portal: true });

export type ClientSelfServiceStudioFlags = {
  client_cancellation_enabled?: boolean;
  client_reschedule_enabled?: boolean;
  client_portal_enabled?: boolean;
  studio_managed_appointments?: boolean;
};

export type ClientSelfServicePolicyColumns = {
  client_cancellation_enabled?: unknown;
  client_reschedule_enabled?: unknown;
  client_portal_enabled?: unknown;
  studio_managed_appointments?: unknown;
  hone_closed_at?: unknown;
};

// Security: hone_closed_at is set while Hone has suspended or archived the studio. It takes no online booking.
export function studioClosedByHone(studio: object | null | undefined): boolean {
  return Boolean((studio as { hone_closed_at?: unknown } | null | undefined)?.hone_closed_at);
}

function managedByStudio(studio: object | null | undefined): boolean {
  const value = (studio as { studio_managed_appointments?: unknown } | null | undefined)?.studio_managed_appointments;
  return value !== undefined && value !== null && value !== false;
}

export function studioManagesAppointments(studio: object | null | undefined): boolean {
  return studioClosedByHone(studio) || managedByStudio(studio);
}

function flag(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return value === true;
}

export function clientSelfServicePolicyFromStudio(
  studio: ClientSelfServicePolicyColumns | null | undefined,
): ClientSelfServicePolicy {
  if (!studio) return DEFAULT_CLIENT_SELF_SERVICE_POLICY;
  if (managedByStudio(studio)) {
    return { cancellation: false, reschedule: false, portal: false };
  }
  if (studioClosedByHone(studio)) return { cancellation: flag(studio.client_cancellation_enabled), reschedule: false, portal: false };
  return {
    cancellation: flag(studio.client_cancellation_enabled),
    reschedule: flag(studio.client_reschedule_enabled),
    portal: flag(studio.client_portal_enabled),
  };
}

export function clientManagePageAllowed(policy: ClientSelfServicePolicy): boolean {
  return policy.cancellation || policy.reschedule || policy.portal;
}

export const CLIENT_RESCHEDULE_DISABLED_CODE = "reschedule_disabled" as const;
export type ClientRescheduleDisabledCode = typeof CLIENT_RESCHEDULE_DISABLED_CODE;
export const CLIENT_CANCELLATION_DISABLED_CODE = "cancellation_disabled" as const;
export type ClientCancellationDisabledCode = typeof CLIENT_CANCELLATION_DISABLED_CODE;

function contact(studioName: string | null | undefined): string {
  const name = studioName?.trim();
  return name ? name : "the studio";
}

export function clientCancellationDisabledMessage(
  studioName?: string | null,
): string {
  return `Online cancellation isn't available. Your appointment is still booked. Please contact ${contact(studioName)} directly to cancel.`;
}

export function clientRescheduleDisabledMessage(
  studioName?: string | null,
): string {
  return `Online rescheduling isn't available. Your appointment is still booked at its current time. Please contact ${contact(studioName)} directly to change it.`;
}

export function clientManageDisabledMessage(studioName?: string | null): string {
  return `Appointments are managed directly by ${contact(studioName)}. Your appointment is unchanged. Please contact the studio for any changes.`;
}

export const PORTAL_OFF_STAFF_MESSAGE =
  "Client portal access is off for your studio. Clients cannot sign in, and no portal links are sent. Reminders and appointment emails are unaffected.";

export const PORTAL_MESSAGES_OFF_NOTE =
  "Client portal is off for this studio, so new portal messages can't be sent. Earlier messages stay visible here.";

export function clientPortalDisabledMessage(studioName?: string | null): string {
  return `Online client access isn't available for ${contact(studioName)}. Please contact the studio directly about your appointments, forms or care instructions.`;
}

export function clientOnlineBookingDisabledMessage(
  studioName?: string | null,
): string {
  return `This booking can't be completed online. Please contact ${contact(studioName)} directly to book.`;
}

export const STAFF_PORTAL_DISABLED_MESSAGE =
  "Client portal access is turned off for this studio, so no portal link can be sent.";

export const STAFF_PORTAL_MESSAGE_DISABLED_MESSAGE =
  "Client portal access is turned off for this studio, so clients cannot read portal messages. Please contact the client directly.";
