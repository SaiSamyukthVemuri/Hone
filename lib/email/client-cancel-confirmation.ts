import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { clientSelfServicePolicyFromStudio } from "@/lib/booking/client-self-service-policy";
import { clientDeliveryEmail } from "@/lib/clients/delivery-email";
import { emailBookingReference } from "@/lib/email/booking-reference";
import {
  sendWaitlistEmailIdempotent,
  type IdempotentEmailTransport,
  type WaitlistSendOutcome,
} from "@/lib/email/new-client-waitlist-send";
import { resolveReplyTo, studioClientContactEmail } from "@/lib/email/studio-identity";
import { buildCancellationEmail } from "@/lib/email/templates/appointment";
import type { Studio } from "@/lib/types/database";

export const CLIENT_CANCEL_CONFIRMATION_TEMPLATE_KEY = "client_cancel_confirmation";

// Constraint: ships off; only an explicit "true" turns it on, which needs separate activation approval.
export function clientCancelConfirmationEmailEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.HONE_CLIENT_CANCEL_CONFIRMATION_EMAIL_ENABLED === "true";
}

export type ClientCancelConfirmationOutcome =
  | "disabled"
  | "no_client"
  | "archived_client"
  | "no_email"
  | "sent"
  | "refused"
  | "unconfirmed";

type ClientRow = { email: string | null; pending_email: string | null; archived_at: string | null };

export function clientCancelConfirmationEventScope(appointmentId: string, cancelledAt: string | null): string {
  const ms = cancelledAt ? Date.parse(cancelledAt) : Number.NaN;
  return `${CLIENT_CANCEL_CONFIRMATION_TEMPLATE_KEY}/${appointmentId}/${Number.isFinite(ms) ? ms : "once"}`;
}

export async function sendClientSelfCancelConfirmation(args: {
  admin: SupabaseClient;
  appointmentId: string;
  clientId: string;
  cancelledAt: string | null;
  studio: Studio;
  serviceName: string;
  durationMinutes: number;
  startsAt: Date;
  env?: NodeJS.ProcessEnv;
  transport?: IdempotentEmailTransport | null;
}): Promise<ClientCancelConfirmationOutcome> {
  if (!clientCancelConfirmationEmailEnabled(args.env)) return "disabled";

  const { data, error } = await args.admin
    .from("clients")
    .select("email, pending_email, archived_at")
    .eq("id", args.clientId)
    .eq("studio_id", args.studio.id)
    .maybeSingle();
  if (error) return "unconfirmed";
  if (!data) return "no_client";
  const client = data as ClientRow;
  if (client.archived_at) return "archived_client";
  const to = clientDeliveryEmail(client)?.trim() ?? "";
  if (!to || !to.includes("@")) return "no_email";

  const slug = args.studio.slug?.trim();
  const rebookUrl = slug && clientSelfServicePolicyFromStudio(args.studio).portal
    ? `${getRequiredAppOrigin()}/book/${encodeURIComponent(slug)}`
    : undefined;
  const { subject, html, text } = buildCancellationEmail({
    bookingReference: emailBookingReference(args.appointmentId),
    recipientName: to,
    clientName: null,
    studioName: args.studio.name,
    serviceName: args.serviceName,
    durationMinutes: args.durationMinutes,
    startsAt: args.startsAt,
    timezone: args.studio.timezone,
    actorName: null,
    actorRole: "client",
    reason: null,
    isClient: true,
    rebookUrl,
  });

  const outcome: WaitlistSendOutcome = await sendWaitlistEmailIdempotent({
    namespace: "client",
    studioId: args.studio.id,
    eventScope: clientCancelConfirmationEventScope(args.appointmentId, args.cancelledAt),
    eventOnlyKey: true,
    to,
    subject,
    html,
    text,
    studioIdentity: {
      displayName: args.studio.name ?? null,
      replyTo: resolveReplyTo(studioClientContactEmail(args.studio)),
    },
    ...(args.transport !== undefined ? { transport: args.transport } : {}),
  });
  if (outcome.status === "accepted") return "sent";
  if (outcome.status === "rejected") return "refused";
  return "unconfirmed";
}
