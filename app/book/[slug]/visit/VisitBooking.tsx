"use client";

import { useSubmissionTransition } from "@/components/use-submission-transition";
import { lostResponse } from "@/lib/actions/action-result";
import { absorbUnconfirmedResponse } from "@/lib/reliability/server-action-transport";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, buttonClasses } from "@/components/ui/button";
import { addDays } from "@/lib/booking/tz";
import type { Slot } from "@/lib/booking/slots";
import { holdPortalSlotAction, loadPortalVisitWeekAction, type PortalVisitWeekResult } from "@/app/portal/rebook-actions";
import { StepCard } from "./VisitShell";
import { PortalPageReload } from "@/app/portal/PortalPageReload";
import { dueTodayLine } from "@/lib/booking/visit-display";

export type VisitService = { id: string; name: string; durationMinutes: number };

function dayParts(date: string) {
  const d = new Date(`${date}T12:00:00Z`);
  return {
    weekday: d.toLocaleDateString("en-CA", { weekday: "short", timeZone: "UTC" }),
    day: d.getUTCDate(),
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
  const [holding, startHolding] = useSubmissionTransition();

  useEffect(() => {
    if (!serviceId) return;
    let live = true;
    startLoading(async () => {
      const r = await loadPortalVisitWeekAction({ serviceId, weekStart }).catch((error) => {
        absorbUnconfirmedResponse(error);
        return { ok: false, code: "unavailable", error: "We couldn’t load times. Check your connection and try again." } as const;
      });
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

  const hasServices = services.length > 0;
  const weekDays = useMemo(() => {
    if (!hasServices) return [];
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDays(weekStart, i);
      return { date, ...dayParts(date) };
    });
  }, [hasServices, weekStart]);

  const service = services.find((s) => s.id === serviceId) ?? null;
  const result = availability?.serviceId === serviceId && availability.weekStart === weekStart
    ? availability.result
    : null;
  const days = result?.ok ? result.days : null;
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
      const r = await holdPortalSlotAction(fd).catch(
        lostResponse("We couldn’t confirm your reservation. Check your connection and visit details before trying again."),
      );
      if (!r.ok) {
        setError(r.error);
        if ("code" in r && r.code === "slot_taken") {
          setPicked(null);
          setReload((n) => n + 1);
        }
        return;
      }
      router.push(`/book/${slug}/visit/finish?hold=${r.holdId}`);
    });
  }

  if (!hasServices) {
    return (
      <StepCard title={firstVisit ? "First-visit bookings aren't available online" : "No services are available online"}>
        <p className="text-sm text-fg-muted">Please contact the studio to arrange your visit.</p>
      </StepCard>
    );
  }

  const selectedLabel = weekDays.find((day) => day.date === date)?.long ?? dayParts(date).long;
  return (
    <fieldset disabled={holding} className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
      <StepCard eyebrow="01 · Treatment" title="Service">
        {services.length === 1 || firstVisit ? (
          <div className="flex items-center justify-between border-t border-line pt-4">
            <div>
              <h3 className="text-[15px] font-semibold">{service?.name}</h3>
              <p className="text-xs text-fg-muted">{service?.durationMinutes} minutes</p>
            </div>
          </div>
        ) : (
          <label className="text-[13px] font-semibold">
            Treatment
            <select
              className="mt-1.5 block min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 font-normal"
              value={serviceId}
              onChange={(e) => {
                setServiceId(e.target.value);
                setError(null);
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
            <Button size="sm" aria-label="Previous week" disabled={weekStart <= today || loading} onClick={() => changeWeek(addDays(weekStart, -7) < today ? today : addDays(weekStart, -7))}>
              ‹
            </Button>
            <strong className="text-sm">
              {weekDays[0]!.long.split(",")[1]?.trim()} to {weekDays[6]!.long.split(",")[1]?.trim()}
            </strong>
            <Button size="sm" aria-label="Next week" disabled={addDays(weekStart, 7) > maxDate || loading} onClick={() => changeWeek(addDays(weekStart, 7))}>
              ›
            </Button>
          </div>
          <span className="text-xs text-fg-muted">{timeZoneLabel}</span>
        </div>
        <div className="grid grid-cols-7 gap-1.5" aria-busy={loading || undefined}>
          {weekDays.map((day) => {
            const has = (days?.find((x) => x.date === day.date)?.slots.length ?? 0) > 0;
            const selected = day.date === date;
            return (
              <button
                key={day.date}
                type="button"
                aria-pressed={selected}
                aria-label={`${day.long}${days && !has ? ", no times" : ""}`}
                disabled={!has}
                onClick={() => {
                  setDate(day.date);
                  setPicked(null);
                }}
                className={buttonClasses({ variant: selected ? "primary" : "secondary", className: "flex-col !px-1 py-2" })}
              >
                <span className="text-[11px]">{day.weekday}</span>
                <span className="text-lg font-bold">{day.day}</span>
              </button>
            );
          })}
        </div>
        <h3 className="text-[15px] font-semibold">{selectedLabel}</h3>
        {result == null || loading ? (
          <p className="text-sm text-fg-muted" role="status">Loading times…</p>
        ) : !result.ok ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-danger-fg" role="alert">{result.error}</p>
            <Button onClick={() => setReload((n) => n + 1)}>Try again</Button>
          </div>
        ) : slots.length === 0 ? (
          <p className="text-sm text-fg-muted">No times this day. Try another day or the next week.</p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {slots.map((slot) => (
              <button
                key={slot.start}
                type="button"
                aria-pressed={picked?.start === slot.start}
                onClick={() => setPicked(slot)}
                className={buttonClasses({ variant: picked?.start === slot.start ? "primary" : "secondary" })}
              >
                {slot.startLabel}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-3 border-t border-line pt-4">
          <p className="text-sm text-fg-muted">
            {service ? `${service.durationMinutes} min · ` : ""}
            {picked ? `${selectedLabel} · ${picked.startLabel}` : "Choose a time to continue."}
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
    </fieldset>
  );
}
