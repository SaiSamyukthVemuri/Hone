import { useEffect, useRef, useState, type PointerEvent } from "react";
import { appointmentLanes } from "@/lib/calendar/appointment-lanes";
import { localDateString, localMinutesSinceMidnight, localTimeString, minutesToHHMM, formatClockLabel } from "@/lib/booking/tz";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import { formatStudioTime } from "@/lib/desk/time";
import type { DeskScheduleRow } from "@/lib/desk/read";
import { deskCardTint, type DeskPerson } from "./desk-period";

type TimeColumn = { date: string; person: DeskPerson; heading: string; visits: DeskScheduleRow[] };

/** Minutes since local midnight in the studio's zone, and that local date, for the server's render instant. */
export function studioNow(nowIso: string, timezone: string): { date: string; minutes: number } {
  const now = new Date(nowIso);
  return { date: localDateString(now, timezone), minutes: localMinutesSinceMidnight(localTimeString(now, timezone)) };
}

/** How long a finger rests on a time cell before a touch drag starts, and how far it may wander before the press reads as a scroll instead. */
export const TOUCH_HOLD_MS = 450;
export const TOUCH_SLOP_PX = 10;

/** A quarter can start a booking only if it begins after now in the studio's zone (an opening must start in the future). */
export function quarterAhead(date: string, start: number, now: { date: string; minutes: number }): boolean {
  return date > now.date || (date === now.date && start > now.minutes);
}

