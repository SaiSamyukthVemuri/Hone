"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { ContentSwap } from "@/components/motion/content-swap";
import { Button } from "@/components/ui/button";
import { FOCUS_RING, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { SEGMENT_TRACK, segmentClass } from "@/components/ui/segmented-control";
import { SuccessCheck } from "@/components/ui/success-check";
import { servedStudioClock } from "@/lib/booking/studio-clock";
import { localDateString } from "@/lib/booking/tz";
import { monthYearLabel } from "@/lib/booking/month-grid";
import { practitionerInitials } from "@/lib/calendar/practitioner-identity";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import type { DeskBookingOptions } from "@/lib/desk/booking";
import type { DeskScheduleRow } from "@/lib/desk/read";
import { formatStudioTime } from "@/lib/desk/time";
import { DeskBooking } from "./DeskBooking";
import { DeskTimeGrid } from "./DeskTimeGrid";
import { DeskVisitDetails } from "./DeskVisitDetails";
import { deskDays, deskDateLabel, deskHref, deskRoster, shiftDeskDate, UNASSIGNED, type DeskView, type DeskPerson } from "./desk-period";

const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const fullDate = (date: string) => deskDateLabel(date, { dateStyle: "full" });
const shortDate = (date: string) => deskDateLabel(date, { month: "short", day: "numeric" });
const visitCount = (n: number) => `${n} ${n === 1 ? "visit" : "visits"}`;
const navStyle = cx("inline-flex min-h-11 items-center justify-center rounded-md border border-line bg-surface px-3 text-sm hover:bg-surface-sunken", FOCUS_RING, UI_TRANSITION);
const rowStyle = cx("bg-surface text-left hover:bg-surface-sunken", FOCUS_RING, UI_TRANSITION);

function Swatch({ person }: { person: DeskPerson }) {
  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${resolvePractitionerColor(person.color).bg}`} />;
}

function monthCell(day: string, today: string, people: DeskPerson[], visits: DeskScheduleRow[]) {
  const counts = people.map(person => ({
    person, count: visits.filter(row => (row.practitionerId ?? UNASSIGNED) === person.id).length,
  }));
  const summary = counts.map(({ person, count }) => `${person.name} ${count}`).join(", ");
  const label = `${fullDate(day)}, ${visitCount(visits.length)}, ${summary}`;
  const content = <>
    <span className="flex flex-wrap items-baseline justify-between gap-x-1">
      <b className={cx("text-sm", day === today && "rounded-full bg-accent px-1.5 text-on-accent")}>{Number(day.slice(-2))}</b>
      <small className="text-[10px] text-fg-muted">{visits.length}<span className="sr-only sm:not-sr-only"> visits</span></small>
    </span>
    {counts.map(({ person, count }) => <span key={person.id} className="mt-0.5 flex min-w-0 items-center gap-0.5 text-[10px] sm:gap-1 sm:text-xs">
      <Swatch person={person} />
      <span className="truncate sm:hidden" aria-hidden="true">{practitionerInitials(person.name)}</span><span className="hidden truncate sm:inline">{person.name}</span>
      <b className="ml-auto">{count}</b>
    </span>)}
  </>;
  return { day, label, content };
}

type CalendarProps = {
  studioId: string; today: string; date: string; view: DeskView; timezone: string;
  rows: DeskScheduleRow[]; booking: DeskBookingOptions | null;
};
export function DeskCalendar(props: CalendarProps) {
  const [hidden, setHidden] = useState<string[]>([]);
  return <CalendarPeriod {...props} hidden={hidden} setHidden={setHidden} />;
}

function CalendarPeriod({ studioId, today, date, view, timezone, rows, booking, hidden, setHidden }: CalendarProps & {
  hidden: string[]; setHidden: (ids: string[]) => void;
}) {
  const router = useRouter();
  const period = date + view;
  const [dayChoice, setDayChoice] = useState({ period, date });
  const [booked, setBooked] = useState({ period, date: "" });
  const [seenPeriod, setSeenPeriod] = useState(period);
  if (seenPeriod !== period) {
    setSeenPeriod(period);
    setDayChoice({ period, date });
    setBooked({ period, date: "" });
  }
  const selectedDate = dayChoice.period === period ? dayChoice.date : date;
  const bookedDate = booked.period === period ? booked.date : "";
  const [dayEpoch, setDayEpoch] = useState(0);
  function setDate(day: string) {
    if (day !== selectedDate) setDayEpoch(n => n + 1);
    setDayChoice({ period, date: day });
  }
  const [visitId, setVisit] = useState<string | null>(null);
  const [bookingStart, setBookingStart] = useState<{ p: string; time: string; sequence: number } | null>(null);
  const agenda = useRef<HTMLElement>(null);
  const selectedCell = useRef<HTMLButtonElement>(null);
  const finder = useRef<HTMLDivElement>(null);
  const clock = servedStudioClock(timezone);
  const { days, roster, people, visible, byDate, monthCells } = useMemo(() => {
    const days = deskDays(date, view);
    const roster = deskRoster(booking?.practitioners ?? [], rows);
    const people = roster.filter(p => !hidden.includes(p.id));
    const visible = rows.filter(r => r.status !== "cancelled" && !hidden.includes(r.practitionerId ?? UNASSIGNED));
    const byDate = new Map<string, DeskScheduleRow[]>();
    const zone = clock?.timeZone ?? timezone;
    for (const row of visible) {
      const from = localDateString(new Date(row.startsAt), zone);
      const through = localDateString(new Date(Date.parse(row.endsAt) - 1), zone);
      for (const d of days) if (d >= from && d <= through) {
        const entries = byDate.get(d);
        if (entries) entries.push(row); else byDate.set(d, [row]);
      }
    }
    const monthCells = view === "month" && people.length
      ? days.map(day => monthCell(day, today, people, byDate.get(day) ?? []))
      : [];
    return { days, roster, people, visible, byDate, monthCells };
  }, [date, view, booking, rows, hidden, timezone, clock, today]);
  const personById = new Map(people.map(person => [person.id, person]));
  const bookableIds = (booking?.practitioners ?? []).filter(p => !hidden.includes(p.id)).map(p => p.id);
  const picked = byDate.get(selectedDate) ?? [];
  const selectedVisit = visible.find(r => r.appointmentId === visitId);
  const label = view === "month" ? monthYearLabel(date) : view === "week" ? `${shortDate(days[0])} – ${shortDate(days[6])}, ${days[6].slice(0, 4)}` : fullDate(date);
  function chooseDate(day: string) {
    setDate(day); setBookingStart(null);
    if (view === "month" && window.matchMedia("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => { agenda.current?.focus({ preventScroll: true }); agenda.current?.scrollIntoView({ block: "start" }); });
    }
  }
  function beginBooking(p = "", time = "") {
    setBookingStart(old => ({ p, time, sequence: (old?.sequence ?? 0) + 1 }));
    finder.current?.scrollIntoView({ block: "nearest" });
  }
  function onBooked(day: string) {
    if (days.includes(day) && selectedDate !== day) {
      setBookingStart(null);
      setBooked({ period, date: day });
      setDate(day);
    }
    if (!days.includes(day) || (view === "month" && day.slice(0, 7) !== date.slice(0, 7))) router.push(deskHref(day, view));
  }
  function visitButton(row: DeskScheduleRow, compact = false) {
    const person = personById.get(row.practitionerId ?? UNASSIGNED);
    const description = `${formatStudioTime(row.startsAt, timezone)}–${formatStudioTime(row.endsAt, timezone)} · ${row.clientName} · ${row.serviceName} · ${row.practitionerName}`;
    return <button key={row.appointmentId} type="button" aria-label={description} title={description} onClick={() => setVisit(row.appointmentId)}
      className={compact ? cx("block w-full rounded-md border border-line p-1 text-xs", rowStyle) : cx("grid min-h-11 w-full grid-cols-[5rem_minmax(0,1fr)] gap-2 border-b border-line p-3 text-sm last:border-0", rowStyle)}>
      <span className="flex items-center gap-1 tabular-nums">{person && <Swatch person={person} />}{formatStudioTime(row.startsAt, timezone)}</span>
      <span className="block min-w-0"><strong className="block break-words">{row.clientName}</strong>
        <small className="block text-fg-muted">{row.serviceName}{!compact && ` · ${row.practitionerName}`}</small></span>
    </button>;
  }
  function bookFromGrid(day: string, person: string, time: string) {
    setDate(day);
    beginBooking(person, time);
  }
  const agendaList = <section ref={agenda} tabIndex={-1} aria-label="Selected day appointments" className="min-w-0 overflow-hidden rounded-xl border border-line bg-surface focus-visible:outline-2">
    <header className="space-y-2 border-b border-line bg-surface-sunken p-3">
      <h2 className="text-lg font-semibold">{fullDate(selectedDate)}</h2><p className="text-sm text-fg-muted">{visitCount(picked.length)}</p>
      {view === "month" && <div className="flex flex-wrap gap-2"><Link prefetch={false} href={deskHref(selectedDate,"day")} className={navStyle}>Open day calendar</Link>
        <Button type="button" variant="quiet" className="lg:hidden" onClick={() => selectedCell.current?.focus()}>Back to month</Button>
        {selectedDate >= today && bookableIds.length > 0 && <Button type="button" onClick={() => beginBooking()}>Find an opening</Button>}</div>}
    </header>
    <div className="max-h-[32rem] overflow-auto">{picked.map(row => visitButton(row))}
      {!picked.length && <p className="p-3 text-sm text-fg-muted">No appointments on this day.</p>}</div>
  </section>;

  return <div className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="text-2xl font-semibold tracking-tight">{label}</h1><p className="mt-1 text-sm text-fg-muted">{people.length} of {roster.length} practitioners · {timezone}</p></div>
      <nav aria-label="Calendar view" className={SEGMENT_TRACK}>{(["day","week","month"] as const).map(v => <Link key={v} prefetch={false}
        href={deskHref(selectedDate, v)} aria-current={view === v ? "page" : undefined} className={segmentClass(view === v)}>{v[0].toUpperCase()+v.slice(1)}</Link>)}</nav>
    </div>
    <nav aria-label="Calendar dates" className="flex flex-wrap items-center gap-2">
      <Link prefetch={false} className={navStyle} aria-label={`Previous ${view}`} href={deskHref(shiftDeskDate(date, view, -1), view)}>‹</Link>
      <Link prefetch={false} className={navStyle} href={deskHref(today, view)}>Today</Link>
      <Link prefetch={false} className={navStyle} aria-label={`Next ${view}`} href={deskHref(shiftDeskDate(date, view, 1), view)}>›</Link>
      <input type="date" aria-label="Jump to date" value={selectedDate} className="min-h-11 rounded-md border border-line bg-surface px-2 text-sm"
        onChange={e => { if (e.target.value && e.target.validity.valid) router.push(deskHref(e.target.value, view)); }} />
    </nav>
    <fieldset className="flex flex-wrap items-center gap-2"><legend className="mb-1 text-sm font-medium">Visible practitioners</legend>
      {roster.map(p => <label key={p.id} className={cx("inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border border-line px-3 text-sm text-fg-muted hover:border-neutral-400 has-checked:border-line-strong has-checked:bg-surface has-checked:text-fg", UI_TRANSITION)}>
        <input type="checkbox" className="accent-accent" checked={!hidden.includes(p.id)} onChange={e => setHidden(e.target.checked ? hidden.filter(id => id !== p.id) : [...hidden, p.id])} />
        <Swatch person={p} />{p.name}</label>)}
      {roster.length > 0 && <Button type="button" variant="quiet" onClick={() => setHidden(people.length === roster.length ? roster.map(p => p.id) : [])}>
        {people.length === roster.length ? "Clear" : "Select all"}</Button>}
    </fieldset>
    {bookedDate && <p role="status" className="flex items-center gap-2 rounded-lg bg-success-surface px-4 py-3 text-sm font-medium text-success-fg"><SuccessCheck size="sm" />Booked for {fullDate(bookedDate)}.</p>}
    <div ref={finder}>
      {(bookableIds.length > 0 || !booking) && <DeskBooking key={[dayEpoch, ...bookableIds, bookingStart?.sequence].join(",")} studioId={studioId}
        initialDate={selectedDate} visiblePractitionerIds={booking ? bookableIds : undefined}
        initialPractitionerId={bookingStart?.p || undefined} initialStartTime={bookingStart?.time || undefined} initiallyOpen={Boolean(bookingStart)}
        options={booking ?? undefined} onBooked={onBooked} />}
    </div>
    {!people.length ? <p role="status" className="rounded-xl border border-line p-4">{roster.length ? "Select a practitioner to see their calendar." : "No practitioners or appointments in this window."}</p> : <ContentSwap swapKey={period} className="space-y-4">
      {view === "month" && <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,27%)]">
        <div className="overflow-hidden rounded-xl border border-line bg-surface"><div className="grid grid-cols-7 bg-surface-sunken">
          {weekdayNames.map(day => <span key={day} className="py-2 text-center text-xs font-semibold">{day}</span>)}</div>
          <div className="grid grid-cols-7">{monthCells.map(({ day, label, content }) =>
            <button key={day} type="button" ref={day === selectedDate ? selectedCell : undefined} aria-pressed={day === selectedDate} aria-current={day === today ? "date" : undefined} aria-label={label}
              onClick={() => chooseDate(day)} className={cx("min-w-0 border-r border-t border-line p-1 align-top aria-pressed:bg-surface-sunken aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-fg sm:p-2", rowStyle, day.slice(0, 7) !== date.slice(0, 7) && "text-fg-muted")}>
              {content}
            </button>
          )}</div>
        </div>{agendaList}
      </div>}
      {view === "day" && <DeskTimeGrid today={today} timezone={timezone} bookableIds={bookableIds}
        columns={people.map(person => ({ date, person, heading: person.name, visits: picked.filter(row => (row.practitionerId ?? UNASSIGNED) === person.id) }))}
        onBook={bookFromGrid} onVisit={row => setVisit(row.appointmentId)} />}
      {view==="week" && <>
        {people.length === 1 ? <div className="hidden md:block"><DeskTimeGrid today={today} timezone={timezone} bookableIds={bookableIds}
          columns={days.map(day => ({ date: day, person: people[0], heading: deskDateLabel(day, { weekday: "short", day: "numeric" }), visits: byDate.get(day) ?? [] }))}
          onBook={bookFromGrid} onVisit={row => setVisit(row.appointmentId)} /></div> :
        <div className="hidden overflow-x-auto rounded-xl border border-line md:block"><table className="w-full table-fixed border-collapse text-left text-sm">
          <thead className="bg-surface-sunken"><tr><th className="w-28 p-2">Practitioner</th>
            {days.map(d => <th key={d} className="border-l border-line p-1"><Link prefetch={false} href={deskHref(d,"day")} className="underline">
              {deskDateLabel(d,{weekday:"short",day:"numeric"})}</Link><small className="block font-normal">{visitCount(byDate.get(d)?.length ?? 0)}</small></th>)}</tr></thead>
          <tbody>{people.map(p => <tr key={p.id}><th className="border-t border-line p-2 align-top"><Swatch person={p} /> {p.name}</th>
            {days.map(d => <td key={d} className="space-y-1 border-l border-t border-line p-1 align-top">
              {(byDate.get(d) ?? []).filter(r => (r.practitionerId ?? UNASSIGNED) === p.id).map(row => visitButton(row,true))}</td>)}</tr>)}</tbody>
        </table></div>}
        <div className="space-y-3 md:hidden"><div className="grid grid-cols-7">{days.map(d => <button type="button" key={d} aria-pressed={selectedDate===d} aria-current={d === today ? "date" : undefined}
          aria-label={fullDate(d)} className={cx("min-h-11 rounded-md p-1 text-xs aria-pressed:bg-accent aria-pressed:text-on-accent", FOCUS_RING, UI_TRANSITION)} onClick={() => chooseDate(d)}>{deskDateLabel(d,{weekday:"short"})}
          <b className="block text-sm">{Number(d.slice(-2))}</b></button>)}</div>{agendaList}</div>
      </>}
    </ContentSwap>}
    {selectedVisit && <DeskVisitDetails key={selectedVisit.appointmentId} visit={selectedVisit} studioId={studioId} timezone={timezone} onClose={() => setVisit(null)} />}
  </div>;
}
