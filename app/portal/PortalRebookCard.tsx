"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { SameDayWarningDialog } from "@/components/booking/SameDayWarningDialog";
import { SAME_DAY_ACK_FIELD, type SameDayWarning } from "@/lib/booking/same-day-shared";
import { useRouter } from "next/navigation";
import {
  buildBookingConfirmationCopy,
  type ConfirmationEmailStatus,
} from "@/lib/booking/confirmation-presentation";
import { formatInZone } from "@/lib/booking/tz";
import { PORTAL_REBOOK_GENERIC_REFUSAL } from "@/lib/portal/rebook-copy";
import { nextCalendarDay } from "@/lib/portal/rebook-dates";
import { PortalPageReload } from "./PortalPageReload";
import { usePageRefreshAfterAction } from "./use-page-refresh-after-action";
import {
  bookAnotherAppointmentAction,
  loadPortalRebookNextAvailableAction,
  loadPortalRebookSlotsAction,
} from "./rebook-actions";

type Service = {
  id: string;
  name: string;
  default_duration_minutes: number;
};

type Slot = { start: string; end: string; startLabel: string };

type Confirmation = {
  startsAt: string;
  whenLabel: string;
  serviceName: string;
  manageUrl: string;
  email: string | null;
  emailStatus: ConfirmationEmailStatus;
  selfService: { cancellation: boolean; reschedule: boolean };
};

