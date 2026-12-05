"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { localDateString } from "@/lib/booking/tz";
import { monthGridDates, monthYearLabel } from "@/lib/booking/month-grid";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import type { DeskBookingOptions } from "@/lib/desk/booking";
import type { DeskScheduleRow } from "@/lib/desk/read";
import { formatStudioTime } from "@/lib/desk/time";
import { DeskBooking } from "./DeskBooking";
import { findDeskOpeningsAction } from "./booking-actions";
import { DeskTimeGrid, gridStartsKey, type GridStarts } from "./DeskTimeGrid";
import { DeskVisitDetails } from "./DeskVisitDetails";
import { deskDays, deskDateLabel, deskHref, deskRoster, shiftDeskDate, UNASSIGNED, type DeskView, type DeskPerson, deskBookedTime, deskCardTint } from "./desk-period";

const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const fullDate = (date: string) => deskDateLabel(date, { dateStyle: "full" });
const shortDate = (date: string) => deskDateLabel(date, { month: "short", day: "numeric" });
const visitCount = (n: number) => `${n} ${n === 1 ? "visit" : "visits"}`;
const navStyle = "inline-flex min-h-11 items-center justify-center rounded-md border border-line px-3 text-sm hover:bg-surface-sunken aria-[current=page]:bg-fg aria-[current=page]:text-surface";

function Swatch({ person }: { person: DeskPerson }) {
  // A colour the desk has not been told draws nothing, never a guessed (near-black fallback) one.
  if (person.color === undefined) return null;
  const color = resolvePractitionerColor(person.color);
  return <span aria-hidden="true" data-practitioner-color={color.token} className={`inline-block h-2 w-2 shrink-0 rounded-full ${color.bg}`} />;
}

type CalendarProps = {
  studioId: string; today: string; nowIso: string; date: string; view: DeskView; timezone: string;
  rows: DeskScheduleRow[]; booking: DeskBookingOptions | null;
};
export function DeskCalendar(props: CalendarProps) {
  // Hidden IDs persist across date and view navigation within this studio. A newly added practitioner starts visible.
  const [hidden, setHidden] = useState<string[]>([]);
  // NOT keyed by period. A view or date change can commit LATE (a slow response lands after the receptionist has already opened "Find an opening" and
  // started typing); a key on the period would remount the subtree at that moment and wipe the open panel and everything typed into it. Per-period
  // state is derived from the period below instead, so only the calendar content changes when the new period arrives.
  return <CalendarPeriod {...props} hidden={hidden} setHidden={setHidden} />;
}

