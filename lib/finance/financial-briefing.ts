import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays, localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import {
  resolvePeriodRange,
  type ReportingPeriod,
} from "@/lib/booking/reporting-period";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import {
  summarizeCalendar,
  unreadableCalendar,
  type CalendarCensus,
  type CensusRow,
} from "./financial-briefing-model";

const API_PAGE_SIZE = 1_000;

export type FinancialBriefing = {
  readonly timezone: string;
  readonly period: ReportingPeriod;
  readonly startLocal: string;
  readonly endLocalInclusive: string;
  readonly endLocalExclusive: string;
  readonly label: string;
  readonly calendar: CalendarCensus;
};

export type FinancialsView =
  | { readonly access: "refused" }
  | { readonly access: "granted"; readonly briefing: FinancialBriefing };

export async function loadFinancialsView(
  practitioner: { readonly role: string },
  studio: Studio,
  period: ReportingPeriod,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<FinancialsView> {
  if (practitioner.role !== "owner") return { access: "refused" };

  const tz = studio.timezone;
  const now = new Date();
  const todayLocal = localDateString(now, tz);
  const range = resolvePeriodRange(todayLocal, period);

  const startUtc = utcInstantFromLocal(range.startLocal, "00:00", tz).toISOString();
  const endUtc = utcInstantFromLocal(range.endLocalExclusive, "00:00", tz).toISOString();

  const calendar = await readCalendar(
    supabaseClient ?? (await createClient()),
    studio.id,
    startUtc,
    endUtc,
    now,
  );

  return {
    access: "granted",
    briefing: {
      timezone: tz,
      period,
      startLocal: range.startLocal,
      endLocalInclusive: addDays(range.endLocalExclusive, -1),
      endLocalExclusive: range.endLocalExclusive,
      label: range.label,
      calendar,
    },
  };
}

async function readCalendar(
  supabase: SupabaseClient,
  studioId: string,
  startUtc: string,
  endUtc: string,
  referenceInstant: Date,
): Promise<CalendarCensus> {
  const { data, error, count } = await supabase
    .from("appointments")
    // `starts_at` joins `status` because STATUS ALONE CANNOT ANSWER "still to
    // happen" — see financial-briefing-model.ts. Nothing financial is added:
    // still one table, no price, no payment, no settlement column.
    .select("status, starts_at", { count: "exact" })
    .eq("studio_id", studioId)
    // Windowed on starts_at: the calendar's value belongs to when the work was
    // scheduled. created_at is when the row was written, which straddles local
    // midnight and would place a late booking in the wrong period.
    .gte("starts_at", startUtc)
    .lt("starts_at", endUtc)
    .order("id")
    .range(0, API_PAGE_SIZE - 1);

  if (error) return unreadableCalendar("unavailable");

  const rows = (data ?? []) as unknown as CensusRow[];
  if (typeof count !== "number" || rows.length !== count) {
    return unreadableCalendar("not_enumerable");
  }

  return summarizeCalendar(rows, referenceInstant);
}
