import { useCallback, useRef } from "react";
import { appointmentLanes } from "@/lib/calendar/appointment-lanes";
import { gridPlacement, HOUR_END, HOUR_START, laneLeft, laneRight, VISIBLE_MINUTES } from "@/lib/calendar/grid-geometry";
import { teamDayGridTemplate } from "@/lib/calendar/team-day-layout";
import { CalendarColumnFrame, CalendarTimeRail } from "@/components/calendar/time-grid";
import { CalendarScrollArea } from "@/components/calendar/CalendarScrollArea";
import { NowLine } from "@/components/calendar/NowLine";
import { SLOT_DRAG_THRESHOLD_PX, SlotSelectionOverlay, useSlotSelection } from "@/components/calendar/slot-selection";
import { localDateString, localMinutesSinceMidnight, localTimeString, minutesToHHMM, formatClockLabel } from "@/lib/booking/tz";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import { formatStudioTime } from "@/lib/desk/time";
import type { DeskScheduleRow } from "@/lib/desk/read";
import { deskCardTint, type DeskPerson } from "./desk-period";

// The receptionist's Day and Week time grid. It draws through the owner/practitioner Calendar's own grid (components/calendar/time-grid: the
// time rail and the column frame with its today wash, now-line and hour lines; lib/calendar/grid-geometry: card placement and side-by-side
// lanes; components/calendar/slot-selection: press, drag, release) and injects only desk parts: its own cards (the masked desk read), cells
// at the server's bookable starts, and the desk booking drawer through `onBook`. Desk-only opt-ins: touch long-press-then-drag, and the
// server-start tap cells. The owner Calendar keeps its own mobile behaviour (PR #228: mouse-only drag, a "+ Book" button on touch).

type TimeColumn = { date: string; person: DeskPerson; heading: string; visits: DeskScheduleRow[] };
type OnBook = (date: string, person: string, time: string, duration?: number) => void;

/** The server's candidate starts for this view (receptionist_find_openings_v2 for the default service), as studio-local minutes keyed by
 * `${date}|${practitionerId}`. Until it answers, or when it fails or is cut short, the grid says so and points to Find time. */
export type GridStarts = { status: "loading" | "ready" | "failed" | "limited"; starts: Record<string, number[]> };
export const gridStartsKey = (date: string, practitionerId: string) => `${date}|${practitionerId}`;

/** Minutes since local midnight in the studio's zone, and that local date, for the server's render instant. */
export function studioNow(nowIso: string, timezone: string): { date: string; minutes: number } {
  const now = new Date(nowIso);
  return { date: localDateString(now, timezone), minutes: localMinutesSinceMidnight(localTimeString(now, timezone)) };
}

/** A drag that starts at the server start `cell` and ends over the quarter `end` runs from that start to the end of the later quarter, so its
 * length picks the service. A drag upward starts at the released quarter instead, and the drawer re-checks it. */
export function dragRange(cell: number, end: number): { from: number; to: number } {
  return { from: Math.min(cell, end), to: Math.max(cell + 15, end + 15) };
}

/** A quarter can start a booking only if it begins after now in the studio's zone (an opening must start in the future). */
export function quarterAhead(date: string, start: number, now: { date: string; minutes: number }): boolean {
  return date > now.date || (date === now.date && start > now.minutes);
}

/** The studio-local quarter (minutes since midnight) under grid-local pixel `y`. */
function quarterAt(y: number): number {
  return HOUR_START * 60 + Math.max(0, Math.min(VISIBLE_MINUTES - 15, Math.floor(y / 15) * 15));
}

/** The server start a press at `minute` begins from: the latest offered start at or before it (the cell it landed in, since each cell runs from
 * its start to the next one). */
export function startAtOrBefore(offered: readonly number[], minute: number): number | null {
  let found: number | null = null;
  for (const start of offered) if (start <= minute) found = start;
  return found;
}

