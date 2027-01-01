import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReservationRow } from "@/lib/booking/slots";
import { dbErrorCode } from "@/lib/logging/error-class";

export const BOOKING_HOLD_SOURCE_KIND = "booking_hold";

export type BookingHold = {
  id: string;
  studioId: string;
  clientId: string;
  serviceId: string;
  practitionerId: string | null;
  startsAt: string;
  endsAt: string;
  expiresAt: string;
};

type HoldRow = {
  id: string;
  studio_id: string;
  client_id: string;
  service_id: string;
  practitioner_id: string | null;
  starts_at: string;
  ends_at: string;
  expires_at: string;
};

const toHold = (r: HoldRow): BookingHold => ({
  id: r.id,
  studioId: r.studio_id,
  clientId: r.client_id,
  serviceId: r.service_id,
  practitionerId: r.practitioner_id,
  startsAt: r.starts_at,
  endsAt: r.ends_at,
  expiresAt: r.expires_at,
});

export async function loadOpenHold(
  admin: SupabaseClient,
  input: { studioId: string; clientId: string; holdId: string },
): Promise<{ ok: true; hold: BookingHold | null } | { ok: false }> {
  const { data, error } = await admin
    .from("public_booking_holds")
    .select("id, studio_id, client_id, service_id, practitioner_id, starts_at, ends_at, expires_at")
    .eq("id", input.holdId)
    .eq("studio_id", input.studioId)
    .eq("client_id", input.clientId)
    .is("released_at", null)
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) {
    console.error(JSON.stringify({ event: "booking_hold_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return { ok: false };
  }
  return { ok: true, hold: data ? toHold(data as HoldRow) : null };
}

export async function loadAnyOpenHold(
  admin: SupabaseClient,
  input: { studioId: string; clientId: string },
): Promise<{ holdId: string; slug: string } | null> {
  const [{ data, error }, { data: studio, error: studioError }] = await Promise.all([
    admin
      .from("public_booking_holds")
      .select("id")
      .eq("studio_id", input.studioId)
      .eq("client_id", input.clientId)
      .is("released_at", null)
      .is("consumed_at", null)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle(),
    admin.from("studios").select("slug, booking_steps_v6_enabled").eq("id", input.studioId).maybeSingle(),
  ]);
  if (error || studioError) {
    console.error(JSON.stringify({ event: "booking_open_hold_read_failed", code: dbErrorCode(error ?? studioError), timestamp: new Date().toISOString() }));
    return null;
  }
  if (!data || !studio || studio.booking_steps_v6_enabled !== true || typeof studio.slug !== "string") return null;
  return { holdId: data.id as string, slug: studio.slug };
}

// Constraint: the viewer's own hold is excluded, and other holds carry the studio buffer like an appointment.
export async function otherClientsHoldReservations(
  admin: SupabaseClient,
  input: {
    studioId: string;
    viewerClientId: string;
    fromIso: string;
    toIso: string;
    bufferMinutes: number;
    practitionerId?: string | null;
  },
): Promise<{ ok: true; rows: ReservationRow[] } | { ok: false }> {
  const { data, error } = await admin
    .from("public_booking_holds")
    .select("id, starts_at, ends_at, practitioner_id")
    .eq("studio_id", input.studioId)
    .neq("client_id", input.viewerClientId)
    .is("released_at", null)
    .is("consumed_at", null)
    .gt("expires_at", new Date().toISOString())
    .lt("starts_at", input.toIso)
    .gt("ends_at", input.fromIso);
  if (error) {
    console.error(JSON.stringify({ event: "booking_hold_busy_read_failed", code: dbErrorCode(error), timestamp: new Date().toISOString() }));
    return { ok: false };
  }
  const owner = input.practitionerId ?? null;
  // Constraint: as in create_public_booking_hold, a named practitioner's hold blocks only them.
  const blocking = (data ?? []).filter((r) => owner === null || r.practitioner_id == null || r.practitioner_id === owner);
  return {
    ok: true,
    rows: blocking.map((r) => ({
      starts_at: r.starts_at as string,
      ends_at: new Date(Date.parse(r.ends_at as string) + Math.max(0, input.bufferMinutes) * 60_000).toISOString(),
      source_kind: BOOKING_HOLD_SOURCE_KIND,
      source_id: r.id as string,
    })),
  };
}
