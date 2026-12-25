import "server-only";
import { cache } from "react";
import { addDays } from "@/lib/booking/tz";
import { isMissingFunction } from "@/lib/auth/invitation-choices";
import { createClient } from "@/lib/supabase/server";
import { RECORDS_KEPT } from "@/lib/subscriptions/lock-message";
import { acceptanceListActive, billingRuntimeEnabled, checkoutAllowedFor, parsePlanKey } from "@/lib/subscriptions/plans";
import type { TeamSeats } from "@/lib/subscriptions/team-seats";
import { endingNotice } from "./access-ending";
import { longDate } from "./statement";

export type OwnerAgreement = { seats: TeamSeats; freeThrough: string | null; freeEndsAt: string | null; newWorkStopsAt: string | null };

export const readOwnerAgreement = cache(async (studioId: string): Promise<OwnerAgreement | null> => {
  const { data, error } = await (await createClient()).rpc("my_hone_agreement", { p_studio: studioId });
  if (error && isMissingFunction(error)) return null;
  if (error) throw new Error("Could not load the studio's agreement.");
  const row = data as Record<string, unknown> | null;
  const plan = parsePlanKey(row?.plan);
  if (!row || !plan) return null;
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    seats: {
      plan, practitioner_limit: Number(row.practitioner_limit), practitioner_used: Number(row.practitioner_used),
      receptionist_limit: Number(row.receptionist_limit), receptionist_used: Number(row.receptionist_used),
    },
    freeThrough: text(row.free_through), freeEndsAt: text(row.free_ends_at), newWorkStopsAt: text(row.new_work_stops_at),
  };
});

export type OwnerAccessEnding = { lastDay: string; endsAt: string };
export const readAccessEnding = cache(async (studioId: string): Promise<OwnerAccessEnding | null> => {
  const { data, error } = await (await createClient()).rpc("my_access_ending", { p_studio: studioId });
  if (error && isMissingFunction(error)) return null;
  if (error) throw new Error("Could not load the end of complimentary access.");
  const row = data as { last_day?: unknown; ends_at?: unknown } | null;
  return typeof row?.last_day === "string" && typeof row.ends_at === "string" ? { lastDay: row.last_day, endsAt: row.ends_at } : null;
});

const DAY = 86_400_000;
const NOTICE_DAYS = 14;

export function freeTimeNotice(agreement: Pick<OwnerAgreement, "freeThrough" | "freeEndsAt" | "newWorkStopsAt">, now: number): string | null {
  const { freeThrough, freeEndsAt, newWorkStopsAt } = agreement;
  if (!freeThrough && newWorkStopsAt) {
    return now >= Date.parse(newWorkStopsAt)
      ? `New bookings and chart entries are paused until you pay for your Hone plan. ${RECORDS_KEPT}`
      : "You accepted a Hone plan and have not paid for it yet. New bookings and chart entries pause 7 days after you accepted.";
  }
  if (!freeThrough || !freeEndsAt || !newWorkStopsAt) return null;
  const ends = Date.parse(freeEndsAt), stops = Date.parse(newWorkStopsAt);
  if (now >= stops) return `New bookings and chart entries are paused, because your free time ended on ${longDate(freeThrough)}. ${RECORDS_KEPT}`;
  if (now >= ends) return `Your free time ended on ${longDate(freeThrough)}. New bookings and chart entries stay open through ${longDate(addDays(freeThrough, Math.round((stops - ends) / DAY)))}.`;
  if (now >= ends - NOTICE_DAYS * DAY) return `Your studio is free through ${longDate(freeThrough)}.`;
  return null;
}

export const readFreeAccessNotice = cache(async (studioId: string): Promise<string | null> => {
  const [agreement, ending] = await Promise.all([readOwnerAgreement(studioId).catch(() => null), readAccessEnding(studioId).catch(() => null)]);
  if (ending) return endingNotice(ending, Date.now());
  return agreement ? freeTimeNotice(agreement, Date.now()) : null;
});

export const ownerCanChoosePlan = cache(async (): Promise<boolean> => {
  if (!billingRuntimeEnabled(process.env)) return false;
  if (checkoutAllowedFor(process.env, null)) return true;
  if (!acceptanceListActive(process.env)) return false;
  const { data } = await (await createClient()).auth.getUser();
  return checkoutAllowedFor(process.env, data.user?.email);
});
