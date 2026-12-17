import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { fetchPublicSlotsForDates } from "@/lib/booking/public-slot-range";
import type { OpeningIo } from "@/lib/waitlist/batch-send-check";

export const SLOT_READ_FAILED = "Availability could not be read.";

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
      if (!range.ok) return { ok: false, kind: range.reason === "no_open_days" ? "no_open_days" : range.error === SLOT_READ_FAILED ? "unreadable" : "not_evaluable" };
      return { ok: true, slots: range.slots, scanned: range.scanned, skippedOutsideHorizon: range.skippedOutsideHorizon };
    },
  };
}
