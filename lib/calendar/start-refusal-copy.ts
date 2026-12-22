import type { StartRefusal } from "@/lib/booking/slots";
import { formatClockLabel, formatTimeForStudio, localDateString, localWeekdayDate, utcInstantFromLocal, type TimeFormat } from "@/lib/booking/tz";

export type CheckRefusal = StartRefusal | { kind: "in_the_past" } | { kind: "bookings_paused" } | { kind: "service_not_offered" };
export type RefusalReason = { title: string; detail: string };

export type RefusalContext = {
  date: string;
  startMs: number;
  tz: string;
  timeFormat: TimeFormat;
  serviceName: string;
  durationMinutes: number;
  practitionerName: string;
  hoursAreShared: boolean;
};

const BUSY_WITH: Record<string, string> = {
  appointment: "another appointment",
  timed_block: "blocked time",
  recurring_break_occurrence: "a break",
  full_day_blockout: "a day off",
};
const capital = (words: string) => words[0]!.toUpperCase() + words.slice(1);

export function explainRefusal(refusal: CheckRefusal, ctx: RefusalContext): RefusalReason {
  const day = localWeekdayDate(utcInstantFromLocal(ctx.date, "12:00", ctx.tz), ctx.tz);
  const at = (ms: number) => {
    const instant = new Date(ms);
    const time = formatTimeForStudio(instant, ctx.tz, ctx.timeFormat);
    return localDateString(instant, ctx.tz) === ctx.date ? time : `${time} on ${localWeekdayDate(instant, ctx.tz)}`;
  };
  const visitEnd = ctx.startMs + ctx.durationMinutes * 60_000;
  const whose = ctx.hoursAreShared ? "The studio" : ctx.practitionerName;
  switch (refusal.kind) {
    case "in_the_past":
      return { title: "This time has passed", detail: "Choose a time later than now." };
    case "bookings_paused":
      return { title: "New bookings are paused", detail: "The studio is not taking new bookings right now." };
    case "service_not_offered":
      return { title: `${ctx.practitionerName} does not offer this service`, detail: `Choose someone who is set up for ${ctx.serviceName}.` };
    case "studio_closed":
      return { title: "The studio is closed", detail: `${day} is blocked off as a closed day.` };
    case "no_working_hours":
      return { title: ctx.hoursAreShared ? "The studio is not open" : `${ctx.practitionerName} is not working`, detail: `There are no working hours on ${day}.` };
    case "before_opening":
      return { title: "Before working hours", detail: `${whose} starts at ${formatClockLabel(refusal.openTime, ctx.timeFormat)} on ${day}.` };
    case "past_closing": {
      const close = formatClockLabel(refusal.closeTime, ctx.timeFormat);
      return ctx.startMs >= utcInstantFromLocal(ctx.date, refusal.closeTime, ctx.tz).getTime()
        ? { title: "After working hours", detail: `${whose} finishes at ${close} on ${day}.` }
        : { title: "Not enough time before closing", detail: `${ctx.serviceName} takes ${ctx.durationMinutes} min and would end at ${at(visitEnd)}. ${whose} finishes at ${close}.` };
    }
    case "busy": {
      const what = BUSY_WITH[refusal.sourceKind ?? ""] ?? "something already booked";
      if (refusal.cause === "clear_time_after") {
        return { title: `Too soon after ${what}`, detail: `It ends at ${at(refusal.end)} and time is kept clear until ${at(refusal.clearFrom)}.` };
      }
      if (refusal.cause === "clear_time_before") {
        return { title: `Too close to ${what}`, detail: `This visit would end at ${at(visitEnd)}. The time kept clear after it runs into ${what} at ${at(refusal.start)}.` };
      }
      return ctx.startMs < refusal.start
        ? { title: `Runs into ${what}`, detail: `${ctx.serviceName} takes ${ctx.durationMinutes} min and would end at ${at(visitEnd)}. ${capital(what)} starts at ${at(refusal.start)}.` }
        : { title: `${capital(what)} is here`, detail: `This time is taken from ${at(refusal.start)} to ${at(refusal.end)}.` };
    }
    case "short_gap_before_closing": {
      const gapMinutes = (refusal.closingStart - ctx.startMs) / 60_000;
      return { title: "Leaves a short gap before closing", detail: `This visit would end at ${at(visitEnd)}, ${gapMinutes} min before closing, which is too short for another ${ctx.durationMinutes} min visit. The start at ${at(refusal.closingStart)} is offered instead.` };
    }
    case "start_not_offered":
      return { title: "Not one of the start times offered", detail: `Nothing is booked here. Start times are offered every hour from ${formatClockLabel(refusal.openTime, ctx.timeFormat)}, next to anything booked, and at the end of the day.` };
  }
}

const OWNER_MAY_OVERRIDE = new Set<CheckRefusal["kind"]>(["no_working_hours", "before_opening", "past_closing", "short_gap_before_closing", "start_not_offered"]);

export function ownerMayOverride(refusals: ReadonlyArray<CheckRefusal>): boolean {
  return refusals.every((r) => OWNER_MAY_OVERRIDE.has(r.kind) || (r.kind === "busy" && r.cause !== "overlap"));
}