function CalendarPeriod({ studioId, today, nowIso, date, view, timezone, rows, booking, hidden, setHidden }: CalendarProps & {
  hidden: string[]; setHidden: (ids: string[]) => void;
}) {
  const router = useRouter();
  // The selected day and the "Booked for" notice belong to ONE period: they read as the period's own date (and nothing) when the period changes,
  // without remounting, so the booking panel and its input outlive the change.
  const period = date + view;
  const [dayChoice, setDayChoice] = useState({ period, date });
  const [booked, setBooked] = useState({ period, date: "" });
  // A pick and a notice are discarded the moment the period changes, so leaving a period and coming BACK to it starts from its default day with no
  // old "Booked for" notice (as a remount did). This resets state in render, it does not remount, so an open booking panel is untouched.
  const [seenPeriod, setSeenPeriod] = useState(period);
  if (seenPeriod !== period) {
    setSeenPeriod(period);
    setDayChoice({ period, date });
    setBooked({ period, date: "" });
  }
  const selectedDate = dayChoice.period === period ? dayChoice.date : date;
  const bookedDate = booked.period === period ? booked.date : "";
  // Bumped only when the receptionist picks a different day: that resets the booking panel (as before), a navigation must not.
  const [dayEpoch, setDayEpoch] = useState(0);
  function setDate(day: string) {
    if (day !== selectedDate) setDayEpoch(n => n + 1);
    setDayChoice({ period, date: day });
  }
  const [visitId, setVisit] = useState<string | null>(null);
  const [bookingStart, setBookingStart] = useState<{ p: string; time: string; duration?: number; sequence: number } | null>(null);
  const [bookingNotice, setBookingNotice] = useState("");
  const [weekGrid, setWeekGrid] = useState(false);
  const [calendarsOpen, setCalendarsOpen] = useState(true);
  const agenda = useRef<HTMLElement>(null);
  const selectedCell = useRef<HTMLButtonElement>(null);
  const days = deskDays(date, view);
  const roster = deskRoster(booking?.practitioners ?? [], rows);
  const people = roster.filter(p => !hidden.includes(p.id));
  const personById = new Map(people.map(person => [person.id, person]));
  const bookableIds = (booking?.practitioners ?? []).filter(p => !hidden.includes(p.id)).map(p => p.id);
  // The time grid offers only the server's candidate starts, read ONCE per (view, dates, practitioners, default service): Day reads its day, the
  // Week time grid its seven. Days already past need no read. A response for a key the view has left is dropped. A booking made here, or any
  // change to the schedule shown, reads again: the starts next to a booking change with it (a 9:00-9:30 visit makes 9:30 a start).
  const gridDates = (view === "day" ? [date] : view === "week" && weekGrid ? days : []).filter(day => day >= today);
  const defaultService = booking?.services[0]?.id ?? null;
  const [bookedEpoch, setBookedEpoch] = useState(0);
  const schedule = rows.map(r => `${r.appointmentId}@${r.startsAt}-${r.endsAt}:${r.status}`).sort().join(",");
  const readKey = gridDates.length && bookableIds.length ? JSON.stringify([view, gridDates, bookableIds, defaultService, bookedEpoch, schedule]) : "";
  const [gridRead, setGridRead] = useState<{ key: string; value: GridStarts } | null>(null);
  useEffect(() => {
    if (!readKey) return;
    const [, dates, practitionerIds, serviceId] = JSON.parse(readKey) as [DeskView, string[], string[], string | null, number, string];
    if (!serviceId) return;
    let live = true;
    const failed: GridStarts = { status: "failed", starts: {} };
    findDeskOpeningsAction({ studioId, serviceId, practitionerIds, fromDate: dates[0], toDate: dates[dates.length - 1], earliest: "00:00", latestEnd: null })
      .then(result => {
        if (!live) return;
        if (!result.ok) { setGridRead({ key: readKey, value: failed }); return; }
        const starts: Record<string, number[]> = {};
        for (const opening of result.openings) {
          const [h, m] = opening.localTime.split(":").map(Number);
          (starts[gridStartsKey(opening.date, opening.practitionerId)] ??= []).push(h * 60 + m);
        }
        setGridRead({ key: readKey, value: { status: result.limited ? "limited" : "ready", starts } });
      }, () => { if (live) setGridRead({ key: readKey, value: failed }); });
    return () => { live = false; };
  }, [readKey, studioId]);
  const gridOpenings: GridStarts = !readKey ? { status: "ready", starts: {} }
    : !defaultService ? { status: "failed", starts: {} }
      : gridRead?.key === readKey ? gridRead.value : { status: "loading", starts: {} };
  const visible = rows.filter(r => r.status !== "cancelled" && !hidden.includes(r.practitionerId ?? UNASSIGNED));
  const bookedTime = deskBookedTime(visible);
  const bookedLabel = `${Math.floor(bookedTime.minutes / 60)} h ${bookedTime.minutes % 60} min · ${bookedTime.count} ${bookedTime.count === 1 ? "appointment" : "appointments"}`;
  const byDate = new Map<string, DeskScheduleRow[]>();
  for (const row of visible) {
    // Include a visit that runs through local midnight in each day it occupies.
    const from = localDateString(new Date(row.startsAt), timezone);
    const through = localDateString(new Date(Date.parse(row.endsAt) - 1), timezone);
    for (const d of days) if (d >= from && d <= through) {
      const entries = byDate.get(d);
      if (entries) entries.push(row); else byDate.set(d, [row]);
    }
  }
  const picked = byDate.get(selectedDate) ?? [];
  const selectedVisit = visible.find(r => r.appointmentId === visitId);
  const label = view === "month" ? monthYearLabel(date) : view === "week" ? `${shortDate(days[0])} – ${shortDate(days[6])}, ${days[6].slice(0, 4)}` : fullDate(date);
  function chooseDate(day: string) {
    setDate(day); setBookingStart(null);
    if (view === "month" && window.matchMedia("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => { agenda.current?.focus({ preventScroll: true }); agenda.current?.scrollIntoView({ block: "start" }); });
    }
  }
  function beginBooking(p = "", time = "", duration?: number) {
    setBookingNotice("");
    setBookingStart(old => ({ p, time, duration, sequence: (old?.sequence ?? 0) + 1 }));
  }
  function onBooked(day: string) {
    setBookedEpoch(n => n + 1);
    if (days.includes(day) && selectedDate !== day) {
      setBookingStart(null);
      setBooked({ period, date: day });
      setDate(day);
    }
    if (!days.includes(day) || (view === "month" && day.slice(0, 7) !== date.slice(0, 7))) router.push(deskHref(day, view));
  }
  function visitButton(row: DeskScheduleRow) {
    const person = personById.get(row.practitionerId ?? UNASSIGNED);
    const description = `${formatStudioTime(row.startsAt, timezone)}–${formatStudioTime(row.endsAt, timezone)} · ${row.clientName} · ${row.serviceName} · ${row.practitionerName}`;
    const color = resolvePractitionerColor(row.practitionerColor ?? person?.color);
    return <button key={row.appointmentId} type="button" aria-label={description} title={description} onClick={() => setVisit(row.appointmentId)}
      className={`relative block min-h-11 w-full overflow-hidden rounded-md border border-line ${deskCardTint(color.token)} py-2.5 pl-3 pr-2 text-left text-xs hover:border-fg-muted`}>
      <span aria-hidden="true" data-practitioner-color={color.token} className={`absolute inset-y-0 left-0 w-1 ${color.bg}`} />
      <span className="block tabular-nums">{formatStudioTime(row.startsAt, timezone)}–{formatStudioTime(row.endsAt, timezone)}</span>
      <strong className="my-0.5 block break-words text-sm">{row.clientName}</strong>
      <span className="flex items-center gap-1 break-words">{person && <Swatch person={person} />}{row.practitionerName}</span>
      <small className="block break-words text-fg-muted">{row.serviceName}{row.durationMinutes ? ` · ${row.durationMinutes} min` : ""}</small>
    </button>;
  }
  function bookFromGrid(day: string, person: string, time: string, duration?: number) {
    setDate(day);
    beginBooking(person, time, duration);
  }
  const bookingDialog = useRef<HTMLDialogElement>(null);
  const drawer = Boolean(bookingStart);
  useEffect(() => {
    const dialog = bookingDialog.current;
    if (!drawer || !dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, [drawer]);
  const agendaList = <section ref={agenda} tabIndex={-1} aria-label="Selected day appointments" className="min-w-0 rounded-xl border border-line focus-visible:outline-2">
    <header className="space-y-2 border-b border-line bg-surface-sunken p-3">
      <h2 className="text-lg font-semibold">{fullDate(selectedDate)}</h2><p className="text-sm text-fg-muted">{visitCount(picked.length)}</p>
      {view === "month" && <div className="flex flex-wrap gap-2"><Link prefetch={false} href={deskHref(selectedDate,"day")} className={navStyle}>Open day calendar</Link>
        <Button type="button" size="sm" variant="quiet" className="lg:hidden" onClick={() => selectedCell.current?.focus()}>Back to month</Button>
        {selectedDate >= today && bookableIds.length > 0 && <Button type="button" size="sm" onClick={() => beginBooking()}>Find an opening</Button>}</div>}
    </header>
    <div className="max-h-[32rem] space-y-2 overflow-auto p-2">{picked.map(row => visitButton(row))}
      {!picked.length && <p className="p-3 text-sm text-fg-muted">No appointments on this day.</p>}</div>
  </section>;

  return <div className={`grid items-start gap-4 ${calendarsOpen ? "lg:grid-cols-[13rem_minmax(0,1fr)]" : ""}`}>
    {calendarsOpen && <aside aria-label="Calendars" className="space-y-4">
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-surface-sunken p-1">
        <Button type="button" size="sm" variant="secondary" onClick={() => setBookingStart(null)}>Browse</Button>
        <Button type="button" size="sm" variant="quiet" disabled={!bookableIds.length && Boolean(booking)} onClick={() => beginBooking()}>Find time</Button>
      </div>
      <div className="hidden space-y-2 lg:block">
        <div className="flex items-center justify-between gap-1">
          <Link prefetch={false} aria-label="Previous month" href={deskHref(shiftDeskDate(selectedDate, "month", -1), view)}>‹</Link>
          <strong className="text-sm">{monthYearLabel(selectedDate)}</strong>
          <Link prefetch={false} aria-label="Next month" href={deskHref(shiftDeskDate(selectedDate, "month", 1), view)}>›</Link>
        </div>
        <div className="grid grid-cols-7 gap-0.5 text-center text-xs">
          {weekdayNames.map(day => <span key={day} className="py-1 text-fg-muted">{day[0]}</span>)}
          {monthGridDates(selectedDate).map(day => <Link key={day} prefetch={false} href={deskHref(day, view)} aria-label={fullDate(day)}
            aria-current={day === selectedDate ? "date" : undefined}
            className={`flex min-h-7 items-center justify-center rounded-full hover:bg-surface-sunken ${day === selectedDate ? "bg-sky-700 text-white hover:bg-sky-800" : day.slice(0,7) !== selectedDate.slice(0,7) ? "text-fg-muted" : ""}`}>
            {Number(day.slice(-2))}
          </Link>)}
        </div>
      </div>
      <fieldset className="flex flex-wrap gap-x-3 gap-y-1 lg:grid"><legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">Practitioners</legend>
        {roster.map(p => <label key={p.id} className="flex min-h-8 items-center gap-2 text-sm">
          <input type="checkbox" checked={!hidden.includes(p.id)} onChange={e => setHidden(e.target.checked ? hidden.filter(id => id !== p.id) : [...hidden, p.id])} />
          <Swatch person={p} />{p.name}</label>)}
        {roster.length > 0 && <Button type="button" size="sm" variant="quiet" className="justify-self-start" onClick={() => setHidden(people.length === roster.length ? roster.map(p => p.id) : [])}>
          {people.length === roster.length ? "Clear" : "Select all"}</Button>}
      </fieldset>
      <section aria-label="Time insights" className="hidden rounded-lg border border-line p-3 lg:block">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Time insights</h2>
        <p className="mt-1 text-lg font-semibold">{bookedLabel}</p>
        <p className="text-xs text-fg-muted">Booked time for selected practitioners.</p>
      </section>
    </aside>}
    <section aria-label="Schedule" className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button type="button" size="sm" aria-expanded={calendarsOpen} onClick={() => setCalendarsOpen(!calendarsOpen)}>{calendarsOpen ? "Hide calendars" : "Show calendars"}</Button>
      <Button type="button" size="sm" disabled={!bookableIds.length && Boolean(booking)} onClick={() => beginBooking()}>+ Appointment</Button>
    </div>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-semibold tracking-tight">{label}</h1><p className="text-xs text-fg-muted">{timezone}</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="Calendar view" className="flex gap-0.5 rounded-lg bg-surface-sunken p-0.5">{(["day","week","month"] as const).map(v => <Link key={v} prefetch={false}
          href={deskHref(selectedDate, v)} aria-current={view === v ? "page" : undefined} className="rounded-md px-3 py-2 text-sm aria-[current=page]:bg-surface aria-[current=page]:font-semibold aria-[current=page]:shadow-sm">{v[0].toUpperCase()+v.slice(1)}</Link>)}</nav>
        <nav aria-label="Calendar dates" className="flex items-center gap-1">
          <Link prefetch={false} className={navStyle} href={deskHref(today, view)}>Today</Link>
          <Link prefetch={false} className={navStyle} aria-label={`Previous ${view}`} href={deskHref(shiftDeskDate(date, view, -1), view)}>‹</Link>
          <Link prefetch={false} className={navStyle} aria-label={`Next ${view}`} href={deskHref(shiftDeskDate(date, view, 1), view)}>›</Link>
          <input type="date" aria-label="Jump to date" value={selectedDate} className="min-h-11 rounded-md border border-line bg-surface px-2 text-sm lg:hidden"
            onChange={e => { if (e.target.value && e.target.validity.valid) router.push(deskHref(e.target.value, view)); }} />
        </nav>
      </div>
    </header>
    {bookedDate && <p role="status" className="text-sm">Booked for {fullDate(bookedDate)}.</p>}
    {bookingNotice && <p role="status" className="text-sm">{bookingNotice}</p>}
    <div>
      <dialog ref={bookingDialog} aria-label="Appointment booking" onCancel={() => setBookingStart(null)}
        className="m-0 ml-auto h-dvh max-h-none w-full max-w-lg overflow-y-auto border-l border-line bg-surface p-4 text-fg backdrop:bg-black/30">
        {drawer && <DeskBooking key={[dayEpoch, ...bookableIds, bookingStart?.sequence].join(",")} studioId={studioId}
          initialDate={selectedDate} visiblePractitionerIds={booking ? bookableIds : undefined}
          initialPractitionerId={bookingStart?.p || undefined} initialStartTime={bookingStart?.time || undefined}
          initialDuration={bookingStart?.duration} initiallyOpen options={booking ?? undefined} onBooked={onBooked}
          onDismiss={message => { setBookingNotice(message ?? ""); setBookingStart(null); }} />}
      </dialog>
    </div>
    {!people.length ? <p role="status" className="rounded-xl border border-line p-4">{roster.length ? "Select a practitioner to see their calendar." : "No practitioners or appointments in this window."}</p> : <>
      {view === "month" && <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,27%)]">
        <div className="overflow-hidden rounded-xl border border-line"><div className="grid grid-cols-7 bg-surface-sunken">
          {weekdayNames.map(day => <span key={day} className="py-2 text-center text-xs font-semibold">{day}</span>)}</div>
          <div className="grid grid-cols-7">{days.map(d => {
            const list = byDate.get(d) ?? [];
            const counts = people.map(p => ({ person:p, count:list.filter(r => (r.practitionerId ?? UNASSIGNED) === p.id).length }));
            const summary = counts.map(({person,count}) => `${person.name} ${count}`).join(", ");
            return <button key={d} type="button" ref={d === selectedDate ? selectedCell : undefined} aria-pressed={d === selectedDate} aria-label={`${fullDate(d)}, ${visitCount(list.length)}, ${summary}`}
              onClick={() => chooseDate(d)} className={`min-w-0 border-r border-t border-line p-1 text-left align-top hover:bg-surface-sunken aria-pressed:bg-surface-sunken aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-fg sm:p-2 ${d.slice(0,7)!==date.slice(0,7) ? "text-fg-muted" : ""}`}>
              <span className="flex flex-wrap items-baseline justify-between gap-x-1"><b className="text-sm">{Number(d.slice(-2))}</b><small className="text-[10px] text-fg-muted">{list.length}<span className="sr-only sm:not-sr-only"> visits</span></small></span>
              <span className="flex flex-wrap gap-1">{counts.filter(({ count }) => count > 0).map(({ person }) => <Swatch key={person.id} person={person} />)}</span>
            </button>;
          })}</div>
        </div>{agendaList}
      </div>}
      {view === "day" && <DeskTimeGrid today={today} nowIso={nowIso} timezone={timezone} bookableIds={bookableIds} openings={gridOpenings}
        columns={people.map(person => ({ date, person, heading: person.name, visits: picked.filter(row => (row.practitionerId ?? UNASSIGNED) === person.id) }))}
        onBook={bookFromGrid} onVisit={row => setVisit(row.appointmentId)} />}
      {view === "week" && <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-fg-muted">Select an appointment for details or choose + Book.</p>
          <Button type="button" size="sm" variant="quiet" onClick={() => setWeekGrid(!weekGrid)}>{weekGrid ? "Show full names" : "Show time grid"}</Button>
        </div>
        {weekGrid ? <DeskTimeGrid today={today} nowIso={nowIso} timezone={timezone} bookableIds={bookableIds} openings={gridOpenings}
          columns={days.flatMap(day => people.map(person => ({
            date: day, person, heading: deskDateLabel(day, { weekday: "short", day: "numeric" }),
            visits: (byDate.get(day) ?? []).filter(row => (row.practitionerId ?? UNASSIGNED) === person.id),
          })))} onBook={bookFromGrid} onVisit={row => setVisit(row.appointmentId)} /> :
          <div className="overflow-x-auto rounded-xl border border-line" aria-label="Weekly appointments by day">
            <div className="grid min-w-[65rem] grid-cols-7 divide-x divide-line">
              {days.map(day => {
                const visits = [...(byDate.get(day) ?? [])].sort((a,b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
                return <section key={day} aria-label={fullDate(day)} className="min-w-0">
                  <header className={`border-b border-line p-2 ${day === today ? "bg-sky-100 text-sky-900" : "bg-surface-sunken"}`}>
                    <Link prefetch={false} href={deskHref(day, "day")} className="block text-sm font-semibold hover:underline">
                      {deskDateLabel(day, { weekday: "short", month: "short", day: "numeric" })}
                    </Link>
                    <button type="button" aria-label={fullDate(day)} aria-pressed={selectedDate === day}
                      className="text-xs text-fg-muted hover:underline" onClick={() => chooseDate(day)}>{visitCount(visits.length)}</button>
                  </header>
                  <div className="space-y-2 p-2">
                    {visits.map(visitButton)}
                    {day >= today && bookableIds.length > 0 && <Button type="button" size="sm" variant="quiet" className="w-full border border-dashed border-line"
                      aria-label={`Book on ${fullDate(day)}`} onClick={() => { setDate(day); beginBooking(); }}>+ Book</Button>}
                  </div>
                </section>;
              })}
            </div>
          </div>}
      </>}

    </>}
    </section>
    {selectedVisit && <DeskVisitDetails key={selectedVisit.appointmentId} visit={selectedVisit} studioId={studioId} timezone={timezone} onClose={() => setVisit(null)} />}
  </div>;
}
