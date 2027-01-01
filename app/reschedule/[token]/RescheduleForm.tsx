"use client";

import { absorbUnconfirmedResponse } from "@/lib/reliability/server-action-transport";
import { lostResponse } from "@/lib/actions/action-result";
import { useEffect, useRef, useState, useTransition } from "react";
import { useSubmissionTransition } from "@/components/use-submission-transition";
import { todayInTz } from "@/lib/booking/tz";
import { useEarlyAnswer } from "@/lib/forms/early-answers";
import { OnlyOnceStarted } from "@/components/forms/only-once-started";
import {
  fetchNextAvailableDateForRescheduleAction,
  fetchRescheduleSlotsAction,
  rescheduleAppointmentViaTokenAction,
} from "./actions";

function formatLocalDate(localDate: string): string {
  const [y, m, d] = localDate.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return localDate;
  }
  const date = new Date(y, m - 1, d);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
}

function addOneDayLocal(localDate: string): string {
  const [y, m, d] = localDate.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return localDate;
  }
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + 1);
  const yy = String(date.getFullYear()).padStart(4, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

type Slot = { start: string; end: string; startLabel: string };

type Props = {
  token: string;
  durationMinutes: number;
  studioTimezone: string;
  studioPublicBookingHorizonMonths: number;
  requiresAcknowledgement: boolean;
  presentedPolicyHash: string | null;
};

function horizonInStudio(
  tz: string,
  months: number,
): { min: string; max: string } {
  const safeMonths =
    Number.isInteger(months) && months >= 1 && months <= 12 ? months : 3;
  const min = todayInTz(tz);
  const [y, m, d] = min.split("-").map(Number);
  const noon = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  noon.setUTCDate(noon.getUTCDate() + safeMonths * 31);
  const max = `${noon.getUTCFullYear()}-${String(noon.getUTCMonth() + 1).padStart(2, "0")}-${String(noon.getUTCDate()).padStart(2, "0")}`;
  return { min, max };
}

export function rescheduleBlockedReason({
  picked,
  requiresAcknowledgement,
  acknowledged,
}: {
  picked: boolean;
  requiresAcknowledgement: boolean;
  acknowledged: boolean;
}): string | null {
  if (!picked) return "Pick a time first.";
  if (requiresAcknowledgement && !acknowledged) {
    return "Please review and acknowledge the appointment policies before rescheduling.";
  }
  return null;
}

const BLOCKED_HINT_ID = "reschedule-submit-blocked";

export function RescheduleForm({
  token,
  studioTimezone,
  studioPublicBookingHorizonMonths,
  requiresAcknowledgement,
  presentedPolicyHash,
}: Props) {
  const detailsHref = `/manage/${encodeURIComponent(token)}`;
  const horizon = horizonInStudio(
    studioTimezone,
    studioPublicBookingHorizonMonths,
  );
  const [date, setDate] = useState(horizon.min);
  const [slots, setSlots] = useState<Slot[] | null>([]);
  const [slotsRetry, setSlotsRetry] = useState(0);
  const [picked, setPicked] = useState<Slot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    when: string;
    manageUrl: string;
    portalUrl: string | null;
    emailStatus: "sent" | "failed" | "disabled";
  } | null>(null);
  const [loadingSlots, startLoading] = useTransition();
  const [submitting, startSubmitting] = useSubmissionTransition();
  const [acknowledged, setAcknowledged] = useState(false);
  const earlyDate = useEarlyAnswer<HTMLInputElement>((box) => setDate(box.value));
  const [findingNext, startFindingNext] = useTransition();
  const [noneInHorizon, setNoneInHorizon] = useState(false);
  const nextSearchRevision = useRef(0);

  function chooseDay(day: string) {
    nextSearchRevision.current += 1;
    setPicked(null);
    setDate(day);
  }

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setPicked(null);
    setNoneInHorizon(false);
    if (!date) {
      setSlots([]);
      return;
    }
    startLoading(async () => {
      let r;
      try {
        r = await fetchRescheduleSlotsAction({ token, date });
      } catch (error) {
        if (cancelled) return;
        absorbUnconfirmedResponse(error);
        setSlots(null);
        setError("We couldn’t load times. Check your connection and try again.");
        return;
      }
      if (cancelled) return;
      if (!r.ok) {
        setError(r.error);
        setSlots(null);
        return;
      }
      setSlots(r.slots);
    });
    return () => {
      cancelled = true;
    };
  }, [token, date, slotsRetry]);

  useEffect(() => {
    return () => { nextSearchRevision.current += 1; };
  }, [token]);

  function onFindNext() {
    const revision = ++nextSearchRevision.current;
    setError(null);
    setNoneInHorizon(false);
    const startFrom = addOneDayLocal(date);
    startFindingNext(async () => {
      let r;
      try {
        r = await fetchNextAvailableDateForRescheduleAction({
          token,
          fromDate: startFrom,
        });
      } catch (error) {
        if (revision !== nextSearchRevision.current) return;
        absorbUnconfirmedResponse(error);
        setError("We couldn’t check later dates. Check your connection and try again.");
        return;
      }
      if (revision !== nextSearchRevision.current) return;
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (r.date == null) {
        setNoneInHorizon(true);
        return;
      }
      setDate(r.date);
    });
  }

  const blockedReason = rescheduleBlockedReason({
    picked: picked !== null,
    requiresAcknowledgement,
    acknowledged,
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!picked) {
      setError("Pick a time first.");
      return;
    }
    if (requiresAcknowledgement && !acknowledged) {
      setError(
        "Please review and acknowledge the appointment policies before rescheduling.",
      );
      return;
    }
    setError(null);
    const fd = new FormData();
    fd.set("token", token);
    fd.set("starts_at", picked.start);
    if (requiresAcknowledgement) {
      fd.set("acknowledged_policy", "true");
      if (presentedPolicyHash) {
        fd.set("presented_policy_hash", presentedPolicyHash);
      }
    }
    startSubmitting(async () => {
      const r = await rescheduleAppointmentViaTokenAction(fd).catch(
        lostResponse("We couldn’t confirm the new time. Check your connection and appointment details before trying again."),
      );
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setDone({
        when: picked.startLabel,
        manageUrl: r.manageUrl,
        portalUrl: r.portalUrl,
        emailStatus: r.confirmationEmailStatus,
      });
    });
  }

  if (done) {
    const body =
      done.emailStatus === "sent"
        ? "Your new appointment is set, and a confirmation email has been sent."
        : done.emailStatus === "failed"
          ? "Your appointment moved successfully, but we couldn't send the confirmation email. Use the link below to manage your new appointment."
          : "Your appointment moved successfully. Use the link below to manage your new appointment.";

    return (
      <div className="flex flex-col gap-4">
        <h2
          className="font-[var(--font-fraunces)] text-[28px] font-bold leading-tight"
          style={{ letterSpacing: "-0.02em" }}
        >
          You&rsquo;re rescheduled.
        </h2>
        <p className="text-[16px] leading-relaxed text-[#0A0A0A]">{body}</p>

        <a
          href={done.manageUrl}
          className="self-start inline-flex min-h-12 items-center justify-center rounded-full px-6 py-3 text-[14px] font-medium"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FFFFFF",
          }}
        >
          Manage new appointment
        </a>

        {done.portalUrl ? (
          <a
            href={done.portalUrl}
            className="self-start inline-flex min-h-12 items-center justify-center rounded-full px-6 py-3 text-[14px] font-medium"
            style={{
              border: "1px solid #cfd0c8",
              color: "#0A0A0A",
            }}
          >
            View my appointments
          </a>
        ) : null}
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <fieldset disabled={submitting} className="contents">
      <label className="flex flex-col gap-2">
        <span
          className="text-[13px] font-medium"
          style={{ color: "#6B6B6B" }}
        >
          Pick a new date
        </span>
        <input
          ref={earlyDate}
          type="date"
          value={date}
          min={horizon.min}
          max={horizon.max}
          onChange={(e) => chooseDay(e.target.value)}
          className="min-h-12 w-full max-w-[16rem] rounded-xl border border-[#cfd0c8] bg-white px-4 py-2.5 text-[16px] focus-visible:border-[#171914] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171914]"
        />
      </label>

      <div className="flex flex-col gap-3">
        <span
          className="text-[13px] font-medium"
          style={{ color: "#6B6B6B" }}
        >
          {`Available times for ${formatLocalDate(date)}`}
        </span>
        {loadingSlots ? (
          <p className="text-sm text-[#6B6B6B]">Loading slots…</p>
        ) : slots === null ? (
          <button
            type="button"
            onClick={() => setSlotsRetry((revision) => revision + 1)}
            className="min-h-11 self-start rounded-full border border-[#cfd0c8] px-4 py-1.5 text-sm font-medium"
          >
            Retry times
          </button>
        ) : slots.length === 0 ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-[#6B6B6B]">
              {`No availability on ${formatLocalDate(date)}.`}
            </p>
            {noneInHorizon ? (
              <p className="text-sm text-[#6B6B6B]">
                No availability within the current booking window. Please
                check back later or contact the studio.
              </p>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={onFindNext}
                  disabled={!date || findingNext}
                  className="inline-flex min-h-11 items-center justify-center rounded-full bg-white px-4 py-1.5 text-sm font-medium disabled:opacity-50"
                  style={{
                    border: "1px solid #cfd0c8",
                    backgroundColor: "transparent",
                    color: "#0A0A0A",
                  }}
                >
                  {findingNext ? "Finding…" : "Next available"}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {slots.map((slot) => {
              const isPicked = picked?.start === slot.start;
              return (
                <button
                  key={slot.start}
                  type="button"
                  onClick={() => setPicked(slot)}
                  className={`rounded-md border px-3 py-1.5 text-sm transition ${
                    isPicked
                      ? "border-[#0A0A0A] bg-[#0A0A0A] text-white"
                      : "border-neutral-300 hover:border-neutral-500"
                  }`}
                >
                  {slot.startLabel}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {requiresAcknowledgement && (
        <OnlyOnceStarted>
        <label
          className="flex items-start gap-3 text-[14px] leading-[1.5]"
          style={{ color: "#0A0A0A" }}
        >
          <input
            type="checkbox"
            autoComplete="off"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            className="mt-1 h-4 w-4 flex-none"
          />
          <span>
            I have reviewed and understand the cancellation and no-show
            policies.
          </span>
        </label>
        </OnlyOnceStarted>
      )}

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={blockedReason !== null || submitting}
          aria-describedby={blockedReason ? BLOCKED_HINT_ID : undefined}
          className="rounded-md bg-[#0A0A0A] px-5 py-3 text-base font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {submitting ? "Rescheduling…" : "Confirm new time"}
        </button>
        {!submitting && (
          <a
            href={detailsHref}
            className="inline-flex min-h-11 items-center rounded-md border border-[#0A0A0A] px-5 py-3 text-base font-medium text-[#0A0A0A]"
          >
            Cancel
          </a>
        )}
      </div>
      {blockedReason && (
        <p id={BLOCKED_HINT_ID} className="text-sm text-neutral-600">
          {blockedReason}
        </p>
      )}
      <p className="text-sm text-neutral-600">
        Your current appointment stays booked until the new time is confirmed.
      </p>
      </fieldset>
    </form>
  );
}
