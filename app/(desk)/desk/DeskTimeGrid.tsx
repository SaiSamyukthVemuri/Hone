import { useRef, useState, type PointerEvent } from "react";
import { appointmentLanes } from "@/lib/calendar/appointment-lanes";
import { localDateString, localMinutesSinceMidnight, localTimeString, minutesToHHMM, formatClockLabel } from "@/lib/booking/tz";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import { formatStudioTime } from "@/lib/desk/time";
import type { DeskScheduleRow } from "@/lib/desk/read";
import { type DeskPerson } from "./desk-period";

type TimeColumn = { date: string; person: DeskPerson; heading: string; visits: DeskScheduleRow[] };

/** Minutes since local midnight in the studio's zone, and that local date, for the server's render instant. */
export function studioNow(nowIso: string, timezone: string): { date: string; minutes: number } {
  const now = new Date(nowIso);
  return { date: localDateString(now, timezone), minutes: localMinutesSinceMidnight(localTimeString(now, timezone)) };
}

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
  return <div className="overflow-x-auto rounded-xl border border-line" aria-label="Appointment time grid">
    <div className="grid" style={{ gridTemplateColumns: `3.5rem repeat(${columns.length}, minmax(9rem,1fr))` }}>
      <div />
      {columns.map(({ date, person, heading }) => <div key={date + person.id} className={`flex items-center gap-2 border-l border-line p-2 text-sm font-semibold ${resolvePractitionerColor(person.color).bg} ${resolvePractitionerColor(person.color).text}`}>
        <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full bg-white/70`} />{heading}{heading !== person.name && <span className="text-xs">{person.name}</span>}</div>)}
      <div className="text-right text-xs text-fg-muted">
        {hours.map(h => <div key={h} className="h-[60px] border-t border-line pr-1 pt-1">{formatClockLabel(minutesToHHMM(h * 60), "12h")}</div>)}
      </div>
      {layout.map(({ date, person, cards, lanes }) => {
        const key = date + person.id;
        const color = resolvePractitionerColor(person.color);
        const bookable = date >= today && bookableIds.includes(person.id);
        // A range is unavailable when it overlaps a visit or starts at or before now: past time is never offered, by tap or by drag.
        const occupied = (from: number, to: number) => !quarterAhead(date, from, now) || cards.some(card => from < card.top + card.height && to > card.top);
        return <div key={key} className="relative select-none border-l border-line"
          onPointerDown={event => {
            if (!bookable || event.pointerType !== "mouse" || event.button !== 0 || !(event.target as HTMLElement).closest("[data-desk-slot]")) return;
            drag.current = { key, start: point(event, firstHour, lastHour), pointerId: event.pointerId };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            const current = drag.current;
            if (current?.key !== key || current.pointerId !== event.pointerId) return;
            const end = point(event, firstHour, lastHour);
            const from = Math.min(current.start, end), to = Math.max(current.start, end) + 15;
            setSelection(occupied(from, to) ? null : { key, from, to });
          }}
          onPointerCancel={() => { drag.current = null; setSelection(null); }}
          onLostPointerCapture={() => { drag.current = null; setSelection(null); }}
          onPointerUp={event => {
            const current = drag.current;
            if (current?.key !== key || current.pointerId !== event.pointerId) return;
            drag.current = null;
            setSelection(null);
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
                  // Mouse gestures are handled by pointer capture; touch and keyboard use the native click.
                  if (typeof PointerEvent === "undefined" || !(event.nativeEvent instanceof PointerEvent) || event.nativeEvent.pointerType !== "mouse" || event.detail === 0) {
                    onBook(date, person.id, minutesToHHMM(start));
                  }
                }} />;
            })}
            {firstFree !== undefined && <button type="button" data-desk-slot data-desk-hour-cell
              className="row-span-4 hidden w-full text-left pointer-coarse:block focus-visible:bg-sky-100"
              aria-label={`Find an opening with ${person.name} on ${date} from ${formatClockLabel(minutesToHHMM(firstFree), "12h")}`}
              onClick={() => onBook(date, person.id, minutesToHHMM(firstFree))}>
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
              className="absolute overflow-hidden rounded-md border border-line bg-surface-sunken pl-2 pr-1.5 text-left text-xs leading-tight hover:border-fg-muted focus:z-10"
              style={{ top: top - firstHour * 60, height, left: `calc(${lane.column * 100 / lane.columns}% + 1px)`, width: `calc(${100 / lane.columns}% - 2px)` }}>
              <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${color.bg}`} />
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
