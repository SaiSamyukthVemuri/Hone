import { formatLocalDateLabel } from "@/lib/booking/tz";
import { daysBetween, type LocalDate } from "@/lib/business-analytics/period";
import { DEFAULT_BEYOND_USUAL_FACTOR } from "@/lib/business-analytics/visit-metrics";
import type { ContactAnswer, FollowUpRow, LaterChoice } from "./follow-up-model";

export const REASON_LABEL: Record<FollowUpRow["reason"], string> = {
  overdue: "Overdue",
  no_next_visit: "Seen, not rebooked",
  cancelled: "Cancelled, not rebooked",
  consultation: "Consultation, no treatment",
  paused: "Paused",
  finished: "Finished",
};

export const LATER_LABEL: Record<LaterChoice, string> = { two_weeks: "2 weeks", one_month: "1 month", three_months: "3 months" };

const CONTACT_LINE: Record<ContactAnswer, string> = {
  yes: " They said it is OK to contact them about it.",
  no: " They did not say it is OK to contact them about it.",
  unknown: " Hone could not find out if it is OK to contact them about it.",
};

const EARLIER_CONTACT_LINE: Record<ContactAnswer, string> = {
  yes: " and said it is OK to contact them about it.",
  no: " and did not say it is OK to contact them about it.",
  unknown: ". Hone could not find out if it is OK to contact them about it.",
};

function contactLine(row: FollowUpRow): string {
  if (row.contact === null) return "";
  if (row.contactVisitDate === null || row.contactVisitDate === row.cancelledVisitDate) return CONTACT_LINE[row.contact];
  return ` They cancelled their visit on ${formatLocalDateLabel(row.contactVisitDate)}${EARLIER_CONTACT_LINE[row.contact]}`;
}

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

export function reasonLine(row: FollowUpRow, todayLocal: LocalDate): string {
  const last = row.lastVisitDate;
  const lastLine = last === null ? "No finished visit yet." : `Last visit ${formatLocalDateLabel(last)}.`;
  const open = row.openVisitDate === null ? "" : ` The visit on ${formatLocalDateLabel(row.openVisitDate)} is not finished in Hone.`;
  const missed = row.missedVisitDate === null ? "" : ` The visit on ${formatLocalDateLabel(row.missedVisitDate)} was missed.`;
  switch (row.reason) {
    case "overdue":
      return `Last visit ${days(daysBetween(last!, todayLocal))} ago. Usually every ${days(Math.max(1, Math.round(row.usualGapDays!)))}.${missed}`;
    case "cancelled":
      return `Visit on ${formatLocalDateLabel(row.cancelledVisitDate!)} was cancelled.${contactLine(row)} ${lastLine}${open}${missed}`;
    case "consultation":
      return `Consultation on ${formatLocalDateLabel(last!)}. No treatment visit since.${missed}`;
    case "paused":
      return `Paused ${formatLocalDateLabel(row.eventDate!)}. ${row.nextVisitDate === null ? lastLine : `Next visit ${formatLocalDateLabel(row.nextVisitDate)}.`}`;
    case "finished":
      return `Treatment plan closed ${formatLocalDateLabel(row.eventDate!)}. ${lastLine}${missed}`;
    case "no_next_visit":
      return `${lastLine}${open}${missed}`;
  }
}

export const FOLLOW_UP_BASIS = [
  "A client is here when they have been seen, or have cancelled, and have no confirmed visit from today on.",
  `Overdue means the time since their last visit is more than ${DEFAULT_BEYOND_USUAL_FACTOR} times their own average gap between visits. It needs two finished visits.`,
  "Moving a visit to another time is not a cancellation. If a client cancels online, the line says whether they agreed to be contacted about it.",
  "Finished means every treatment plan is closed, with no visit since and no new booking cancelled since.",
  "Only visits recorded in Hone count. A missed visit alone does not put someone here.",
  "Clients with no next booking on the dashboard is a different count. It also includes paused, finished and hidden clients, and leaves out people who cancelled before their first visit.",
] as const;
