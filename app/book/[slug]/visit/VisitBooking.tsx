"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FOCUS_RING, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { ErrorState } from "@/components/ui/feedback-state";
import { Option, OptionGroup } from "@/components/ui/option";
import { Skeleton } from "@/components/ui/skeleton";
import { addDays } from "@/lib/booking/tz";
import type { Slot } from "@/lib/booking/slots";
import { holdPortalSlotAction, loadPortalVisitWeekAction, type PortalVisitWeekResult } from "@/app/portal/rebook-actions";
import { StepCard } from "./VisitShell";
import { PortalPageReload } from "@/app/portal/PortalPageReload";
import { dueTodayLine } from "@/lib/booking/visit-display";

const TIME_GRID = "grid grid-cols-2 gap-2 sm:grid-cols-3";
const CHOICE = cx("min-h-[44px] cursor-pointer rounded-md border border-line-strong bg-surface text-fg tabular-nums hover:border-neutral-400 aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:text-on-accent disabled:cursor-not-allowed", FOCUS_RING, UI_TRANSITION);
const CARDS_UP_TO = 5;

export type VisitService = { id: string; name: string; durationMinutes: number };

function dayParts(date: string) {
  const d = new Date(`${date}T12:00:00Z`);
  return {
    weekday: d.toLocaleDateString("en-CA", { weekday: "short", timeZone: "UTC" }),
    day: d.getUTCDate(),
    short: d.toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "UTC" }),
    long: d.toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }),
  };
}

