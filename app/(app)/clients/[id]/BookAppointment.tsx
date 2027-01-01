"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { SameDayWarningDialog } from "@/components/booking/SameDayWarningDialog";
import { SAME_DAY_ACK_FIELD, type SameDayWarning } from "@/lib/booking/same-day-shared";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  formatServiceLabel,
  groupServicesByModality,
  type ServiceMenuItem,
} from "@/lib/booking/format";
import {
  fetchSlotsForClientBookingAction,
  fetchEligiblePractitionersAction,
  type EligiblePractitioner,
} from "./booking-actions";
import { buttonClasses } from "@/components/ui/button";
import { bookAppointmentForClientAction } from "../../calendar/actions";
import type { TimeFormat } from "@/lib/booking/tz";
import { appointmentStartFromLocal } from "@/lib/booking/local-time-policy";
import { LocalTimeProblem } from "@/components/booking/LocalTimeProblem";

type Slot = { start: string; end: string; startLabel: string };

type Props = {
  clientId: string;
  services: ServiceMenuItem[];
  defaultDate: string;
  timezone: string;
  timeFormat: TimeFormat;
  isOwner: boolean;
  practitionerCapacityEnabled: boolean;
  currentPractitionerId: string;
  currentPractitionerName: string;
  initiallyOpen?: boolean;
};

