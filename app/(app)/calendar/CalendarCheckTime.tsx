"use client";

import { useEffect, useRef, useState } from "react";
import { ContentSwap } from "@/components/motion/content-swap";
import { Button } from "@/components/ui/button";
import { ErrorState, SuccessState } from "@/components/ui/feedback-state";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { formatClockLabel, localDayOfWeek, type TimeFormat } from "@/lib/booking/tz";
import type { CalendarRebookSource } from "@/lib/calendar/rebook-source";
import { monthDayLabel, weekdayLabel } from "./calendar-format";
import type { CalendarOpening, FindTimeService } from "./CalendarFindTime";
import { checkCalendarTimeAction, type CheckedTime } from "./check-time-actions";
import type { PickedTime } from "./check-time-context";

export type CheckTimeStart = { serviceId: string; practitionerId: string; date: string };

const dayLabel = (date: string) => `${weekdayLabel(localDayOfWeek(new Date(`${date}T12:00:00Z`), "UTC"))}, ${monthDayLabel(date)}`;

export function CheckTimeBanner({ canPick, onCancel }: { canPick: boolean; onCancel: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line-strong bg-surface-sunken px-3 py-2 text-sm">
      <span>{canPick ? "Choose the time you want to check on the calendar." : "Open a day or a week, then choose the time you want to check."}</span>
      <Button size="sm" onClick={onCancel}>Cancel</Button>
    </div>
  );
}

