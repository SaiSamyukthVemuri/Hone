import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { changePhoneArgs, changePhoneClear, changeRoute, validDigest } from "./appointment-change-route";
import { isLedgerMessageId } from "./delivery-ledger";
import { smsStackObjectAbsent } from "./stack-objects";

export { dispatchAppointmentChangeSms, type AppointmentChangeOutcome } from "./appointment-change-dispatch";

export type AppointmentChangeSettings = { cancellations: boolean; reschedules: boolean };
type Session = { studioId: string; clientId: string; sessionId: string };
type Scope = Session & { phone: string | null };
export const APPOINTMENT_CHANGE_VERSION = "appointment_changes_v1";
export type AppointmentChangeOffer = { version: string; wording: string; revision: string; enabled: boolean };

export function appointmentChangeConsentWording(name: string) {
  return `I agree to texts from ${name} through Hone when my appointment is cancelled or rescheduled. ` +
    "One text per change. Message and data rates may apply. Reply STOP to opt out or HELP for help. " +
    "Optional. You can book without agreeing.";
}

async function settings(
  userDb: SupabaseClient, studioId: string, patch: Partial<AppointmentChangeSettings>,
): Promise<AppointmentChangeSettings | null> {
  if (!isLedgerMessageId(studioId)) return null;
  try {
    const { data, error } = await userDb.rpc("owner_appointment_change_sms", {
      p_studio_id: studioId, p_cancellations: patch.cancellations ?? null, p_reschedules: patch.reschedules ?? null,
    });
    if (error !== null || typeof data?.cancellations !== "boolean" || typeof data.reschedules !== "boolean") return null;
    if ((patch.cancellations !== undefined && patch.cancellations !== data.cancellations) ||
        (patch.reschedules !== undefined && patch.reschedules !== data.reschedules)) return null;
    return { cancellations: data.cancellations, reschedules: data.reschedules };
  } catch {
    return null;
  }
}

export function readAppointmentChangeSettings(userDb: SupabaseClient, studioId: string) {
  return settings(userDb, studioId, {});
}

export async function saveAppointmentChangeSettings(
  userDb: SupabaseClient, studioId: string, patch: Partial<AppointmentChangeSettings>,
): Promise<AppointmentChangeSettings | null> {
  if (!patch || !Object.keys(patch).length || Object.entries(patch).some(([k, v]) =>
    (k !== "cancellations" && k !== "reschedules") || typeof v !== "boolean")) return null;
  return settings(userDb, studioId, patch);
}

function sessionArgs(scope: Session) {
  if (![scope.studioId, scope.clientId, scope.sessionId].every(isLedgerMessageId)) return null;
  return { p_studio_id: scope.studioId, p_client_id: scope.clientId, p_session_id: scope.sessionId };
}

async function offerContext(admin: SupabaseClient, scope: Scope) {
  const subject = sessionArgs(scope);
  const number = changePhoneArgs(scope.phone);
  if (!subject || !number) return null;
  const route = await changeRoute(admin, scope.studioId, number.p_phone);
  if (!route) return null;
  const args = { ...subject, ...number, p_sender_tag: route.tag, p_name: route.name };
  const { data, error } = await admin.rpc("appointment_change_sms_consent", { ...args, p_action: "offer" });
  if (error !== null || data?.version !== APPOINTMENT_CHANGE_VERSION ||
      data.wording !== appointmentChangeConsentWording(route.name) ||
      !validDigest(data.revision) || typeof data.enabled !== "boolean") return null;
  const offer: AppointmentChangeOffer = {
    version: data.version, wording: data.wording, revision: data.revision, enabled: data.enabled,
  };
  return { offer, args, route };
}

export async function readAppointmentChangeOffer(admin: SupabaseClient, scope: Scope): Promise<AppointmentChangeOffer | null> {
  try {
    return (await offerContext(admin, scope))?.offer ?? null;
  } catch {
    return null;
  }
}

export async function confirmAppointmentChangeConsent(
  admin: SupabaseClient, scope: Scope, choice: Omit<AppointmentChangeOffer, "enabled"> & { accepted: boolean },
): Promise<boolean> {
  try {
    if (choice.accepted !== true || choice.version !== APPOINTMENT_CHANGE_VERSION || !validDigest(choice.revision)) return false;
    const context = await offerContext(admin, scope);
    if (!context || context.offer.enabled || context.offer.revision !== choice.revision || context.offer.wording !== choice.wording) return false;
    const { args, route } = context;
    if (!await changePhoneClear(admin, args.p_phone, route)) return false;
    if ((await changeRoute(admin, scope.studioId, args.p_phone))?.tag !== route.tag) return false;
    const { data, error } = await admin.rpc("appointment_change_sms_consent", {
      ...args, p_action: "agree", p_version: choice.version, p_wording: choice.wording, p_revision: choice.revision,
    });
    return error === null && data === true;
  } catch {
    return false;
  }
}

export async function readAppointmentChangeStatus(admin: SupabaseClient, scope: Session) {
  try {
    const args = sessionArgs(scope);
    if (!args) return null;
    const { data, error } = await admin.rpc("appointment_change_sms_consent", { ...args, p_action: "status" });
    if (error !== null || typeof data?.accepting !== "boolean" ||
        (data.withdrawal !== null && !validDigest(data.withdrawal))) return null;
    return { accepting: data.accepting as boolean, withdrawal: data.withdrawal as string | null };
  } catch {
    return null;
  }
}

export async function withdrawAppointmentChangeConsent(
  admin: SupabaseClient, scope: Session, revision: string,
): Promise<boolean> {
  try {
    const args = sessionArgs(scope);
    if (!args || !validDigest(revision)) return false;
    const { data, error } = await admin.rpc("appointment_change_sms_consent", {
      ...args, p_action: "withdraw", p_revision: revision,
    });
    return error === null && data === true;
  } catch {
    return false;
  }
}

export async function shouldSendRescheduleConfirmation(
  admin: SupabaseClient, studioId: string, appointmentId: string,
): Promise<boolean> {
  if (!isLedgerMessageId(studioId) || !isLedgerMessageId(appointmentId)) return false;
  try {
    const { data, error } = await admin.rpc("appointment_change_sms_legacy_confirmation", {
      p_studio_id: studioId, p_appointment_id: appointmentId,
    });
    // Constraint: during schema cache lag the 0049 trigger still refuses a routed successor.
    if (data === null && smsStackObjectAbsent(error, "appointment_change_sms_legacy_confirmation")) return true;
    if (error === null && typeof data === "boolean") return data;
  } catch {
  }
  console.error(JSON.stringify({ event: "sms_reschedule_confirmation_check_failed", timestamp: new Date().toISOString() }));
  return false;
}
