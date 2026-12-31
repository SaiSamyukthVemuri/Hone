import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PortalSession } from "@/lib/portal/session";
import {
  readAppointmentChangeOffer, readAppointmentChangeStatus, type AppointmentChangeOffer,
} from "./appointment-change";
import { isSupportedSmsDestination, normalizePhoneForSms } from "./phone";

export type AppointmentChangePanel = {
  optIn: { offer: AppointmentChangeOffer; lastFour: string } | null;
  withdrawal: string | null;
};

export function appointmentChangeSession({ studioId, clientId, id }: PortalSession) {
  return { studioId, clientId, sessionId: id };
}

export async function appointmentChangeContact(admin: SupabaseClient, session: PortalSession) {
  const { data, error } = await admin.from("clients").select("phone")
    .eq("studio_id", session.studioId).eq("id", session.clientId).is("archived_at", null).maybeSingle();
  if (error !== null || !data) return null;
  const phone = normalizePhoneForSms(data.phone);
  return phone && isSupportedSmsDestination(phone) ? { ...appointmentChangeSession(session), phone } : null;
}

export async function readAppointmentChangePanel(
  admin: SupabaseClient, session: PortalSession,
): Promise<AppointmentChangePanel | null> {
  const state = await readAppointmentChangeStatus(admin, appointmentChangeSession(session));
  if (!state) return null;
  const { withdrawal } = state;
  if (state.accepting) {
    const scope = await appointmentChangeContact(admin, session).catch(() => null);
    if (scope) {
      const offer = await readAppointmentChangeOffer(admin, scope);
      if (offer && !offer.enabled) return { optIn: { offer, lastFour: scope.phone.slice(-4) }, withdrawal };
    }
  }
  return withdrawal ? { withdrawal, optIn: null } : null;
}