export function PortalRebookCard({
  services,
  timezone,
  minDate,
  maxDate,
  studioName,
  pageOwner,
}: {
  pageOwner: string;
  services: readonly Service[];
  timezone: string;
  minDate: string;
  maxDate: string;
  studioName: string;
}) {
  const router = useRouter();

  const [serviceId, setServiceId] = useState<string>(services[0]?.id ?? "");
  const [date, setDate] = useState<string>(minDate);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotLoad, setSlotLoad] = useState<
    "idle" | "loading" | "loaded" | "failed"
  >("loading");
  const dayWasRead = slotLoad === "loaded";
  const [picked, setPicked] = useState<Slot | null>(null);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [noneInHorizon, setNoneInHorizon] = useState(false);
  const [slotReloadNonce, setSlotReloadNonce] = useState(0);
  const [done, setDone] = useState<Confirmation | null>(null);
  const [loadingSlots, startLoadingSlots] = useTransition();
  const [findingNext, startFindingNext] = useTransition();
  const [booking, startBooking] = useTransition();
  const [sameDay, setSameDay] = useState<{ warning: SameDayWarning; slot: Slot } | null>(null);
  const { requestPageRefresh, pageUpdateStale } = usePageRefreshAfterAction(services, booking);

  const submittedRef = useRef(false);

  const inFlight = booking || findingNext;

  const selectionRef = useRef({ serviceId, date });
  useEffect(() => {
    selectionRef.current = { serviceId, date };
  }, [serviceId, date]);

  useEffect(() => {
    if (!serviceId || !date) {
      setSlots([]);
      setPicked(null);
      setSlotLoad("idle");
      setNoneInHorizon(false);
      return;
    }
    let cancelled = false;
    setPicked(null);
    setNoneInHorizon(false);
    setSlotLoad("loading");
    startLoadingSlots(async () => {
      let res: Awaited<ReturnType<typeof loadPortalRebookSlotsAction>> | null = null;
      try {
        res = await loadPortalRebookSlotsAction({ serviceId, date });
      } catch {
        if (cancelled) return;
        setSlots([]);
        setSlotLoad("failed");
        setError(PORTAL_REBOOK_GENERIC_REFUSAL);
        return;
      }
      if (cancelled) return;
      if (!res.ok) {
        if (res.code === "session_expired") {
          router.push("/portal/login");
          return;
        }
        setError(res.error);
        setSlots([]);
        setSlotLoad("failed");
        return;
      }
      setSlots(res.slots);
      setSlotLoad("loaded");
    });
    return () => {
      cancelled = true;
    };
  }, [serviceId, date, slotReloadNonce, router]);

  function onNextAvailable() {
    if (!serviceId) return;
    const fromDate = nextCalendarDay(date);
    if (fromDate === null) return;
    setError(null);
    setNoneInHorizon(false);
    const asked = { serviceId, date };
    startFindingNext(async () => {
      let res: Awaited<
        ReturnType<typeof loadPortalRebookNextAvailableAction>
      > | null = null;
      let rejected = false;
      try {
        res = await loadPortalRebookNextAvailableAction({
          serviceId: asked.serviceId,
          fromDate,
        });
      } catch {
        rejected = true;
      }
      const now = selectionRef.current;
      if (now.serviceId !== asked.serviceId || now.date !== asked.date) return;
      if (rejected || res === null) {
        setError(PORTAL_REBOOK_GENERIC_REFUSAL);
        return;
      }
      if (!res.ok) {
        if (res.code === "session_expired") {
          router.push("/portal/login");
          return;
        }
        setError(res.error);
        return;
      }
      if (res.date == null) {
        setNoneInHorizon(true);
        return;
      }
      setDate(res.date);
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submittedRef.current) return;
    if (inFlight) return;
    if (!picked || !serviceId) {
      setError("Please choose a time first.");
      return;
    }
    send(picked, null);
  }

  function send(chosen: Slot, sameDayAck: string | null) {
    setError(null);
    submittedRef.current = true;

    const fd = new FormData();
    fd.set("serviceId", serviceId);
    fd.set("startsAt", chosen.start);
    fd.set("notes", notes.trim());
    if (sameDayAck) fd.set(SAME_DAY_ACK_FIELD, sameDayAck);
    fd.set("page_owner", pageOwner);

    startBooking(async () => {
      let res: Awaited<ReturnType<typeof bookAnotherAppointmentAction>>;
      try {
        res = await bookAnotherAppointmentAction(fd);
      } catch {
        submittedRef.current = false;
        setError(PORTAL_REBOOK_GENERIC_REFUSAL);
        return;
      }
      if (!res.ok) {
        submittedRef.current = false;
        if ("sameDay" in res) {
          setSameDay({ warning: res.sameDay, slot: chosen });
          return;
        }
        setSameDay(null);
        if (res.code === "session_expired") {
          router.push("/portal/login");
          return;
        }
        setError(res.error);
        if (res.code === "slot_taken") {
          setPicked(null);
          setSlotReloadNonce((n) => n + 1);
        }
        return;
      }
      setSameDay(null);
      setDone({
        startsAt: res.startsAt,
        whenLabel: chosen.startLabel,
        serviceName: res.serviceName,
        manageUrl: res.manageUrl,
        email: res.confirmationEmail,
        emailStatus: res.confirmationEmailStatus,
        selfService: res.selfService,
      });
      if (res.refreshPage) requestPageRefresh();
    });
  }

  if (services.length === 0) return null;

  if (done) {
    const copy = buildBookingConfirmationCopy({
      emailStatus: done.emailStatus,
      email: done.email ?? "the address on file",
      selfService: { ...done.selfService, manageLink: true },
    });
    return (
      <div data-testid="portal-rebook-confirmed" className="flex flex-col gap-3">
        <h3 className="text-[15px] font-medium text-[#0A0A0A]">
          You&rsquo;re booked.
        </h3>
        <p className="text-[14px]" style={{ color: "#3F3F3F" }}>
          {done.serviceName} ·{" "}
          <span data-testid="portal-rebook-confirmed-when">
            {formatInZone(new Date(done.startsAt), timezone, undefined, { dateStyle: "full", timeStyle: "short" })}
          </span>
        </p>
        <ul className="flex flex-col gap-1">
          {copy.steps.map((step) => (
            <li key={step} className="text-[13px]" style={{ color: "#6B6B6B" }}>
              {step}
            </li>
          ))}
        </ul>
        <a
          href={done.manageUrl}
          data-testid="portal-rebook-manage-link"
          className="self-start inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2 text-[14px] font-medium"
          style={{
            border: "1px solid #0A0A0A",
            color: "#0A0A0A",
          }}
        >
          {copy.manageLabel}
        </a>
        <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
          {pageUpdateStale
            ? "Reload the page to see it with your upcoming appointments."
            : "It is now listed with your upcoming appointments."}
        </p>
      </div>
    );
  }

  return (
    <form
      data-testid="portal-rebook"
      onSubmit={submit}
      className="flex flex-col gap-4"
    >
      <div>
        <h3 className="text-[15px] font-medium text-[#0A0A0A]">
          Book another appointment
        </h3>
        <p className="mt-1 text-[13px]" style={{ color: "#6B6B6B" }}>
          You are signed in, so there is nothing to re-enter.
        </p>
      </div>

      <label className="flex flex-col gap-1 text-[13px]">
        <span style={{ color: "#6B6B6B" }}>Service</span>
        <select
          data-testid="portal-rebook-service"
          value={serviceId}
          disabled={inFlight}
          onChange={(e) => {
            setError(null);
            setServiceId(e.target.value);
          }}
          className="border border-neutral-300 px-3 py-2 text-[14px] disabled:opacity-50"
        >
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {s.default_duration_minutes} min
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-[13px]">
        <span style={{ color: "#6B6B6B" }}>Date</span>
        <div className="flex flex-wrap items-center gap-3">
          <input
            data-testid="portal-rebook-date"
            type="date"
            value={date}
            min={minDate}
            max={maxDate}
            disabled={inFlight}
            onChange={(e) => {
              setError(null);
              setDate(e.target.value);
            }}
            className="border border-neutral-300 px-3 py-2 text-[14px] disabled:opacity-50"
          />
          <button
            type="button"
            data-testid="portal-rebook-next-available"
            onClick={onNextAvailable}
            disabled={inFlight || date.length === 0 || noneInHorizon}
            className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#cfd0c8] bg-white px-5 py-2 text-[14px] font-medium disabled:opacity-50"
          >
            {findingNext ? "Looking…" : "Next available"}
          </button>
        </div>
      </label>

      {noneInHorizon && dayWasRead && (
        <p
          data-testid="portal-rebook-none-in-horizon"
          data-horizon-state={slots.length > 0 ? "no-later" : "none-in-window"}
          className="text-[13px]"
          style={{ color: "#3F3F3F" }}
        >
          {slots.length > 0
            ? "No later availability is currently published. Please contact the studio."
            : "No availability within the current booking window. Please check back later or contact the studio."}
        </p>
      )}

      {loadingSlots ? (
        <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
          Loading times…
        </p>
      ) : dayWasRead ? (
        slots.length === 0 ? (
        <p
          data-testid="portal-rebook-no-slots"
          className="text-[13px]"
          style={{ color: "#3F3F3F" }}
        >
          No times are available on that date. Please choose another date.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2" data-testid="portal-rebook-slots">
          {slots.map((s) => {
            const selected = picked?.start === s.start;
            return (
              <button
                key={s.start}
                type="button"
                data-testid="portal-rebook-slot"
                data-slot-start={s.start}
                aria-pressed={selected}
                disabled={inFlight}
                onClick={() => setPicked(s)}
                className="border border-neutral-900 px-4 py-2 text-[13px]"
                style={{
                  backgroundColor: selected ? "#0A0A0A" : "transparent",
                  color: selected ? "#FAFAF7" : "#0A0A0A",
                }}
              >
                {s.startLabel}
              </button>
            );
          })}
        </div>
          )
      ) : null}

      <label className="flex flex-col gap-1 text-[13px]">
        <span style={{ color: "#6B6B6B" }}>
          Anything {studioName} should know? (optional)
        </span>
        <textarea
          data-testid="portal-rebook-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          className="border border-neutral-300 px-3 py-2 text-[14px]"
        />
      </label>

      {error && (
        <p
          data-testid="portal-rebook-error"
          role="alert"
          className="text-[13px]"
          style={{ color: "#8A1C1C" }}
        >
          {error}
        </p>
      )}
      <PortalPageReload error={error} />

      <button
        type="submit"
        data-testid="portal-rebook-submit"
        disabled={inFlight || picked == null}
        className="self-start inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2 text-[14px] font-medium disabled:opacity-50"
        style={{
          backgroundColor: "#0A0A0A",
          color: "#FAFAF7",
        }}
      >
        {booking ? "Booking…" : "Book appointment"}
      </button>
      <SameDayWarningDialog
        warning={sameDay?.warning ?? null}
        audience="client"
        pending={booking}
        onKeepBoth={(ack) => sameDay && send(sameDay.slot, ack)}
        onChooseAnother={() => {
          setSameDay(null);
          setPicked(null);
        }}
      />
    </form>
  );
}