export function BookAppointment({
  clientId,
  services,
  defaultDate,
  timezone,
  timeFormat,
  isOwner,
  practitionerCapacityEnabled,
  currentPractitionerId,
  currentPractitionerName,
  initiallyOpen = false,
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const firstControlRef = useRef<HTMLSelectElement>(null);
  const deepLinkHandled = useRef(false);
  const [open, setOpen] = useState(initiallyOpen);
  const groups = useMemo(() => groupServicesByModality(services), [services]);
  const firstServiceId = groups[0]?.services[0]?.id ?? "";
  const [serviceId, setServiceId] = useState(firstServiceId);
  const [date, setDate] = useState(defaultDate);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [pickedSlot, setPickedSlot] = useState<Slot | null>(null);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  const [booking, startBooking] = useTransition();
  const [sameDay, setSameDay] = useState<SameDayWarning | null>(null);
  // Constraint: Keep both books exactly what the warning describes, not what the form says by then.
  const askedRef = useRef<FormData | null>(null);
  const [overrideEnabled, setOverrideEnabled] = useState(false);
  const [overrideTime, setOverrideTime] = useState("");
  const [overrideConfirmed, setOverrideConfirmed] = useState(false);
  const [overrideOccurrence, setOverrideOccurrence] = useState<string | null>(null);
  const overrideChoice = appointmentStartFromLocal(date, overrideTime, timezone, timeFormat, overrideOccurrence);
  const overrideTimeValid = overrideChoice?.ok === true;

  const showSelector = isOwner;
  const [eligible, setEligible] = useState<EligiblePractitioner[]>([]);
  const [eligibleError, setEligibleError] = useState<string | null>(null);
  const [target, setTarget] = useState<string>(currentPractitionerId);
  const [loadingPractitioners, startLoadingPractitioners] = useTransition();
  const eligibleReq = useRef(0);
  const slotReq = useRef(0);
  const latestDate = useRef(defaultDate);

  function resolveDefaultTarget(
    list: EligiblePractitioner[],
    current: string,
  ): string {
    if (list.some((p) => p.id === current)) return current;
    if (list.some((p) => p.id === currentPractitionerId)) return currentPractitionerId;
    return list[0]?.id ?? "";
  }

  function loadSlots(nextServiceId: string, nextDate: string, nextTarget: string) {
    setError(null);
    setPickedSlot(null);
    const req = ++slotReq.current;
    if (!nextDate) return setSlots([]);
    startLoading(async () => {
      const r = await fetchSlotsForClientBookingAction({
        serviceId: nextServiceId,
        date: nextDate,
        practitionerId: showSelector ? nextTarget : undefined,
      });
      if (req !== slotReq.current) return;
      if (!r.ok) {
        setError(r.error);
        setSlots([]);
        return;
      }
      setSlots(r.slots);
    });
  }

  function loadForService(nextServiceId: string, nextDate: string) {
    if (!showSelector) {
      loadSlots(nextServiceId, nextDate, currentPractitionerId);
      return;
    }
    const req = ++eligibleReq.current;
    setEligibleError(null);
    startLoadingPractitioners(async () => {
      const r = await fetchEligiblePractitionersAction(nextServiceId);
      if (req !== eligibleReq.current) return;
      if (!r.ok) {
        setEligibleError(r.error);
        setEligible([]);
        setTarget("");
        setSlots([]);
        setPickedSlot(null);
        return;
      }
      const list = r.practitioners;
      setEligible(list);
      const nextTarget = resolveDefaultTarget(list, target);
      setTarget(nextTarget);
      if (!nextTarget) {
        setSlots([]);
        setPickedSlot(null);
        return;
      }
      loadSlots(nextServiceId, latestDate.current, nextTarget);
    });
  }

  useEffect(() => {
    if (!initiallyOpen || deepLinkHandled.current) return;
    deepLinkHandled.current = true;
    if (serviceId && date) loadForService(serviceId, date);
    firstControlRef.current?.focus({ preventScroll: true });
    const next = new URLSearchParams(searchParams.toString());
    next.delete("book");
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the deep link
  }, []);

  function handleOpen() {
    setOpen(true);
    if (serviceId && date) loadForService(serviceId, date);
  }
  function handleClose() {
    if (booking) return;
    askedRef.current = null;
    setSameDay(null);
    setOpen(false);
  }
  function handleService(v: string) {
    setServiceId(v);
    if (v && date) loadForService(v, date);
  }
  function handleDate(v: string) {
    setDate(v);
    latestDate.current = v;
    if (serviceId) loadSlots(serviceId, v, target);
  }
  function handleTarget(v: string) {
    setTarget(v);
    if (serviceId && date) loadSlots(serviceId, date, v);
  }

  const targetValid = !showSelector || eligible.some((p) => p.id === target);
  const overrideActive = isOwner && overrideEnabled;
  const canConfirm =
    targetValid &&
    (overrideActive ? overrideTimeValid && overrideConfirmed : !!pickedSlot);

  const assignedName = showSelector
    ? (eligible.find((p) => p.id === target)?.displayName ?? "")
    : currentPractitionerName;

  function handleConfirm() {
    if (!serviceId || !canConfirm) return;
    setError(null);
    const fd = new FormData();
    fd.set("client_id", clientId);
    fd.set("service_id", serviceId);
    fd.set("notes", notes);
    if (showSelector && target) fd.set("practitioner_id", target);
    if (overrideActive) {
      fd.set("local_date", date);
      fd.set("local_time", overrideTime);
      if (overrideOccurrence) fd.set("local_occurrence", overrideOccurrence);
      fd.set("allow_outside_availability", "true");
    } else {
      if (!pickedSlot) return;
      fd.set("starts_at", pickedSlot.start);
    }
    send(fd);
  }

  function keepBoth(ack: string) {
    const fd = askedRef.current;
    if (!fd) return;
    setError(null);
    fd.set(SAME_DAY_ACK_FIELD, ack);
    send(fd);
  }

  function send(fd: FormData) {
    startBooking(async () => {
      const r = await bookAppointmentForClientAction(fd);
      if (!r.ok && "sameDay" in r) {
        askedRef.current = fd;
        setSameDay(r.sameDay);
        return;
      }
      setSameDay(null);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      router.push(`/calendar/${r.appointmentId}${r.clientEmail ? `?client_email=${r.clientEmail}` : ""}`);
    });
  }

  if (services.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900">
        Add services in Settings → Services to enable booking.
      </div>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={handleOpen}
        className={buttonClasses({ variant: "secondary", className: "gap-1.5 whitespace-nowrap max-sm:px-2" })}
      >
        <svg aria-hidden="true" data-testid="book-appointment-icon" viewBox="0 0 24 24" className="size-3.5 fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]">
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M16 3v4M8 3v4M3 10h18" />
        </svg>
        Book appointment
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-medium">Book appointment</h3>
        <button
          type="button"
          onClick={handleClose}
          disabled={booking}
          className="text-xs text-neutral-500 hover:underline disabled:opacity-50"
        >
          Close
        </button>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Service
          </span>
          <select
            ref={firstControlRef}
            value={serviceId}
            onChange={(e) => handleService(e.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
          >
            {groups.map((group) =>
              groups.length === 1 && group.modality === null ? (
                group.services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatServiceLabel(s)}
                  </option>
                ))
              ) : (
                <optgroup key={group.modality ?? "_other"} label={group.label}>
                  {group.services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatServiceLabel(s)}
                    </option>
                  ))}
                </optgroup>
              ),
            )}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Date
          </span>
          <input
            type="date"
            value={date}
            onChange={(e) => handleDate(e.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
          />
        </label>
      </div>

      {showSelector && (
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Practitioner
          </span>
          {loadingPractitioners ? (
            <p className="text-sm text-neutral-500">Loading practitioners…</p>
          ) : eligibleError ? (
            <p className="text-sm text-red-600 dark:text-red-400">{eligibleError}</p>
          ) : eligible.length === 0 ? (
            <p className="text-sm text-neutral-500">
              No practitioner is set up for this service.
            </p>
          ) : (
            <select
              value={target}
              onChange={(e) => handleTarget(e.target.value)}
              aria-label="Practitioner"
              className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
            >
              {eligible.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                </option>
              ))}
            </select>
          )}
        </label>
      )}

      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Available times
        </span>
        {loading ? (
          <p className="text-sm text-neutral-500">Loading slots…</p>
        ) : slots.length === 0 ? (
          <p className="text-sm text-neutral-500">
            No availability on that date.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {slots.map((slot) => {
              const picked = pickedSlot?.start === slot.start;
              return (
                <button
                  key={slot.start}
                  type="button"
                  onClick={() => setPickedSlot(slot)}
                  className={`rounded-md border px-3 py-1.5 text-sm transition ${
                    picked
                      ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
                      : "border-neutral-300 hover:border-neutral-500 dark:border-neutral-700"
                  }`}
                >
                  {slot.startLabel}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {isOwner && (
        <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={overrideEnabled}
              onChange={(e) => {
                setOverrideEnabled(e.target.checked);
                if (!e.target.checked) setOverrideConfirmed(false);
              }}
              className="h-4 w-4"
            />
            Book outside your normal availability
          </label>
          {overrideEnabled && (
            <div className="flex flex-col gap-2">
              <p className="text-xs text-amber-800 dark:text-amber-300">
                This time is outside your normal availability. Double-booking,
                buffer and time-off rules are still enforced.
              </p>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
                  Time (on {date})
                </span>
                <input
                  type="time"
                  value={overrideTime}
                  onChange={(e) => { setOverrideTime(e.target.value); setOverrideOccurrence(null); }}
                  className="min-h-[44px] max-w-[10rem] rounded-md border border-neutral-300 bg-white px-3 py-2 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
                />
              </label>
              {overrideChoice && !overrideChoice.ok && (
                <LocalTimeProblem
                  problem={overrideChoice}
                  onPick={(option) => {
                    setOverrideTime(option.localTime);
                    setOverrideOccurrence(option.occurrence);
                  }}
                />
              )}
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={overrideConfirmed}
                  onChange={(e) => setOverrideConfirmed(e.target.checked)}
                  className="h-4 w-4"
                />
                I confirm I want to book this out-of-hours time.
              </label>
            </div>
          )}
        </div>
      )}

      <label className="flex flex-col gap-1.5">
        <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Notes (optional)
        </span>
        <textarea
          rows={2}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
        />
      </label>

      <div className="flex flex-col gap-2">
        {assignedName && (
          <p className="text-xs text-neutral-500" data-testid="assigned-practitioner">
            With {assignedName}
          </p>
        )}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => handleConfirm()}
            disabled={!canConfirm || booking}
            className="rounded-md bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            {booking ? "Booking…" : overrideActive ? "Book out-of-hours" : "Confirm"}
          </button>
          {error && (
            <span className="text-sm text-red-600 dark:text-red-400">{error}</span>
          )}
        </div>
      </div>
      <SameDayWarningDialog
        warning={sameDay}
        pending={booking}
        onKeepBoth={keepBoth}
        onChooseAnother={() => {
          setSameDay(null);
          setPickedSlot(null);
        }}
      />
    </div>
  );
}
