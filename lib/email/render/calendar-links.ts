function utcStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

export type CalendarEvent = { studioName: string; startsAt: Date; endsAt: Date; location: string | null };

export function calendarTitle(studioName: string): string {
  return `Appointment at ${studioName}`;
}

export function googleCalendarUrl(e: CalendarEvent): string {
  const q = new URLSearchParams({ action: "TEMPLATE", text: calendarTitle(e.studioName), dates: `${utcStamp(e.startsAt)}/${utcStamp(e.endsAt)}` });
  if (e.location) q.set("location", e.location);
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

export function outlookCalendarUrl(e: CalendarEvent): string {
  const q = new URLSearchParams({ path: "/calendar/action/compose", rru: "addevent", subject: calendarTitle(e.studioName), startdt: e.startsAt.toISOString(), enddt: e.endsAt.toISOString() });
  if (e.location) q.set("location", e.location);
  return `https://outlook.live.com/calendar/0/deeplink/compose?${q.toString()}`;
}
