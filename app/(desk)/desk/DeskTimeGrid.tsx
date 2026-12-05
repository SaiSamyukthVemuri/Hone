import { useEffect, useRef, useState, type PointerEvent } from "react";
import { appointmentLanes } from "@/lib/calendar/appointment-lanes";
import { localDateString, localMinutesSinceMidnight, localTimeString, minutesToHHMM, formatClockLabel } from "@/lib/booking/tz";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import { formatStudioTime } from "@/lib/desk/time";
import type { DeskScheduleRow } from "@/lib/desk/read";
import { deskCardTint, type DeskPerson } from "./desk-period";

type TimeColumn = { date: string; person: DeskPerson; heading: string; visits: DeskScheduleRow[] };

/** The server's candidate starts for this view (receptionist_find_openings_v2 for the default service), as studio-local minutes keyed by
 * `${date}|${practitionerId}`. Until it answers, or when it fails or is cut short, the grid says so and points to Find time. */
export type GridStarts = { status: "loading" | "ready" | "failed" | "limited"; starts: Record<string, number[]> };
export const gridStartsKey = (date: string, practitionerId: string) => `${date}|${practitionerId}`;

/** Minutes since local midnight in the studio's zone, and that local date, for the server's render instant. */
export function studioNow(nowIso: string, timezone: string): { date: string; minutes: number } {
  const now = new Date(nowIso);
  return { date: localDateString(now, timezone), minutes: localMinutesSinceMidnight(localTimeString(now, timezone)) };
}

/** How long a finger rests on a time cell before a touch drag starts, and how far it may wander before the press reads as a scroll instead. */
export const TOUCH_HOLD_MS = 450;
export const TOUCH_SLOP_PX = 10;

/** A drag pressed on the cell that starts at `cell` and released over the quarter `end` runs from the cell's start (a server candidate) to the end
 * of the later quarter, so its length picks the service. A drag upward starts at the released quarter instead, and the drawer re-checks it. */
export function dragRange(cell: number, end: number): { from: number; to: number } {
  return { from: Math.min(cell, end), to: Math.max(cell + 15, end + 15) };
}

/** A quarter can start a booking only if it begins after now in the studio's zone (an opening must start in the future). */
export function quarterAhead(date: string, start: number, now: { date: string; minutes: number }): boolean {
  return date > now.date || (date === now.date && start > now.minutes);
}