export function CalendarCheckTime({
  services, practitioners, isOwner, viewerId, shownIds, today, anchorDate, timeFormat, rebook, start, canPick, onPickOnCalendar, onLeave, onSelect, onBack,
}: {
  services: ReadonlyArray<FindTimeService>;
  practitioners: ReadonlyArray<{ id: string; name: string }>;
  isOwner: boolean;
  viewerId: string;
  shownIds: ReadonlyArray<string>;
  today: string;
  anchorDate: string;
  timeFormat: TimeFormat;
  rebook?: CalendarRebookSource | null;
  start: CheckTimeStart | null;
  canPick: boolean;
  onPickOnCalendar: (onPick: (time: PickedTime) => void) => void;
  onLeave: () => void;
  onSelect: (opening: CalendarOpening) => void;
  onBack: () => void;
}) {
  const people = isOwner ? practitioners : practitioners.filter((p) => p.id === viewerId);
  const onlyShown = shownIds.length === 1 ? shownIds[0] : undefined;
  const known = (...ids: Array<string | null | undefined>) => ids.find((id) => people.some((p) => p.id === id));
  const offered = (id: string | null | undefined) => services.find((s) => s.id === id)?.id;
  const [serviceId, setServiceId] = useState(() => start ? offered(start.serviceId) ?? "" : offered(rebook?.serviceId) ?? services[0]?.id ?? "");
  const [person, setPerson] = useState(() => known(start?.practitionerId, rebook?.practitionerId, onlyShown) ?? (people.length === 1 ? people[0]!.id : ""));
  const [date, setDate] = useState(start?.date || (anchorDate > today ? anchorDate : today));
  const [time, setTime] = useState("");
  const [result, setResult] = useState<CheckedTime | null>(null);
  const [checking, setChecking] = useState(false);
  const request = useRef(0);
  const answer = useRef<HTMLDivElement>(null);
  const ready = Boolean(serviceId && person && date && time);
  const missing = !serviceId ? "service" : !person ? "practitioner" : null;

  function changed() {
    request.current += 1;
    setResult(null);
    setChecking(false);
  }

  async function check(ask: { serviceId: string; practitionerId: string; date: string; localTime: string }) {
    changed();
    const current = request.current;
    setChecking(true);
    let next: CheckedTime;
    try {
      next = await checkCalendarTimeAction(ask);
    } catch {
      next = { ok: false, error: "Could not check this time. Please try again." };
    }
    if (request.current !== current) return;
    setResult(next);
    setChecking(false);
  }

  function takePick(picked: PickedTime) {
    const practitionerId = known(picked.practitionerId ?? onlyShown) ?? person;
    setPerson(practitionerId);
    setDate(picked.date);
    setTime(picked.localTime);
    if (serviceId && practitionerId) void check({ serviceId, practitionerId, date: picked.date, localTime: picked.localTime });
    else changed();
  }
  const latestTakePick = useRef(takePick);
  useEffect(() => { latestTakePick.current = takePick; });
  useEffect(() => () => {
    request.current += 1;
    onLeave();
  }, [onLeave]);
  useEffect(() => {
    if (result) answer.current?.scrollIntoView?.({ block: "nearest" });
  }, [result]);

  const again = () => void check({ serviceId, practitionerId: person, date, localTime: time });

  return (
    <section aria-label="Check a time" className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">Check a time</h2>
        <p className="text-xs text-fg-muted">See why a time cannot be booked, and the nearest one that can.</p>
      </div>
      {services.length === 0 ? <p className="text-sm text-fg-muted">No active services to book.</p> : (
        <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); if (ready) again(); }}>
          <FieldLabel label="Service">
            <select required className={fieldControlClass()} value={serviceId} onChange={(e) => { changed(); setServiceId(e.target.value); }}>
              {!serviceId && <option value="">Choose a service</option>}
              {services.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.default_duration_minutes} min</option>)}
            </select>
          </FieldLabel>
          <FieldLabel label="Practitioner">
            <select required className={fieldControlClass()} value={person} disabled={!isOwner} onChange={(e) => { changed(); setPerson(e.target.value); }}>
              {!person && <option value="">Choose a practitioner</option>}
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </FieldLabel>
          <FieldLabel label="Date">
            <input type="date" required value={date} className={fieldControlClass()} onChange={(e) => { changed(); setDate(e.target.value); }} />
          </FieldLabel>
          <FieldLabel label="Time">
            <input type="time" required value={time} className={fieldControlClass()} onChange={(e) => { changed(); setTime(e.target.value); }} />
          </FieldLabel>
          {time && missing && <p className="text-xs text-fg-muted">Choose a {missing} to check this time.</p>}
          {canPick && <Button size="sm" onClick={() => onPickOnCalendar((picked) => latestTakePick.current(picked))}>Choose on the calendar</Button>}
          <Button type="submit" size="sm" variant="primary" pending={checking} busyLabel="Checking…" disabled={!ready}>Check this time</Button>
        </form>
      )}
      <div ref={answer}><ContentSwap aria-live="polite" swapKey={result ? "result" : "none"}>
        {result && !result.ok && <ErrorState title={result.error} retry={{ onRetry: again }} />}
        {result?.ok && result.bookable && (
          <SuccessState title={`${formatClockLabel(result.opening.localTime, timeFormat)} can be booked`}
            description={`${dayLabel(result.opening.date)} with ${result.opening.practitionerName}`}
            action={<Button size="sm" onClick={() => onSelect(result.opening)}>Show on calendar</Button>} />
        )}
        {result?.ok && !result.bookable && (
          <div className="space-y-4">
            <div className="space-y-3 border-l-2 border-data-attention pl-3">
              <h3 className="text-xs font-medium text-fg-muted">Why {formatClockLabel(time, timeFormat)} on {dayLabel(date)} cannot be booked</h3>
              <ul className="space-y-3">
                {result.reasons.map((reason, i) => (
                  <li key={i} className="space-y-0.5 text-sm">
                    <p className="font-semibold">{reason.title}</p>
                    <p className="text-fg-muted">{reason.detail}</p>
                  </li>
                ))}
              </ul>
            </div>
            {result.nearest && (
              <div className="space-y-2">
                <h3 className="text-xs font-medium text-fg-muted">Nearest time you can book</h3>
                <p className="text-base font-semibold tabular-nums">
                  {formatClockLabel(result.nearest.localTime, timeFormat)}
                  <span className="block text-sm font-normal text-fg-muted">{dayLabel(result.nearest.date)} with {result.nearest.practitionerName}</span>
                </p>
                <Button size="sm" fullWidth onClick={() => onSelect(result.nearest!)}>Show on calendar</Button>
              </div>
            )}
            {!result.nearest && result.searchedThrough && (
              <p className="text-sm text-fg-muted">No time can be booked through {dayLabel(result.searchedThrough)}.</p>
            )}
            {result.ownerMayOverride && (
              <p className="text-xs text-fg-muted">
                As the owner you can still book this time. Turn on “Outside your regular availability” in the booking panel. A time that is already taken is always refused.
              </p>
            )}
          </div>
        )}
      </ContentSwap></div>
      <Button size="sm" variant="quiet" onClick={onBack}>Back to Find time</Button>
    </section>
  );
}