export function DeskTimeGrid({ today, nowIso, timezone, columns, bookableIds, openings, onVisit, onBook }: {
  today: string; nowIso: string; timezone: string; columns: TimeColumn[]; bookableIds: string[]; openings: GridStarts;
  onVisit: (row: DeskScheduleRow) => void; onBook: OnBook;
}) {
  const now = studioNow(nowIso, timezone);
  const layout = columns.map(column => {
    const cards = column.visits.flatMap(row => {
      const start = new Date(row.startsAt), end = new Date(row.endsAt);
      const from = localDateString(start, timezone) < column.date ? 0 : localMinutesSinceMidnight(localTimeString(start, timezone));
      const until = localDateString(end, timezone) > column.date ? 1440 : localMinutesSinceMidnight(localTimeString(end, timezone));
      // Across the repeated fall-back hour an end clock can precede its start.
      const minutes = until > from ? until - from : Math.max(1, (end.getTime() - start.getTime()) / 60_000);
      // The owner Calendar's placement (the same top and minimum height), with one desk opt-in: a visit that starts before the grid's first
      // hour (or continues overnight into this day) is drawn from the grid's top for the part that is visible, never dropped. A visit wholly
      // outside the visible day still draws nothing. The owner's own placement is unchanged.
      const shownFrom = Math.max(from, HOUR_START * 60), shownTo = Math.min(from + minutes, HOUR_END * 60);
      const placed = shownTo > shownFrom ? gridPlacement(shownFrom - HOUR_START * 60, shownTo - shownFrom) : null;
      // `hit` is the card's real (visible) interval: only that takes a press. The owner's minimum height draws a short visit taller than it
      // is, and that drawn overflow must not cover the next start's cell (a 10:15-10:30 card drawn to 10:43 would take the 10:30 cell's taps).
      return placed ? [{ row, id: row.appointmentId, from, to: from + minutes, hit: Math.max(1, shownTo - shownFrom), ...placed }] : [];
    });
    const bookable = column.date >= today && bookableIds.includes(column.person.id);
    const candidates = bookable ? [...new Set(openings.starts[gridStartsKey(column.date, column.person.id)] ?? [])]
      .filter(start => start >= HOUR_START * 60 && start < HOUR_END * 60).sort((a, b) => a - b) : [];
    return { ...column, cards, bookable, candidates };
  });
  // Opens on the working morning, or earlier when something sits earlier (the owner Calendar's scroll area does the scrolling).
  const earliest = layout.flatMap(c => [...c.cards.map(card => card.from), ...c.candidates]);
  const firstHour = Math.max(HOUR_START, Math.min(9, ...earliest.map(m => Math.floor(m / 60))));
  // One line that is always there (so nothing below it jumps): quiet while the times load, and a pointer to Find time when they cannot be shown.
  const note = openings.status === "loading" ? "Loading bookable times…"
    : openings.status === "ready" ? "" : openings.status === "limited" ? "Some bookable times are not shown here. Use Find time to see them all."
      : "Bookable times could not be shown here. Use Find time.";
  const template = teamDayGridTemplate(columns.length);
  return <div className="space-y-1">
    <p role="status" className="min-h-5 text-xs text-fg-muted">{note}</p>
    <CalendarScrollArea period={columns.map(c => c.date).join()} firstHour={firstHour}
      className="max-h-[calc(100dvh-13rem)] overflow-auto overscroll-contain rounded-xl border border-line bg-white dark:bg-neutral-950"
      aria-label="Appointment time grid" aria-busy={openings.status === "loading"}>
      <div className="min-w-fit">
        <div className="sticky top-0 z-20 grid border-b border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900" style={{ gridTemplateColumns: template }}>
          <div className="sticky left-0 z-30 border-r border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-900" />
          {columns.map(({ date, person, heading }) => {
            // An unknown colour (the desk has not been told it) draws a plain heading, never the near-black fallback.
            const known = person.color !== undefined;
            const tone = resolvePractitionerColor(person.color);
            return <div key={date + person.id} data-practitioner-color={known ? tone.token : undefined}
              className={`flex items-center gap-2 border-l border-line p-2 text-sm font-semibold ${known ? `${tone.bg} ${tone.text}` : "bg-surface-sunken"}`}>
              {known && <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-white/70" />}{heading}{heading !== person.name && <span className="text-xs">{person.name}</span>}</div>;
          })}
        </div>
        <div className="grid" style={{ gridTemplateColumns: template }}>
          <CalendarTimeRail className="sticky left-0 z-[15] border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950" />
          {layout.map(column => <DeskColumn key={column.date + column.person.id} {...column} now={now} isToday={column.date === now.date}
            timezone={timezone} onVisit={onVisit} onBook={onBook} />)}
        </div>
      </div>
    </CalendarScrollArea>
  </div>;
}

type Card = { row: DeskScheduleRow; id: string; from: number; to: number; hit: number; top: number; height: number };

function DeskColumn({ date, person, cards, bookable, candidates, now, isToday, timezone, onVisit, onBook }: {
  date: string; person: DeskPerson; cards: Card[]; bookable: boolean; candidates: number[]; now: { date: string; minutes: number };
  isToday: boolean; timezone: string; onVisit: (row: DeskScheduleRow) => void; onBook: OnBook;
}) {
  const frame = useRef<HTMLDivElement | null>(null);
  // A range is unavailable when it overlaps a visit or starts at or before now: past time is never offered, by tap or by drag.
  const occupied = (from: number, to: number) => !quarterAhead(date, from, now) || cards.some(card => from < card.to && to > card.from);
  const offered = candidates.filter(start => !occupied(start, start + 15));
  const lanes = appointmentLanes(cards);

  // The press began in a server-start cell (only a cell can start one), and that cell's own start is the range's start: the latest offered
  // start at or before the pressed MINUTE (not its quarter, so a start off the quarter hour such as 10:10 resolves to its own cell). A release
  // in the press's own quarter (or within the tap threshold) is a tap on that cell; a release elsewhere is a range from that start.
  function rangeFor(startY: number, endY: number): { from: number; to: number; tap: boolean } | null {
    const press = quarterAt(startY), start = startAtOrBefore(offered, HOUR_START * 60 + Math.floor(startY));
    if (start === null) return null;
    const end = quarterAt(endY);
    if (Math.abs(endY - startY) < SLOT_DRAG_THRESHOLD_PX || end === press) return { from: start, to: start + 15, tap: true };
    return { ...dragRange(start, end), tap: false };
  }
  function book(startY: number, endY: number) {
    const range = rangeFor(startY, endY);
    if (!range || occupied(range.from, range.to)) return;
    if (range.tap) onBook(date, person.id, minutesToHHMM(range.from));
    else onBook(date, person.id, minutesToHHMM(range.from), range.to - range.from);
  }
  const selection = useSlotSelection({
    localY: clientY => clientY - (frame.current?.getBoundingClientRect().top ?? 0),
    onTap: y => book(y, y),
    onRange: book,
    // Only a press on a bookable cell starts one: never a card, never time with no server start.
    canStart: target => bookable && target instanceof Element && target.closest("[data-desk-start]") !== null,
    touch: true,
  });
  const touchRef = selection.touchRef;
  const setFrame = useCallback((element: HTMLDivElement | null) => { frame.current = element; touchRef(element); }, [touchRef]);
  const live = selection.drag ? rangeFor(selection.drag.startY, selection.drag.currentY) : null;
  const shown = live && !occupied(live.from, live.to) ? live : null;

  return <CalendarColumnFrame ref={setFrame} isToday={isToday} nowLine={isToday && <NowLine tz={timezone} />}
    data-desk-column="" data-date={date} data-practitioner-id={person.id}
    // The grid scrolls natively under a finger; only a held press becomes a drag (the selection hook stops the scroll for that drag alone).
    // No callout and no text selection while a finger rests on a cell.
    className="select-none [-webkit-touch-callout:none]" style={{ touchAction: "manipulation" }}
    onContextMenu={event => { if (selection.drag) event.preventDefault(); }}
    onDragStart={event => event.preventDefault()}
    {...selection.pointerHandlers}>
    {offered.map((start, index) => {
      // One cell per server candidate start (receptionist_book_opening books only those: hourly from the practitioner's opening, plus the
      // starts next to other bookings), never an assumed :00. The default service decides which starts these are; the drawer re-checks the
      // chosen service and range. A cell is its slot's own band: it runs to the next start, or to the first appointment below it, and at most
      // an hour, so it never reaches into a neighbour or under a card (a tap lands on the start it shows). Starts 15 minutes apart get 15px
      // bands, each its own target, marked "+" where "+ Book" does not fit. Cards rest above the cells and the selection (z-10 against z-1/z-6).
      const next = Math.min(offered[index + 1] ?? start + 60, start + 60, HOUR_END * 60, ...cards.map(card => card.from).filter(from => from > start));
      return <button key={start} type="button" data-desk-slot data-desk-start={start}
        className="group absolute inset-x-0 border-t border-dashed border-line/60 text-left hover:z-[1] hover:bg-sky-100 focus-visible:z-[1] focus-visible:bg-sky-100"
        style={{ top: start - HOUR_START * 60, height: next - start }}
        aria-label={`Find an opening with ${person.name} on ${date} from ${formatClockLabel(minutesToHHMM(start), "12h")}`}
        onClick={() => {
          // A press the selection already booked is skipped once; a tap, a keyboard press, or any click no press handled books here.
          if (selection.consumeClick()) return;
          onBook(date, person.id, minutesToHHMM(start));
        }}>
        <span aria-hidden="true" className="hidden px-2 text-xs leading-none text-fg-muted pointer-coarse:inline-block group-hover:inline-block">
          {next - start >= 24 ? "+ Book" : "+"}</span>
      </button>;
    })}
    {shown && <SlotSelectionOverlay style={{ top: shown.from - HOUR_START * 60, height: shown.to - shown.from }}>
      <span className="truncate tabular-nums">
        {formatClockLabel(minutesToHHMM(shown.from), "12h")} to {formatClockLabel(minutesToHHMM(shown.to), "12h")} · {shown.to - shown.from} min
      </span>
    </SlotSelectionOverlay>}
    {cards.map(({ row, id, hit, top, height }) => {
      const lane = lanes.get(id)!;
      const tone = resolvePractitionerColor(row.practitionerColor ?? person.color);
      const description = `${formatStudioTime(row.startsAt, timezone)}–${formatStudioTime(row.endsAt, timezone)} · ${row.clientName} · ${row.serviceName} · ${row.practitionerName}`;
      // The button (the press target) spans the visit's real interval; its face is drawn at the owner grid's height and never takes a press
      // itself, so where a short card's face overhangs the next start's cell, a tap there reaches the cell.
      return <button key={id} type="button" data-desk-card title={description} aria-label={description} onClick={() => onVisit(row)}
        className="group absolute z-10 overflow-visible text-left text-[11px] leading-tight outline-hidden"
        style={{ top, height: hit, left: laneLeft(lane), right: laneRight(lane) }}>
        <span aria-hidden="true" data-desk-card-face=""
          className={`pointer-events-none absolute inset-x-0 top-0 overflow-hidden rounded-lg border border-line ${deskCardTint(tone.token)} pl-2 pr-1.5 shadow-sm group-hover:border-fg-muted group-focus-visible:ring-2 group-focus-visible:ring-sky-400`}
          style={{ height }}>
          <span data-practitioner-color={tone.token} className={`pointer-events-none absolute inset-y-0 left-0 w-1 ${tone.bg}`} />
          <span className="pointer-events-none block truncate font-semibold">{row.clientName}</span>
          {height >= 26 && <span className="pointer-events-none block truncate">{formatStudioTime(row.startsAt, timezone)}–{formatStudioTime(row.endsAt, timezone)}</span>}
          {height >= 46 && <span className="pointer-events-none block truncate text-fg-muted">{row.serviceName}</span>}
        </span>
      </button>;
    })}
  </CalendarColumnFrame>;
}
