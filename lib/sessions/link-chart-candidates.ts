import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, formatTimeForStudio, todayInTz, utcInstantFromLocal, type TimeFormat } from "@/lib/booking/tz";
import type { LinkableVisit } from "@/lib/sessions/link-chart-to-visit";

const OFFER_LIMIT = 5;
const PAGE_SIZE = 20;
const MAX_PAGES = 10;

// Constraint: 0516 decides; this offers only visits it would accept, and a failed read offers none.
export async function loadTodaysLinkableVisits(
  supabase: SupabaseClient,
  args: { studioId: string; clientId: string; practitionerId: string; timezone: string; timeFormat: TimeFormat; now?: Date },
): Promise<LinkableVisit[]> {
  const today = args.now ? new Intl.DateTimeFormat("en-CA", { timeZone: args.timezone }).format(args.now) : todayInTz(args.timezone);
  const from = utcInstantFromLocal(today, "00:00", args.timezone).toISOString();
  const to = utcInstantFromLocal(addDays(today, 1), "00:00", args.timezone).toISOString();
  const found: LinkableVisit[] = [];
  for (let page = 0; page < MAX_PAGES && found.length < OFFER_LIMIT; page++) {
    const { data: visits, error } = await supabase
      .from("appointments")
      .select("id, starts_at, practitioner_id")
      .eq("studio_id", args.studioId)
      .eq("client_id", args.clientId)
      .in("status", ["confirmed", "completed"])
      .gte("starts_at", from)
      .lt("starts_at", to)
      .order("starts_at", { ascending: true })
      .order("id", { ascending: true })
      .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
    if (error || !Array.isArray(visits)) return [];
    const own = visits.filter(
      (v) => typeof v.id === "string" && typeof v.starts_at === "string" && (v.practitioner_id == null || v.practitioner_id === args.practitionerId),
    );
    if (own.length > 0) {
      const { data: charted, error: chartErr } = await supabase
        .from("sessions")
        .select("appointment_id")
        .eq("studio_id", args.studioId)
        .in("appointment_id", own.map((v) => v.id))
        .is("deleted_at", null);
      if (chartErr || !Array.isArray(charted)) return [];
      const taken = new Set(charted.map((r) => r.appointment_id));
      for (const v of own) {
        if (!taken.has(v.id)) found.push({ id: v.id as string, timeLabel: formatTimeForStudio(new Date(v.starts_at as string), args.timezone, args.timeFormat) });
      }
    }
    if (visits.length < PAGE_SIZE) break;
  }
  return found.slice(0, OFFER_LIMIT);
}
