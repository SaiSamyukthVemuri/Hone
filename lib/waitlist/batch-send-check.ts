import { addDays, localDateString } from "@/lib/booking/tz";
import { consultationsThatFit, type FitSlot } from "@/lib/waitlist/consultation-capacity";
import type { ClaimedItem } from "@/lib/waitlist/over-invite-port";

export type OpeningVerdict = "sendable" | "opening_expired" | "opening_filled" | "read_failed";

export type OpeningIo = {
  now: () => Date;
  studio: (studioId: string) => Promise<{ slug: string | null; timezone: string; bufferMinutes: number } | null>;
  slots: (input: { slug: string; serviceId: string; dates: string[] }) => Promise<SlotRead>;
};

export type SlotRead =
  | { ok: true; slots: FitSlot[]; scanned: string[]; skippedOutsideHorizon: string[] }
  | { ok: false; kind: "no_open_days" | "not_evaluable" | "unreadable" };

export const OPENING_CHECK_BUDGET_MS = 5_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_WINDOW_DAYS = 366;
const LAST_ZONE_ON_EARTH = "Etc/GMT+12";
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

export function remainingWindowDates(startDate: string, endDate: string, allowedWeekdays: readonly number[] | null, today: string): string[] {
  const out: string[] = [];
  let d = startDate > today ? startDate : today;
  for (let i = 0; d <= endDate && i < MAX_WINDOW_DAYS; i += 1, d = addDays(d, 1)) {
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (allowedWeekdays === null || allowedWeekdays.length === 0 || allowedWeekdays.includes(dow)) out.push(d);
  }
  return out;
}

// Constraint: background sends re-check the opening; the confirm-time round keeps 0363's rule.
export async function checkOpening(item: ClaimedItem, mode: "scoped" | "background", io: OpeningIo, budgetMs: number = OPENING_CHECK_BUDGET_MS): Promise<OpeningVerdict> {
  if (mode !== "background") return "sendable";
  if (!DATE.test(item.startDate) || !DATE.test(item.endDate)) return "read_failed";
  // Constraint: over in every time zone, so an item whose reads always fail still ends.
  if (item.endDate < localDateString(io.now(), LAST_ZONE_ON_EARTH)) return "opening_expired";
  let timer: ReturnType<typeof realSetTimeout> | undefined;
  const timeout = new Promise<OpeningVerdict>((resolve) => {
    timer = realSetTimeout(() => resolve("read_failed"), budgetMs);
  });
  try {
    return await Promise.race([decide(item, io), timeout]);
  } catch {
    return "read_failed";
  } finally {
    realClearTimeout(timer);
  }
}

async function decide(item: ClaimedItem, io: OpeningIo): Promise<OpeningVerdict> {
  const studio = await io.studio(item.studioId);
  if (!studio || !studio.timezone) return "read_failed";
  const today = localDateString(io.now(), studio.timezone);
  const dates = remainingWindowDates(item.startDate, item.endDate, item.allowedWeekdays, today);
  if (dates.length === 0) return "opening_expired";
  if (!studio.slug) return "sendable";
  const range = await io.slots({ slug: studio.slug, serviceId: item.serviceId, dates });
  if (!range.ok) return range.kind === "no_open_days" ? "opening_filled" : range.kind === "unreadable" ? "read_failed" : "sendable";
  if (range.scanned.length === 0 || range.skippedOutsideHorizon.length > 0) return "sendable";
  return consultationsThatFit(range.slots, studio.bufferMinutes) >= 1 ? "sendable" : "opening_filled";
}
