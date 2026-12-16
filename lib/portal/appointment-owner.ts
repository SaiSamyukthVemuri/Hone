import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { verifyCancellationToken } from "@/lib/booking/tokens";
import { hashAppointmentToken } from "@/lib/booking/appointment-token";
import type { PortalOwner } from "./return-link";

export type PortalOwnerWithStudio = PortalOwner & { studioName: string | null };

type OwnerRow = {
  studio_id: string;
  client_id: string;
  studio: { slug: string | null; name: string | null } | Array<{ slug: string | null; name: string | null }> | null;
};

export async function portalOwnerFromAppointmentToken(token: string): Promise<PortalOwnerWithStudio | null> {
  if (!token || token.length > 2048) return null;
  const admin = createAdminClient();
  const { data: byColumn, error } = await admin
    .from("appointments")
    .select("id")
    .eq("cancellation_token_hash", hashAppointmentToken(token))
    .maybeSingle();
  if (error) throw new Error("portal_owner_lookup_failed");
  const verified = byColumn ? null : verifyCancellationToken(token);
  const appointmentId = byColumn?.id ?? (verified?.ok ? verified.appointment_id : null);
  if (!appointmentId) return null;

  const { data, error: ownerError } = await admin
    .from("appointments")
    .select("studio_id, client_id, studio:studios(slug, name)")
    .eq("id", appointmentId)
    .maybeSingle<OwnerRow>();
  if (ownerError) throw new Error("portal_owner_lookup_failed");
  if (!data) return null;
  const studio = Array.isArray(data.studio) ? (data.studio[0] ?? null) : data.studio;
  return {
    studioId: data.studio_id,
    clientId: data.client_id,
    studioSlug: studio?.slug ?? null,
    studioName: studio?.name ?? null,
  };
}
