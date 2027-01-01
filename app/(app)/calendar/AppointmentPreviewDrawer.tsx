"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type { AppointmentWithPractitionerColor } from "@/lib/booking/queries";
import { formatTimeForStudio, localDateString, type TimeFormat } from "@/lib/booking/tz";
import { appointmentDisplayStatus } from "./appointment-display-status";
import { timeRangeLabel, weekdayLabel, monthDayLabel } from "./calendar-format";
import { MoveAppointmentButton, type MoveNotice } from "./MoveAppointmentButton";
import { EditAppointmentButton } from "./EditAppointmentButton";
import { PractitionerTag } from "./PractitionerTag";
import { calendarPractitionerIdentity } from "@/lib/calendar/practitioner-identity";

type Props = {
  appointment: AppointmentWithPractitionerColor | null;
  studioTimezone: string;
  timeFormat: TimeFormat;
  returnTo: string;
  onClose: () => void;
};

function dayLabel(iso: string, tz: string): string {
  const local = localDateString(new Date(iso), tz);
  const dow = new Date(`${local}T12:00:00Z`).getUTCDay();
  return `${weekdayLabel(dow)}, ${monthDayLabel(local)}`;
}

export function AppointmentPreviewDrawer({
  appointment,
  studioTimezone,
  timeFormat,
  returnTo,
  onClose,
}: Props) {
  // Constraint: kept here, not in the button, because a move can take the visit off the week on screen.
  const [moved, setMoved] = useState<MoveNotice | null>(null);
  useEffect(() => {
    if (!appointment) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [appointment, onClose]);

  if (!appointment) {
    return (
      <ConfirmDialog
        open={moved !== null}
        title={moved?.message ?? ""}
        description={moved?.reminderNotice ?? ""}
        cancelLabel="Close"
        onCancel={() => setMoved(null)}
      />
    );
  }

  const a = appointment;
  const start = new Date(a.starts_at);
  const dispStart = formatTimeForStudio(start, studioTimezone, timeFormat);
  const dispEnd = a.ends_at
    ? formatTimeForStudio(new Date(a.ends_at), studioTimezone, timeFormat)
    : null;
  const timeRange = timeRangeLabel(dispStart, dispEnd);
  const clientName = a.client?.name?.trim() || "Client";
  const serviceName = a.service?.name?.trim() || null;
  const modality = a.service?.modality?.trim() || null;
  const practitionerIdentity = calendarPractitionerIdentity(a.practitioner);

  const ds = appointmentDisplayStatus(a.status, a.ends_at);
  const statusLabel =
    ds === "done"
      ? "Done"
      : ds === "completed"
        ? "Completed"
        : ds === "no_show"
          ? "No-show"
          : "Upcoming";

  const canMove =
    a.status === "confirmed" && new Date(a.starts_at).getTime() > Date.now();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Appointment preview"
      className="fixed inset-0 z-50 flex items-stretch justify-end"
    >
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 bg-black/30 backdrop-blur-[1px]"
      />
      <div
        className="relative z-10 flex w-full max-w-sm flex-col gap-4 overflow-y-auto bg-white p-6 shadow-xl dark:bg-neutral-950"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 className="text-base font-semibold">{clientName}</h2>
            <p className="text-sm text-neutral-500">
              {dayLabel(a.starts_at, studioTimezone)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-neutral-300 px-2.5 py-1 text-sm hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            Close
          </button>
        </header>

        <dl className="flex flex-col gap-2 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-neutral-500">Time</dt>
            <dd className="text-right font-medium tabular-nums">
              {timeRange} · {a.duration_minutes}m
            </dd>
          </div>
          {serviceName && (
            <div className="flex justify-between gap-3">
              <dt className="text-neutral-500">Service</dt>
              <dd className="text-right font-medium">
                {serviceName}
                {modality ? ` · ${modality}` : ""}
              </dd>
            </div>
          )}
          {practitionerIdentity && (
            <div className="flex justify-between gap-3">
              <dt className="text-neutral-500">Practitioner</dt>
              <dd className="font-medium">
                <PractitionerTag identity={practitionerIdentity} className="justify-end" />
              </dd>
            </div>
          )}
          <div className="flex justify-between gap-3">
            <dt className="text-neutral-500">Status</dt>
            <dd className="text-right font-medium">{statusLabel}</dd>
          </div>
        </dl>

        {canMove && (
          <EditAppointmentButton
            appointmentId={a.id}
            showPrices
            onSaved={(r) => {
              if (r.reminderNotice) setMoved(r);
              onClose();
            }}
          />
        )}

        {canMove && (
          <MoveAppointmentButton
            appointment={{
              id: a.id,
              startsAt: a.starts_at,
              endsAt: a.ends_at,
              durationMinutes: a.duration_minutes,
              clientName: a.client?.name ?? null,
              serviceName: a.service?.name ?? null,
            }}
            studioTimezone={studioTimezone}
            timeFormat={timeFormat}
            className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
            onMoved={(r) => {
              if (r.reminderNotice) setMoved(r);
              onClose();
            }}
          />
        )}

        <Link
          href={`/calendar/${a.id}${returnTo}#appointment-details`}
          className="mt-1 inline-flex items-center justify-center rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          Open full details
        </Link>
      </div>
    </div>
  );
}