export function VisitBooking({
  slug,
  services,
  firstVisit,
  today,
  maxDate,
  timeZoneLabel,
  pageOwner,
}: {
  pageOwner: string;
  slug: string;
  services: VisitService[];
  firstVisit: boolean;
  today: string;
  maxDate: string;
  timeZoneLabel: string;
}) {
  const router = useRouter();
  const [serviceId, setServiceId] = useState(services[0]?.id ?? "");
  const [weekStart, setWeekStart] = useState(today);
  const [availability, setAvailability] = useState<{
    serviceId: string;
    weekStart: string;
    result: PortalVisitWeekResult;
  } | null>(null);
  const [date, setDate] = useState(today);
  const [picked, setPicked] = useState<Slot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, startLoading] = useTransition();
  const [holding, startHolding] = useTransition();

  useEffect(() => {
    if (!serviceId) return;
    let live = true;
    startLoading(async () => {
      const r = await loadPortalVisitWeekAction({ serviceId, weekStart });
      if (!live) return;
      setAvailability({ serviceId, weekStart, result: r });
      if (!r.ok) return;
      const first = r.days.find((d) => d.slots.length > 0);
      setDate((current) => (r.days.some((d) => d.date === current && d.slots.length > 0) ? current : first?.date ?? r.days[0]?.date ?? weekStart));
    });
    return () => {
      live = false;
    };
  }, [serviceId, weekStart, reload]);

  const service = services.find((s) => s.id === serviceId) ?? null;
  const result = availability?.serviceId === serviceId && availability.weekStart === weekStart
    ? availability.result
    : null;
  const days = result?.ok ? result.days : result ? [] : null;
  const slots = days?.find((d) => d.date === date)?.slots ?? [];

  function changeWeek(next: string) {
    setWeekStart(next);
    setDate(next);
    setPicked(null);
    setError(null);
  }

  function reserve() {
    if (!picked || !service || holding) return;
    setError(null);
    const fd = new FormData();
    fd.set("serviceId", service.id);
    fd.set("startsAt", picked.start);
    fd.set("page_owner", pageOwner);
    startHolding(async () => {
      const r = await holdPortalSlotAction(fd);
      if (!r.ok) {
        setError(r.error);
        if (r.code === "slot_taken") {
          setPicked(null);
          setReload((n) => n + 1);
        }
        return;
      }
      router.push(`/book/${slug}/visit/finish?hold=${r.holdId}`);
    });
  }

  if (services.length === 0) {
    return (
      <StepCard title={firstVisit ? "First-visit bookings aren't available online" : "No services are available online"}>
        <p className="text-sm text-fg-muted">Please contact the studio to arrange your visit.</p>
      </StepCard>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
      <StepCard eyebrow="01 · Treatment" title="Service">
        {services.length === 1 || firstVisit ? (
          <div className="flex items-center justify-between border-t border-line pt-4">
            <div>
              <h3 className="text-[15px] font-semibold">{service?.name}</h3>
              <p className="text-xs text-fg-muted">{service?.durationMinutes} minutes</p>
            </div>
          </div>
        ) : services.length <= CARDS_UP_TO ? (
          <OptionGroup legend="Treatment" hideLegend className="grid gap-2">
            {services.map((s) => (
              <Option key={s.id} kind="radio" name="treatment" value={s.id} label={s.name} description={`${s.durationMinutes} min`} checked={s.id === serviceId} onChange={() => { setServiceId(s.id); setPicked(null); }} />
            ))}
          </OptionGroup>
        ) : (
          <label className="text-[13px] font-semibold">
            Treatment
            <select
              className="mt-1.5 block min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 font-normal"
              value={serviceId}
              onChange={(e) => {
                setServiceId(e.target.value);
                setPicked(null);
              }}
            >
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {s.durationMinutes} min
                </option>
              ))}
            </select>
          </label>
        )}
      </StepCard>

      <StepCard eyebrow="02 · Availability" title="Choose a time">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button className="w-11 !px-0" aria-label="Previous week" disabled={weekStart <= today || loading} onClick={() => changeWeek(addDays(weekStart, -7) < today ? today : addDays(weekStart, -7))}>
              ‹
            </Button>
            <strong className="text-sm">
              {dayParts(weekStart).short} to {dayParts(addDays(weekStart, 6)).short}
            </strong>
            <Button className="w-11 !px-0" aria-label="Next week" disabled={addDays(weekStart, 7) > maxDate || loading} onClick={() => changeWeek(addDays(weekStart, 7))}>
              ›
            </Button>
          </div>
          <span className="text-xs text-fg-muted">{timeZoneLabel}</span>
        </div>
        <div className="grid grid-cols-7 gap-1.5" aria-busy={loading || undefined}>
          {Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map((d) => {
            const has = (days?.find((x) => x.date === d)?.slots.length ?? 0) > 0;
            const p = dayParts(d);
            const selected = d === date;
            return (
              <button
                key={d}
                type="button"
                aria-pressed={selected}
                aria-label={`${p.long}${has ? "" : ", no times"}`}
                disabled={!has}
                onClick={() => {
                  setDate(d);
                  setPicked(null);
                }}
                className={cx(CHOICE, "flex flex-col items-center justify-center px-1 py-2 disabled:border-line disabled:bg-transparent disabled:text-fg-muted")}
              >
                <span className="text-[11px]">{p.weekday}</span>
                <span className="text-lg font-bold">{p.day}</span>
              </button>
            );
          })}
        </div>
        <h3 className="text-[15px] font-semibold">{dayParts(date).long}</h3>
        {days == null || loading ? (
          <div role="status" className={TIME_GRID}>
            <span className="sr-only">Loading times…</span>
            {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-11" />)}
          </div>
        ) : result && !result.ok ? (
          <ErrorState title={result.error} retry={{ onRetry: () => setReload((n) => n + 1) }} />
        ) : slots.length === 0 ? (
          <p className="text-sm text-fg-muted">No times this day. Try another day or the next week.</p>
        ) : (
          <div className={TIME_GRID}>
            {slots.map((slot) => (
              <button
                key={slot.start}
                type="button"
                aria-pressed={picked?.start === slot.start}
                onClick={() => setPicked(slot)}
                className={cx(CHOICE, "px-3 text-sm font-medium")}
              >
                {slot.startLabel}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-3 border-t border-line pt-4">
          <p className="flex flex-col gap-0.5">
            <span className={picked ? "text-lg font-medium leading-snug tracking-tight tabular-nums" : "text-sm text-fg-muted"}>
              {picked ? `${dayParts(date).long} · ${picked.startLabel}` : "Choose a time to continue."}
            </span>
            {service && <span className="text-sm text-fg-muted">{service.name} · {service.durationMinutes} min</span>}
          </p>
          <p className="text-sm font-semibold" aria-live="polite">
            {result?.ok ? result.dueLine : dueTodayLine(null)}
          </p>
          <Button variant="primary" disabled={!picked} pending={holding} onClick={reserve}>
            Reserve this time
          </Button>
          <span role="alert" className="text-sm text-danger-fg">{error ?? ""}</span>
          <PortalPageReload error={error} />
        </div>
      </StepCard>
    </div>
  );
}