export function DeskTimeGrid({ today, nowIso, timezone, columns, bookableIds, onVisit, onBook }: {
  today: string; nowIso: string; timezone: string; columns: TimeColumn[]; bookableIds: string[];
  onVisit: (row: DeskScheduleRow) => void; onBook: (date: string, person: string, time: string, duration?: number) => void;
}) {
  const now = studioNow(nowIso, timezone);
  const drag = useRef<{ key: string; start: number; pointerId: number } | null>(null);
  // Touch drag-to-book is a LONG PRESS then a drag, so it never fights page scrolling: a finger that moves before the hold ends is a scroll (the
  // browser scrolls and cancels the press), and a quick lift is a tap (the cell's own click). Only once the hold completes does the grid take the
  // gesture, and only then is the page's touch scrolling suppressed (the native, non-passive touchmove listener below).
  const hold = useRef<{ key: string; start: number; pointerId: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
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
    return { ...column, cards, lanes: appointmentLanes(cards) };
  });
  const rectangles = layout.flatMap(column => column.cards);
  const firstHour = Math.floor(Math.min(540, ...rectangles.map(v => v.top)) / 60);
  const lastHour = Math.ceil(Math.max(1020, ...rectangles.map(v => v.top + v.height)) / 60);
  const hours = Array.from({ length: lastHour - firstHour }, (_, index) => firstHour + index);
  return <div ref={grid} className="overflow-x-auto rounded-xl border border-line" aria-label="Appointment time grid">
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
      {layout.map(({ date, person, cards, lanes }) => {
        const key = date + person.id;
        const bookable = date >= today && bookableIds.includes(person.id);
        // A range is unavailable when it overlaps a visit or starts at or before now: past time is never offered, by tap or by drag.
        const occupied = (from: number, to: number) => !quarterAhead(date, from, now) || cards.some(card => from < card.top + card.height && to > card.top);
        return <div key={key} className="relative select-none border-l border-line [-webkit-touch-callout:none]"
          onContextMenu={event => { if (hold.current || touchDragging.current) event.preventDefault(); }}
          onPointerDown={event => {
            if (!bookable || !(event.target as HTMLElement).closest("[data-desk-slot]")) return;
            const start = point(event, firstHour, lastHour);
            if (event.pointerType === "mouse") {
              if (event.button !== 0) return;
              drag.current = { key, start, pointerId: event.pointerId };
              event.currentTarget.setPointerCapture(event.pointerId);
              return;
            }
            cancelHold();
            const column = event.currentTarget, pointerId = event.pointerId;
            hold.current = { key, start, pointerId, x: event.clientX, y: event.clientY, timer: setTimeout(() => {
              hold.current = null;
              drag.current = { key, start, pointerId };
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
            const from = Math.min(current.start, end), to = Math.max(current.start, end) + 15;
            setSelection(occupied(from, to) ? null : { key, from, to });
          }}
          onPointerCancel={() => { cancelHold(); endDrag(); }}
          onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) endDrag(); }}
          onPointerUp={event => {
            if (hold.current?.pointerId === event.pointerId) cancelHold(); // a quick lift: the cell's click books it
            const current = drag.current;
            if (current?.key !== key || current.pointerId !== event.pointerId) return;
            // A completed touch drag must not ALSO book the tapped cell through its click.
            if (touchDragging.current) {
              suppressClick.current = true;
              // The click can land on the captured column instead of a cell; never let the flag swallow a later tap.
              setTimeout(() => { suppressClick.current = false; }, 400);
            }
            endDrag();
            const end = point(event, firstHour, lastHour);
            const from = Math.min(current.start, end), to = Math.max(current.start, end) + 15;
            if (!occupied(from, to)) onBook(date, person.id, minutesToHHMM(from), end === current.start ? undefined : to - from);
          }}>
          {hours.map(h => {
            // A touch screen (coarse pointer) gets ONE 60px cell per hour that books its first free future quarter, with a visible mark, since a
            // 15px quarter is below the 44px touch floor and a finger has no hover. A mouse or trackpad keeps the quarter cells and the drag.
            const firstFree = bookable ? [0, 15, 30, 45].map(offset => h * 60 + offset).find(start => !occupied(start, start + 15)) : undefined;
            return <div key={h} className="grid h-[60px] grid-rows-4 border-t border-line">
            {bookable && [0, 15, 30, 45].map(offset => {
              const start = h * 60 + offset;
              // A quarter already past has no control at all (a disabled button would still read as a time the desk could offer).
              if (!quarterAhead(date, start, now)) return <span key={start} aria-hidden="true" className="pointer-coarse:hidden" />;
              return <button key={start} type="button" data-desk-slot disabled={occupied(start, start + 15)}
                className="block w-full pointer-coarse:hidden enabled:hover:bg-sky-100 focus-visible:bg-sky-100"
                aria-label={`Find an opening with ${person.name} on ${date} from ${formatClockLabel(minutesToHHMM(start), "12h")}`}
                onClick={event => {
                  if (suppressClick.current) { suppressClick.current = false; return; }
                  // Mouse gestures are handled by pointer capture; touch and keyboard use the native click.
                  if (typeof PointerEvent === "undefined" || !(event.nativeEvent instanceof PointerEvent) || event.nativeEvent.pointerType !== "mouse" || event.detail === 0) {
                    onBook(date, person.id, minutesToHHMM(start));
                  }
                }} />;
            })}
            {firstFree !== undefined && <button type="button" data-desk-slot data-desk-hour-cell
              className="row-span-4 hidden w-full text-left pointer-coarse:block focus-visible:bg-sky-100"
              aria-label={`Find an opening with ${person.name} on ${date} from ${formatClockLabel(minutesToHHMM(firstFree), "12h")}`}
              onClick={() => {
                if (suppressClick.current) { suppressClick.current = false; return; }
                onBook(date, person.id, minutesToHHMM(firstFree));
              }}>
              <span aria-hidden="true" className="px-2 text-xs text-fg-muted">+ Book</span>
            </button>}
          </div>;
          })}
          {selection?.key === key && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bg-sky-200/70"
            style={{ top: selection.from - firstHour * 60, height: selection.to - selection.from }} />}
          {cards.map(({ row, id, top, height }) => {
            const lane = lanes.get(id)!;
            const description = `${formatStudioTime(row.startsAt, timezone)}–${formatStudioTime(row.endsAt, timezone)} · ${row.clientName} · ${row.serviceName} · ${row.practitionerName}`;
            return <button key={id} type="button" title={description} aria-label={description} onClick={() => onVisit(row)}
              className={`absolute overflow-hidden rounded-md border border-line ${deskCardTint(resolvePractitionerColor(row.practitionerColor ?? person.color).token)} pl-2 pr-1.5 text-left text-xs leading-tight hover:border-fg-muted focus:z-10`}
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
  </div>;
}