export function DeskTimeGrid({ today, nowIso, timezone, columns, bookableIds, openings, onVisit, onBook }: {
  today: string; nowIso: string; timezone: string; columns: TimeColumn[]; bookableIds: string[]; openings: GridStarts;
  onVisit: (row: DeskScheduleRow) => void; onBook: (date: string, person: string, time: string, duration?: number) => void;
}) {
  const now = studioNow(nowIso, timezone);
  // `start` is the pressed cell's own start (a server candidate); `press` is the quarter under the pointer when it went down, so a release over
  // the same quarter is a click on that cell, never a range.
  const drag = useRef<{ key: string; start: number; press: number; pointerId: number } | null>(null);
  // Touch drag-to-book is a LONG PRESS then a drag, so it never fights page scrolling: a finger that moves before the hold ends is a scroll (the
  // browser scrolls and cancels the press), and a quick lift is a tap (the cell's own click). Only once the hold completes does the grid take the
  // gesture, and only then is the page's touch scrolling suppressed (the native, non-passive touchmove listener below).
  const hold = useRef<{ key: string; start: number; press: number; pointerId: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const touchDragging = useRef(false);
  const suppressClick = useRef(false);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = grid.current;
    if (!element) return;
    const stopScroll = (event: TouchEvent) => { if (touchDragging.current && event.cancelable) event.preventDefault(); };
    element.addEventListener("touchmove", stopScroll, { passive: false });
    return () => element.removeEventListener("touchmove", stopScroll);
  }, []);
  useEffect(() => () => { if (hold.current) clearTimeout(hold.current.timer); }, []);
  function cancelHold() {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  }
  function endDrag() {
    drag.current = null;
    touchDragging.current = false;
    setSelection(null);
  }
  const [selection, setSelection] = useState<{ key: string; from: number; to: number } | null>(null);
  function point(event: PointerEvent<HTMLElement>, firstHour: number, lastHour: number) {
    const y = event.clientY - event.currentTarget.getBoundingClientRect().top;
    return Math.max(firstHour * 60, Math.min(lastHour * 60 - 15, firstHour * 60 + Math.floor(y / 15) * 15));
  }
  const layout = columns.map(column => {
    const cards = column.visits.map(row => {
      const start = new Date(row.startsAt), end = new Date(row.endsAt);
      const top = localDateString(start, timezone) < column.date ? 0 : localMinutesSinceMidnight(localTimeString(start, timezone));
      const bottom = localDateString(end, timezone) > column.date ? 1440 : localMinutesSinceMidnight(localTimeString(end, timezone));
      // Across the repeated fall-back hour an end clock can precede its start.
      const minutes = bottom > top ? bottom - top : Math.max(1, (end.getTime() - start.getTime()) / 60_000);
      return { row, id: row.appointmentId, top, height: Math.min(1440 - top, minutes) };
    });
    const bookable = column.date >= today && bookableIds.includes(column.person.id);
    const candidates = bookable ? [...new Set(openings.starts[gridStartsKey(column.date, column.person.id)] ?? [])].sort((a, b) => a - b) : [];
    return { ...column, cards, lanes: appointmentLanes(cards), bookable, candidates };
  });
  const rectangles = layout.flatMap(column => column.cards);
  const offeredStarts = layout.flatMap(column => column.candidates);
  const firstHour = Math.floor(Math.min(540, ...rectangles.map(v => v.top), ...offeredStarts) / 60);
  const lastHour = Math.ceil(Math.max(1020, ...rectangles.map(v => v.top + v.height), ...offeredStarts.map(start => start + 60)) / 60);
  const hours = Array.from({ length: lastHour - firstHour }, (_, index) => firstHour + index);
  // One line that is always there (so nothing below it jumps): quiet while the times load, and a pointer to Find time when they cannot be shown.
  const note = openings.status === "loading" ? "Loading bookable times…"
    : openings.status === "ready" ? "" : openings.status === "limited" ? "Some bookable times are not shown here. Use Find time to see them all."
      : "Bookable times could not be shown here. Use Find time.";
  return <div className="space-y-1">
  <p role="status" className="min-h-5 text-xs text-fg-muted">{note}</p>
  <div ref={grid} className="overflow-x-auto rounded-xl border border-line" aria-label="Appointment time grid" aria-busy={openings.status === "loading"}>
    <div className="grid" style={{ gridTemplateColumns: `3.5rem repeat(${columns.length}, minmax(9rem,1fr))` }}>
      <div />
      {columns.map(({ date, person, heading }) => {
        // An unknown colour (the desk has not been told it) draws a plain heading, never the near-black fallback.
        const known = person.color !== undefined;
        const tone = resolvePractitionerColor(person.color);
        return <div key={date + person.id} data-practitioner-color={known ? tone.token : undefined}
          className={`flex items-center gap-2 border-l border-line p-2 text-sm font-semibold ${known ? `${tone.bg} ${tone.text}` : "bg-surface-sunken"}`}>
        {known && <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full bg-white/70`} />}{heading}{heading !== person.name && <span className="text-xs">{person.name}</span>}</div>;
      })}
      <div className="text-right text-xs text-fg-muted">
        {hours.map(h => <div key={h} className="h-[60px] border-t border-line pr-1 pt-1">{formatClockLabel(minutesToHHMM(h * 60), "12h")}</div>)}
      </div>
      {layout.map(({ date, person, cards, lanes, bookable, candidates }) => {
        const key = date + person.id;
        // A range is unavailable when it overlaps a visit or starts at or before now: past time is never offered, by tap or by drag.
        const occupied = (from: number, to: number) => !quarterAhead(date, from, now) || cards.some(card => from < card.top + card.height && to > card.top);
        return <div key={key} className="relative select-none border-l border-line [-webkit-touch-callout:none]"
          onContextMenu={event => { if (hold.current || touchDragging.current) event.preventDefault(); }}
          onPointerDown={event => {
            const cell = bookable ? (event.target as HTMLElement).closest<HTMLElement>("[data-desk-start]") : null;
            if (!cell) return;
            const start = Number(cell.dataset.deskStart), press = point(event, firstHour, lastHour);
            if (event.pointerType === "mouse") {
              if (event.button !== 0) return;
              drag.current = { key, start, press, pointerId: event.pointerId };
              event.currentTarget.setPointerCapture(event.pointerId);
              return;
            }
            cancelHold();
            const column = event.currentTarget, pointerId = event.pointerId;
            hold.current = { key, start, press, pointerId, x: event.clientX, y: event.clientY, timer: setTimeout(() => {
              hold.current = null;
              drag.current = { key, start, press, pointerId };
              touchDragging.current = true;
              try { column.setPointerCapture(pointerId); } catch { /* the finger already lifted */ }
              setSelection(occupied(start, start + 15) ? null : { key, from: start, to: start + 15 });
            }, TOUCH_HOLD_MS) };
          }}
          onPointerMove={event => {
            const pending = hold.current;
            if (pending?.pointerId === event.pointerId
              && Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > TOUCH_SLOP_PX) cancelHold();
            const current = drag.current;
            if (current?.key !== key || current.pointerId !== event.pointerId) return;
            const end = point(event, firstHour, lastHour);
            const { from, to } = end === current.press ? { from: current.start, to: current.start + 15 } : dragRange(current.start, end);
            setSelection(occupied(from, to) ? null : { key, from, to });
          }}
          onPointerCancel={() => { cancelHold(); endDrag(); }}
          // Only the column's OWN capture loss ends a drag: when a held touch moves capture from the pressed cell to the column, the cell's
          // lostpointercapture bubbles here, and that handoff must not end the drag it starts.
          onLostPointerCapture={event => { if (event.target === event.currentTarget && drag.current?.pointerId === event.pointerId) endDrag(); }}
          onPointerUp={event => {
            if (hold.current?.pointerId === event.pointerId) cancelHold(); // a quick lift: the cell's click books it
            const current = drag.current;
            if (current?.key !== key || current.pointerId !== event.pointerId) return;
            // This press (a mouse click or drag, or a held touch drag) books here, so the click the browser sends after it must not book again.
            // The flag records the gesture this grid handled; the click's own pointerType is not evidence (WebKit's tap ends in a click that
            // says "mouse" with no mouse press before it).
            suppressClick.current = true;
            // The click can land on the captured column instead of a cell; never let the flag swallow a later tap.
            setTimeout(() => { suppressClick.current = false; }, 400);
            endDrag();
            const end = point(event, firstHour, lastHour);
            if (end === current.press) {
              // A click without a drag books the pressed cell's start, checked exactly as the cell was offered (and as a tap or a key press is).
              if (!occupied(current.start, current.start + 15)) onBook(date, person.id, minutesToHHMM(current.start));
              return;
            }
            const { from, to } = dragRange(current.start, end);
            if (!occupied(from, to)) onBook(date, person.id, minutesToHHMM(from), to - from);
          }}>
          {hours.map(h => <div key={h} aria-hidden="true" className="h-[60px] border-t border-line" />)}
          {candidates.filter(start => !occupied(start, start + 15)).map((start, index, offered) => {
            // One cell per server candidate start (receptionist_book_opening books only those: hourly from the practitioner's opening, plus the
            // starts next to other bookings), never an assumed :00. The default service decides which starts these are; the drawer re-checks the
            // chosen service and range. A cell is its slot's own band: it runs to the next start, or to the first appointment card below it,
            // and at most an hour, so it never reaches into a neighbour or under a card (a tap lands on the start it shows). Starts 15 minutes
            // apart get 15px bands, each its own target, marked "+" where "+ Book" does not fit. Cards also rest above the cells (z-2 against a
            // hovered or focused cell's z-1).
            const next = Math.min(offered[index + 1] ?? start + 60, start + 60, ...cards.map(card => card.top).filter(top => top > start));
            return <button key={start} type="button" data-desk-slot data-desk-start={start}
              className="group absolute inset-x-0 border-t border-dashed border-line/60 text-left hover:z-[1] hover:bg-sky-100 focus-visible:z-[1] focus-visible:bg-sky-100"
              style={{ top: start - firstHour * 60, height: next - start }}
              aria-label={`Find an opening with ${person.name} on ${date} from ${formatClockLabel(minutesToHHMM(start), "12h")}`}
              onClick={() => {
                // A press the pointer gesture already booked is skipped once; a tap, a keyboard press, or any click no gesture handled books here.
                if (suppressClick.current) { suppressClick.current = false; return; }
                onBook(date, person.id, minutesToHHMM(start));
              }}>
              <span aria-hidden="true" className="hidden px-2 text-xs leading-none text-fg-muted pointer-coarse:inline-block group-hover:inline-block">
                {next - start >= 24 ? "+ Book" : "+"}</span>
            </button>;
          })}
          {selection?.key === key && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bg-sky-200/70"
            style={{ top: selection.from - firstHour * 60, height: selection.to - selection.from }} />}
          {cards.map(({ row, id, top, height }) => {
            const lane = lanes.get(id)!;
            const description = `${formatStudioTime(row.startsAt, timezone)}–${formatStudioTime(row.endsAt, timezone)} · ${row.clientName} · ${row.serviceName} · ${row.practitionerName}`;
            return <button key={id} type="button" title={description} aria-label={description} onClick={() => onVisit(row)}
              className={`absolute z-[2] overflow-hidden rounded-md border border-line ${deskCardTint(resolvePractitionerColor(row.practitionerColor ?? person.color).token)} pl-2 pr-1.5 text-left text-xs leading-tight hover:border-fg-muted focus:z-10`}
              style={{ top: top - firstHour * 60, height, left: `calc(${lane.column * 100 / lane.columns}% + 1px)`, width: `calc(${100 / lane.columns}% - 2px)` }}>
              <span aria-hidden="true" data-practitioner-color={resolvePractitionerColor(row.practitionerColor ?? person.color).token}
                className={`absolute inset-y-0 left-0 w-1 ${resolvePractitionerColor(row.practitionerColor ?? person.color).bg}`} />
              <span className="block truncate font-semibold">{row.clientName}</span>
              {height >= 26 && <span className="block truncate">{formatStudioTime(row.startsAt, timezone)}–{formatStudioTime(row.endsAt, timezone)}</span>}
              {height >= 46 && <span className="block truncate text-fg-muted">{row.serviceName}</span>}
            </button>;
          })}
        </div>;
      })}
    </div>
  </div>
  </div>;
}
