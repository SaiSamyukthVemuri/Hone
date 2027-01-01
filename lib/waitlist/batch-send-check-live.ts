import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { fetchPublicSlotsForDates } from "@/lib/booking/public-slot-range";
import type { OpeningIo } from "@/lib/waitlist/batch-send-check";

// Constraint: only refusals the admit command repeats may pass; any other answer never sends.
export const DEFINITIVE_REFUSALS: readonly string[] = ["Service not found.", "This studio is not accepting bookings online."];

export function liveOpeningIo(): OpeningIo {
  return {
    now: () => new Date(),
    studio: async (studioId) => {
      const { data, error } = await createAdminClient().from("studios").select("slug, timezone, buffer_minutes").eq("id", studioId).maybeSingle();
      if (error || !data) return null;
      const row = data as { slug?: unknown; timezone?: unknown; buffer_minutes?: unknown };
      if (typeof row.timezone !== "string") return null;
      return { slug: typeof row.slug === "string" && row.slug !== "" ? row.slug : null, timezone: row.timezone, bufferMinutes: Number(row.buffer_minutes ?? 0) };
    },
    slots: async ({ slug, serviceId, dates }) => {
      const range = await fetchPublicSlotsForDates({ slug, serviceId, dates });
      if (!range.ok) return { ok: false, kind: range.reason === "no_open_days" ? "no_open_days" : DEFINITIVE_REFUSALS.includes(range.error) ? "not_evaluable" : "unreadable" };
      return { ok: true, slots: range.slots, scanned: range.scanned, skippedOutsideHorizon: range.skippedOutsideHorizon };
    },
  };
}
