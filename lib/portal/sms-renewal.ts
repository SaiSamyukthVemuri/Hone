import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { APPOINTMENT_SMS_CONSENT_VERSION, APPOINTMENT_SMS_CONSENT_VERSION_V2, type SmsConsentText } from "@/lib/sms/appointment-sms-copy";
import { readPersonalRenewal } from "@/lib/sms/personal-renewal";
import { clientAppointmentText, confirmedPilotName, readClientAvailability } from "@/lib/sms/client-sms-availability";
import type { ClientSmsScope } from "@/lib/sms/client-sms-scope";
import { isSmsDestinationInScope, isTextablePhone, normalizePhoneForSms } from "@/lib/sms/phone";
import { smsWordingShown } from "@/lib/sms/shared-number-hold";
import { resolveStudioSmsName } from "@/lib/sms/studio-display-name";
import { resolveStudioSmsSender, smsDestinationScope } from "@/lib/sms/studio-sender";
import type { PortalSession } from "./session";
import { hashToken } from "./tokens";
import { TEXT_CLIENT_COLUMNS, type TextClient } from "./text-reminder-eligibility";

export type RenewalOffer = { proof: string; lastFour: string; text: SmsConsentText };
export type RenewalClient = TextClient & { email: string | null };
export const RENEWAL_CLIENT_COLUMNS = `${TEXT_CLIENT_COLUMNS},email`;

export async function readPortalSmsRenewal(
  admin: SupabaseClient, session: PortalSession, client: RenewalClient, availability?: ClientSmsScope,
) {
  const { studioId, clientId } = session;
  const phone = normalizePhoneForSms(client.phone);
  if (!phone || !isTextablePhone(phone) || !client.sms_consent_at || client.archived_at ||
      (client.sms_opted_out_at && client.sms_opt_out_source !== "twilio_stop")) return null;

  const scope = { studioId, clientId, phone, email: client.email?.trim() || null };
  const context = await readPersonalRenewal(admin, scope);
  if (!context) return null;
  const [sender, studio] = await Promise.all([
    resolveStudioSmsSender(admin, studioId),
    admin.from("studios").select("name").eq("id", studioId).maybeSingle(),
  ]);
  if (!sender.ok || !isSmsDestinationInScope(phone, smsDestinationScope(sender)) ||
      studio.error || typeof studio.data?.name !== "string") return null;
  const current = availability ?? await readClientAvailability(admin, studioId);
  if (current === "closed") return null;
  const name = current === "ordinary"
    ? await resolveStudioSmsName(admin, { id: studioId, name: studio.data.name }) : await confirmedPilotName(admin, studioId);
  if (!name) return null;
  const wording = await smsWordingShown(admin, studioId, name);
  const version = sender.account.owner === "hone" ? APPOINTMENT_SMS_CONSENT_VERSION : APPOINTMENT_SMS_CONSENT_VERSION_V2;
  if (!wording.offered || wording.consent.version !== version) return null;
  const text = clientAppointmentText(wording.consent, current, name);
  if (!text) return null;

  const proof = hashToken(JSON.stringify([
    "portal-appointment-texts", session.id, studioId, clientId, phone, scope.email,
    context.revision, sender.senderE164, text,
  ]));
  const offer: RenewalOffer = { proof, lastFour: phone.slice(-4), text };
  return { offer, scope: { ...scope, revision: context.revision } };
}
