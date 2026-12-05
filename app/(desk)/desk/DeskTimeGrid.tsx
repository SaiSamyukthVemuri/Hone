import { appointmentLanes } from "@/lib/calendar/appointment-lanes";
import { localDateString, localMinutesSinceMidnight, localTimeString, minutesToHHMM, formatClockLabel } from "@/lib/booking/tz";
import { formatStudioTime } from "@/lib/desk/time";
import type { DeskScheduleRow } from "@/lib/desk/read";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import type { DeskPerson } from "./desk-period";

// The practitioner's identity colour (DESIGN.md LAW 10: data, never a status). It is never the only cue: every card and row also carries the
// practitioner's name in its accessible label, and the name is printed in the column heading, the filter and the agenda.

/** A dot beside a practitioner's name. A colour the desk has not been told (no visit in this period) draws nothing rather than a wrong colour. */
export function PractitionerSwatch({ person }: { person: DeskPerson }) {
  if (person.color === undefined) return null;
  const color = resolvePractitionerColor(person.color);
  return <span aria-hidden="true" data-practitioner-color={color.token} className={`inline-block h-2 w-2 shrink-0 rounded-full ${color.bg}`} />;
}

/** The left edge of an appointment in its practitioner's colour, the shape the studio calendar's cards use. Its parent must be positioned. */
export function PractitionerStripe({ color }: { color: string | null | undefined }) {
  const resolved = resolvePractitionerColor(color);
  return <span aria-hidden="true" data-practitioner-color={resolved.token} className={`absolute inset-y-0 left-0 w-1 ${resolved.bg}`} />;
}

type TimeColumn = { date: string; person: DeskPerson; heading: string; visits: DeskScheduleRow[] };

/** The first quarter hour strictly after `nowMinutes`: an opening must start in the future. */
export function nextBookableMinute(nowMinutes: number): number {
  return (Math.floor(nowMinutes / 15) + 1) * 15;
}

// A time cell starts a booking only when it could still hold one: a current practitioner, a day that has not ended, and an hour that has a quarter
// still ahead of `now` in the studio's zone. The server still decides; the cell only pre-fills the existing finder.
export function bookableFrom(date: string, hour: number, now: { date: string; minutes: number }): number | null {
  if (date < now.date) return null;
  if (date > now.date) return hour * 60;
  const first = Math.max(hour * 60, nextBookableMinute(now.minutes));
  return first < (hour + 1) * 60 ? first : null;
}

export function DeskTimeGrid({ nowIso, timezone, columns, bookableIds, onVisit, onBook }: {
  nowIso: string; timezone: string; columns: TimeColumn[]; bookableIds: string[];
  onVisit: (row: DeskScheduleRow) => void; onBook: (date: string, person: string, time: string) => void;
}) {
  const nowInstant = new Date(nowIso);
  const now = { date: localDateString(nowInstant, timezone), minutes: localMinutesSinceMidnight(localTimeString(nowInstant, timezone)) };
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
      {columns.map(({ date, person, heading }) => <div key={date + person.id} className="flex items-center gap-2 border-l border-line p-2 text-sm font-semibold">
        <PractitionerSwatch person={person} />{heading}</div>)}
      <div className="text-right text-xs text-fg-muted">
        {hours.map(h => <div key={h} className="h-[60px] border-t border-line pr-1 pt-1">{formatClockLabel(minutesToHHMM(h * 60), "12h")}</div>)}
      </div>
      {layout.map(({ date, person, cards, lanes }) => {
        const bookable = bookableIds.includes(person.id);
        return <div key={date + person.id} className="relative border-l border-line">
          {hours.map(h => {
            const from = bookable ? bookableFrom(date, h, now) : null;
            return <div key={h} className="h-[60px] border-t border-line">
              {from !== null && <button type="button" data-bookable-slot=""
                className="group block h-full w-full text-left hover:bg-surface-sunken focus-visible:bg-surface-sunken"
                aria-label={`Find an opening with ${person.name} on ${date} from ${formatClockLabel(minutesToHHMM(from), "12h")}`}
                onClick={event => {
                  // A pointer press picks the quarter under it (a keyboard press has detail 0 and takes the first); never a quarter already past.
                  const bounds = event.currentTarget.getBoundingClientRect();
                  const quarter = event.detail && bounds.height ? Math.min(3, Math.max(0, Math.floor((event.clientY - bounds.top) * 4 / bounds.height))) : 0;
                  onBook(date, person.id, minutesToHHMM(Math.max(from, h * 60 + 15 * quarter)));
                }}>
                {/* A touch screen has no hover, so an open cell shows a visible mark rather than looking inert. */}
                <span aria-hidden="true" className="hidden px-2 pt-1 text-xs text-fg-muted pointer-coarse:inline-block group-hover:inline-block">+ Book</span>
              </button>}
            </div>;
          })}
          {cards.map(({ row, id, top, height }) => {
            const lane = lanes.get(id)!;
            const description = `${formatStudioTime(row.startsAt, timezone)}–${formatStudioTime(row.endsAt, timezone)} · ${row.clientName} · ${row.serviceName} · ${row.practitionerName}`;
            return <button key={id} type="button" title={description} aria-label={description} onClick={() => onVisit(row)}
              className="absolute overflow-hidden rounded-md border border-line bg-surface-sunken pl-2.5 pr-1.5 text-left text-xs leading-tight hover:border-fg-muted focus:z-10"
              style={{ top: top - firstHour * 60, height, left: `calc(${lane.column * 100 / lane.columns}% + 1px)`, width: `calc(${100 / lane.columns}% - 2px)` }}>
              <PractitionerStripe color={row.practitionerColor} />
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
