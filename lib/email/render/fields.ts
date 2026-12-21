import { localTimeString12h } from "@/lib/booking/tz";
import type { EmailData, FieldKey } from "./types";

function dateParts(d: Date, tz: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, ...options }).format(d);
}

export function timeZoneLabel(d: Date, tz: string): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" })
    .formatToParts(d)
    .find((p) => p.type === "timeZoneName");
  const label = part?.value ?? tz;
  const city = tz.includes("/") && !tz.startsWith("Etc/") ? tz.slice(tz.lastIndexOf("/") + 1).replace(/_/g, " ") : null;
  return city && /^(GMT|UTC)([+-]|$)/.test(label) ? `${city} time` : label;
}

export function longDate(d: Date, tz: string): string {
  return dateParts(d, tz, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

export function clockTime(d: Date, tz: string): string {
  return localTimeString12h(d, tz);
}

export function durationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = `${h} ${h === 1 ? "hour" : "hours"}`;
  return m === 0 ? hours : `${hours} ${m} minutes`;
}

export function cancellationDeadline(startsAt: Date, noticeHours: number): Date {
  return new Date(startsAt.getTime() - noticeHours * 3_600_000);
}

export function deadlineLabel(deadline: Date, tz: string): string {
  const day = dateParts(deadline, tz, { weekday: "long", month: "long", day: "numeric" });
  return `${day} at ${clockTime(deadline, tz)} ${timeZoneLabel(deadline, tz)}`;
}

export function noticePeriodLabel(hours: number): string {
  if (hours % 24 === 0) {
    const days = hours / 24;
    return days === 1 ? "24 hours" : `${days} days`;
  }
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

function present(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

export function resolveField(key: FieldKey, data: EmailData): string | null {
  const a = data.appointment;
  switch (key) {
    case "client.firstName":
      return present(data.client.firstName);
    case "client.fullName":
      return present(data.client.fullName) ?? present(data.client.firstName);
    case "appointment.date":
      return a ? longDate(a.startsAt, a.timeZone) : null;
    case "appointment.weekday":
      return a ? dateParts(a.startsAt, a.timeZone, { weekday: "long" }) : null;
    case "appointment.startTime":
      return a ? clockTime(a.startsAt, a.timeZone) : null;
    case "appointment.endTime":
      return a ? clockTime(a.endsAt, a.timeZone) : null;
    case "appointment.duration":
      return a ? durationLabel(a.durationMinutes) : null;
    case "appointment.timeZone":
      return a ? timeZoneLabel(a.startsAt, a.timeZone) : null;
    case "appointment.service":
      return a ? present(a.serviceName) : null;
    case "appointment.practitioner":
      return a ? present(a.practitionerName) : null;
    case "appointment.location":
    case "studio.address":
      return present(data.studio.address);
    case "studio.name":
      return present(data.studio.name);
    case "studio.phone":
      return present(data.studio.phone);
    case "studio.email":
      return present(data.studio.email);
    case "studio.website":
      return present(data.studio.website);
    case "policy.noticePeriod":
      return data.policy ? noticePeriodLabel(data.policy.noticeHours) : null;
    case "policy.deadline":
      return data.policy && a
        ? deadlineLabel(cancellationDeadline(a.startsAt, data.policy.noticeHours), a.timeZone)
        : null;
    case "policy.cancellationFee":
      return present(data.policy?.cancellationFee);
    case "policy.noShowFee":
      return present(data.policy?.noShowFee);
    case "refund.amount":
      return present(data.refund?.amountLabel);
    case "refund.originalAmount":
      return present(data.refund?.originalAmountLabel);
  }
}
