import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, formatTimeForStudio, localDateString, utcInstantFromLocal, type TimeFormat } from "@/lib/booking/tz";
import type { Modality } from "@/lib/types/database";
import type { LinkableVisit } from "@/lib/sessions/link-chart-to-visit";

const OFFER_LIMIT = 5;
const PAGE_SIZE = 20;
const MAX_PAGES = 10;

type Args = {
  studioId: string;
  clientId: string;
  practitionerId: string;
  chartStartedAt: string;
  onlyModality?: Modality | null;
  timezone: string;
  timeFormat: TimeFormat;
  now?: Date;
};

// Constraint: 0516 decides; this offers only visits it would accept, and null means a read failed.
export async function loadLinkableVisits(supabase: SupabaseClient, args: Args): Promise<LinkableVisit[] | null> {
  const today = localDateString(args.now ?? new Date(), args.timezone);
  const chartDay = localDateString(new Date(args.chartStartedAt), args.timezone);
  const found: LinkableVisit[] = [];
  for (const day of new Set([chartDay, today])) {
    const visits = await linkableVisitsOn(supabase, args, day, day === today ? null : longDate(args.chartStartedAt, args.timezone), OFFER_LIMIT - found.length);
    if (!visits) return null;
    found.push(...visits);
  }
  return found;
}

const longDate = (iso: string, timezone: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: timezone, month: "short", day: "numeric", year: "numeric" }).format(new Date(iso));

async function linkableVisitsOn(supabase: SupabaseClient, args: Args, day: string, dateLabel: string | null, limit: number): Promise<LinkableVisit[] | null> {
  const from = utcInstantFromLocal(day, "00:00", args.timezone).toISOString();
  const to = utcInstantFromLocal(addDays(day, 1), "00:00", args.timezone).toISOString();
  const found: LinkableVisit[] = [];
  for (let page = 0; page < MAX_PAGES && found.length < limit; page++) {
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
    if (error || !Array.isArray(visits)) return null;
    const own = visits.filter(
      (v) => typeof v.id === "string" && typeof v.starts_at === "string" && (v.practitioner_id == null || v.practitioner_id === args.practitionerId),
    );
    if (own.length > 0) {
      const { data: charted, error: chartErr } = await supabase
        .from("sessions")
        .select("appointment_id, modality")
        .eq("studio_id", args.studioId)
        .in("appointment_id", own.map((v) => v.id))
        .is("deleted_at", null);
      if (chartErr || !Array.isArray(charted)) return null;
      const taken = new Set(charted.filter((r) => !args.onlyModality || r.modality === args.onlyModality).map((r) => r.appointment_id));
      for (const v of own) {
        if (taken.has(v.id)) continue;
        const timeLabel = formatTimeForStudio(new Date(v.starts_at as string), args.timezone, args.timeFormat);
        found.push(dateLabel ? { id: v.id as string, timeLabel, dateLabel } : { id: v.id as string, timeLabel });
      }
    }
    if (visits.length < PAGE_SIZE) break;
  }
  return found.slice(0, limit);
}
