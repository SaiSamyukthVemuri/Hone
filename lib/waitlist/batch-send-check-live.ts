import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { fetchPublicSlotsForDates } from "@/lib/booking/public-slot-range";
import type { OpeningIo } from "@/lib/waitlist/batch-send-check";

export function liveOpeningIo(): OpeningIo {
  return {
    now: () => new Date(),
    studio: async (studioId) => {
      const { data, error } = await createAdminClient().from("studios").select("slug, timezone, buffer_minutes").eq("id", studioId).maybeSingle();
      if (error || !data) return null;
      const row = data as { slug?: unknown; timezone?: unknown; buffer_minutes?: unknown };
      if (typeof row.slug !== "string" || typeof row.timezone !== "string") return null;
      return { slug: row.slug, timezone: row.timezone, bufferMinutes: Number(row.buffer_minutes ?? 0) };
    },
    slots: async ({ slug, serviceId, dates }) => {
      const range = await fetchPublicSlotsForDates({ slug, serviceId, dates });
      if (!range.ok) return { ok: false, noOpenDays: range.reason === "no_open_days" };
      return { ok: true, slots: range.slots, scanned: range.scanned };
    },
  };
}
