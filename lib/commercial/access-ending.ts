import { addDays, localDateString } from "@/lib/booking/tz";
import { RECORDS_KEPT } from "@/lib/subscriptions/lock-message";
import type { StudioMessage } from "./agreement";
import { longDate } from "./statement";

export const ENDING_NOTICE_DAYS = 90;
const DAY = 86_400_000;

export type AccessEnding = { id: string; lastDay: string; endsAt: string; reason: string; messageId: string; createdByEmail: string };
export const ENDING_COLUMNS = "id, studio_id, last_day, ends_at, message_id, reason, created_by_email";
export const endingFromRow = (row: Record<string, unknown>): AccessEnding => ({
  id: String(row.id), lastDay: String(row.last_day), endsAt: String(row.ends_at), reason: String(row.reason),
  messageId: String(row.message_id), createdByEmail: String(row.created_by_email),
});

// Constraint: one day more than the notice, so an email that leaves late still gives 90 days.
export const earliestLastDay = (now: Date, timezone: string) => addDays(localDateString(now, timezone), ENDING_NOTICE_DAYS + 1);

export type EndingState = "sending" | "not_sent" | "too_late" | "announced" | "ended";

// Constraint: the same rule as hone_access_ending in the database.
export function endingState(ending: Pick<AccessEnding, "endsAt">, message: Pick<StudioMessage, "state" | "settledAt"> | null, now: number): EndingState {
  const ends = Date.parse(ending.endsAt);
  const inTime = (from: number) => from + ENDING_NOTICE_DAYS * DAY <= ends;
  if ((message?.state === "sent" || message?.state === "delivered") && message.settledAt) {
    if (!inTime(Date.parse(message.settledAt))) return "too_late";
    return now >= ends ? "ended" : "announced";
  }
  if (!inTime(now)) return "too_late";
  return message?.state === "pending" || message?.state === "sending" ? "sending" : "not_sent";
}

export function endingNotice(ending: { lastDay: string; endsAt: string }, now: number): string {
  const day = longDate(ending.lastDay);
  return now >= Date.parse(ending.endsAt)
    ? `New bookings and chart entries are paused, because your complimentary access ended on ${day}. ${RECORDS_KEPT}`
    : `Your complimentary access to Hone ends on ${day}.`;
}
