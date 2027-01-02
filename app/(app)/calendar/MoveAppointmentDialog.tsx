"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  formatTimeForStudio,
  localDateString,
  localLongDate,
} from "@/lib/booking/tz";
import { appointmentStartFromLocal } from "@/lib/booking/local-time-policy";
import {
  loadMoveSlotsAction,
  moveAppointmentAction,
  type MoveSlot,
  type MovePractitionerOption,
} from "./move-appointment-actions";
import { moveConfirmState, parseCustomMoveTime } from "./move-confirm-state";
import { LocalTimeProblem } from "@/components/booking/LocalTimeProblem";
import { isServerActionTransportFailure } from "@/lib/reliability/server-action-transport";
import { buttonClasses } from "@/components/ui/button";
import { SameDayWarningDialog } from "@/components/booking/SameDayWarningDialog";
import type { SameDayWarning } from "@/lib/booking/same-day-shared";
import { CONTROL_MIN_TOUCH, FOCUS_RING, NAV_ROW_FEEDBACK, PRESS_TRANSITION, cx } from "@/components/ui/control-base";

const TILE_SELECTED = "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900";
const TILE_IDLE =
  "border-neutral-300 hover:border-neutral-500 hover:bg-neutral-100 active:bg-neutral-200 dark:border-neutral-700 dark:hover:bg-neutral-800 dark:active:bg-neutral-700";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type MoveDialogAppointment = {
  id: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  clientName: string | null;
  serviceName: string | null;
  practitionerName?: string | null;
};

type Props = {
  open: boolean;
  onClose: () => void;
  onMoved: (r: { startsAt: string; endsAt: string; notificationStatus: string; message: string; reminderNotice: string | null }) => void;
  appointment: MoveDialogAppointment;
  studioTimezone: string;
  timeFormat: "12h" | "24h";
};

type Mode = "available_slot" | "custom_time";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

export default function MoveAppointmentDialog({ open, onClose, onMoved, appointment, studioTimezone, timeFormat }: Props) {
  const tz = studioTimezone;
  const currentLocalDate = useMemo(() => localDateString(new Date(appointment.startsAt), tz), [appointment.startsAt, tz]);
  const todayLocal = useMemo(() => localDateString(new Date(), tz), [tz]);

  const [date, setDate] = useState(currentLocalDate);
  const [slots, setSlots] = useState<MoveSlot[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<MoveSlot | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [loadingSlots, startLoad] = useTransition();
  const [submitting, setSubmitting] = useState(false);
  const [sameDay, setSameDay] = useState<SameDayWarning | null>(null);
  const sameDayOpenRef = useRef(false);
  useEffect(() => {
    sameDayOpenRef.current = sameDay !== null;
  }, [sameDay]);
  const submittingRef = useRef(false);

  const [mode, setMode] = useState<Mode>("available_slot");
  const [canUseCustomTime, setCanUseCustomTime] = useState(false);
  const [customTimeInput, setCustomTimeInput] = useState("");
  const [typeCustomTime, setTypeCustomTime] = useState(false);
  const customTime = parseCustomMoveTime(customTimeInput);
  const [ackOverride, setAckOverride] = useState(false);

  const [reassignEnabled, setReassignEnabled] = useState(false);
  const [eligible, setEligible] = useState<MovePractitionerOption[]>([]);
  const [target, setTarget] = useState<string>("");
  const [currentPractitionerId, setCurrentPractitionerId] = useState<string>("");
  const [holderMustBeValid, setHolderMustBeValid] = useState(true);
  const loadReq = useRef(0);
  const openedWith = useRef<{ practitionerId: string | null } | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const currentDayLabel = useMemo(() => localLongDate(new Date(appointment.startsAt), tz), [appointment.startsAt, tz]);
  const currentTimeLabel = useMemo(() => formatTimeForStudio(new Date(appointment.startsAt), tz, timeFormat), [appointment.startsAt, tz, timeFormat]);
  const newDayLabel = useMemo(() => (selected ? localLongDate(new Date(selected.start), tz) : null), [selected, tz]);

  const [customOccurrence, setCustomOccurrence] = useState<string | null>(null);
  const customChoice = useMemo(() => {
    if (!customTime) return null;
    return appointmentStartFromLocal(date, customTime, tz, timeFormat, customOccurrence);
  }, [date, customTime, tz, timeFormat, customOccurrence]);
  const customInstant = customChoice?.ok ? customChoice.instant : null;
  const customProblem = customChoice && !customChoice.ok ? customChoice : null;
  const customDayLabel = customInstant ? localLongDate(customInstant, tz) : null;
  const customTimeLabel = customInstant ? formatTimeForStudio(customInstant, tz, timeFormat) : null;

  const load = useCallback(
    (forDate: string, forTarget: string | null) => {
      setLoadError(null);
      const req = ++loadReq.current;
      startLoad(async () => {
        let res: Awaited<ReturnType<typeof loadMoveSlotsAction>>;
        try {
          res = await loadMoveSlotsAction({
            appointmentId: appointment.id,
            localDate: forDate,
            targetPractitionerId: forTarget,
          });
        } catch (error) {
          if (!isServerActionTransportFailure(error)) throw error;
          if (req !== loadReq.current) return;
          setSlots([]);
          setLoadError("Could not load available times.");
          setSelected(null);
          return;
        }
        if (req !== loadReq.current) return;
        if (!res.ok) {
          setSlots([]);
          setLoadError(res.error);
          setSelected(null);
          return;
        }
        setSlots(res.slots);
        setCanUseCustomTime(res.canUseCustomTime);
        setReassignEnabled(res.reassignEnabled);
        setEligible(res.eligiblePractitioners);
        setHolderMustBeValid(res.holderMustBeValid);
        openedWith.current ??= { practitionerId: res.currentPractitionerId };
        setCurrentPractitionerId(openedWith.current.practitionerId ?? "");
        if (forTarget === null && res.reassignEnabled) {
          setTarget(res.currentPractitionerValid ? (res.currentPractitionerId ?? "") : "");
        }
        setSelected((prev) => (prev && res.slots.some((s) => s.start === prev.start) ? prev : null));
      });
    },
    [appointment.id],
  );

  useEffect(() => {
    if (!open) return;
    openerRef.current = (document.activeElement as HTMLElement) ?? null;
    submittingRef.current = false;
    setSubmitting(false);
    setDate(currentLocalDate);
    setSelected(null);
    setMoveError(null);
    setMode("available_slot");
    setCustomTimeInput("");
    setCustomOccurrence(null);
    setTypeCustomTime(false);
    setAckOverride(false);
    setCanUseCustomTime(false);
    setReassignEnabled(false);
    setEligible([]);
    setTarget("");
    setCurrentPractitionerId("");
    openedWith.current = null;
    load(currentLocalDate, null);
    const t = window.setTimeout(() => panelRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus(), 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (sameDayOpenRef.current) return;
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && panelRef.current) {
        const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null);
        if (nodes.length === 0) {
          e.preventDefault();
          panelRef.current.focus();
          return;
        }
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, submitting, onClose]);

  useEffect(() => {
    if (!open) return;
    return () => {
      openerRef.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (open) return;
    submittingRef.current = false;
    setSubmitting(false);
  }, [open]);

  const onPickDate = (d: string) => {
    setDate(d);
    setMoveError(null);
    if (mode === "available_slot") {
      setSelected(null);
      load(d, target);
    }
  };

  const onPickTarget = (t: string) => {
    if (submitting || t === target) return;
    setTarget(t);
    setSelected(null);
    setMoveError(null);
    setLoadError(null);
    if (t || !holderMustBeValid) load(date, t);
    else setSlots([]);
  };

  const switchToAvailable = () => {
    if (submitting || mode === "available_slot") return;
    setMode("available_slot");
    setCustomTimeInput("");
    setCustomOccurrence(null);
    setTypeCustomTime(false);
    setAckOverride(false);
    setMoveError(null);
    load(date, target);
  };
  const switchToCustom = () => {
    if (submitting || mode === "custom_time" || !canUseCustomTime) return;
    setMode("custom_time");
    setSelected(null);
    setMoveError(null);
  };

  const proposedStartsAt =
    mode === "available_slot" ? (selected?.start ?? null) : (customInstant?.toISOString() ?? null);

  const { canConfirm, disabledReason, reassignmentNotice, isReassign, timeChanged } = moveConfirmState({
    mode,
    submitting,
    reassignEnabled,
    eligibleIds: eligible.map((p) => p.id),
    holderMustBeValid,
    target,
    currentPractitionerId,
    hasSlot: !!selected,
    loadingSlots,
    date,
    customTime: customProblem ? "" : customTime,
    ackOverride,
    currentStartsAt: appointment.startsAt,
    proposedStartsAt,
  });

  const currentName =
    eligible.find((p) => p.id === currentPractitionerId)?.displayName ?? appointment.practitionerName ?? null;
  const targetName = eligible.find((p) => p.id === target)?.displayName ?? null;
  const opVerb = isReassign
    ? timeChanged
      ? "Move and reassign appointment"
      : "Reassign appointment"
    : "Move appointment";
  const opBusy = isReassign
    ? timeChanged
      ? "Saving changes…"
      : "Reassigning…"
    : "Moving appointment…";
  const confirmTitle = isReassign
    ? timeChanged
      ? "Confirm move and reassign"
      : "Confirm reassign"
    : "Confirm move";

  const confirmMove = (sameDayAck: string | null = null) => {
    if (submittingRef.current || !canConfirm) return;
    let chosen: { slotStartsAt: string } | { localTime: string; occurrence: string | null };
    let ack = false;
    if (mode === "available_slot") {
      if (!selected) return;
      chosen = { slotStartsAt: selected.start };
    } else {
      if (!customInstant || !ackOverride) return;
      chosen = { localTime: customTime, occurrence: customOccurrence };
      ack = true;
    }
    const submitMode = mode;
    submittingRef.current = true;
    setSubmitting(true);
    setMoveError(null);
    panelRef.current?.focus();
    void (async () => {
      let res: Awaited<ReturnType<typeof moveAppointmentAction>>;
      try {
        res = await moveAppointmentAction({
          appointmentId: appointment.id,
          expectedStartsAt: appointment.startsAt,
          expectedEndsAt: appointment.endsAt,
          localDate: date,
          ...chosen,
          mode: submitMode,
          outsideAvailabilityConfirmed: ack,
          targetPractitionerId: reassignEnabled ? target : null,
          expectedPractitionerId: openedWith.current?.practitionerId,
          sameDayAck,
        });
      } catch {
        submittingRef.current = false;
        setSubmitting(false);
        setMoveError("We couldn't move the appointment. Please try again.");
        return;
      }
      if (res.ok) {
        setSameDay(null);
        onMoved(res);
        return;
      }
      submittingRef.current = false;
      setSubmitting(false);
      if ("sameDay" in res) {
        setSameDay(res.sameDay);
        return;
      }
      setSameDay(null);
      setMoveError(res.error);
      if (res.code === "conflict" && submitMode === "available_slot") {
        setSelected(null);
        load(date, target);
      } else if (res.code === "stale" && submitMode === "available_slot") {
        load(date, target);
      }
    })();
  };

  if (!open) return null;

  const segClass = (active: boolean) =>
    cx(CONTROL_MIN_TOUCH, FOCUS_RING, PRESS_TRANSITION, "rounded-lg border px-3 py-2 text-sm font-medium", active ? TILE_SELECTED : TILE_IDLE);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Move appointment">
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        onClick={() => { if (!submitting) onClose(); }}
        className="absolute inset-0 bg-black/40 backdrop-blur-[1px]"
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="relative flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl outline-none dark:bg-neutral-950 sm:max-h-[85vh] sm:w-[540px] sm:rounded-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-neutral-200 bg-white px-5 py-4 dark:border-neutral-800 dark:bg-neutral-950">
          <h2 className="font-serif text-lg font-semibold">Move appointment</h2>
          <button type="button" onClick={() => { if (!submitting) onClose(); }} disabled={submitting} aria-label="Close" className={cx(CONTROL_MIN_TOUCH, "min-w-[44px] rounded-lg px-2 text-neutral-500 disabled:opacity-50", NAV_ROW_FEEDBACK)}>✕</button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <section className="rounded-xl bg-neutral-50 p-4 text-sm dark:bg-neutral-900">
            <div className="font-medium">{appointment.clientName ?? "Client"} · {appointment.serviceName ?? "Appointment"}</div>
            <div className="mt-1 text-neutral-600 dark:text-neutral-400">Currently {currentDayLabel} at {currentTimeLabel}</div>
            <div className="mt-0.5 text-neutral-500">{appointment.durationMinutes} min{appointment.practitionerName ? ` · ${appointment.practitionerName}` : ""}</div>
          </section>

          {reassignEnabled && (
            <div className="mt-5">
              <label className="block">
                <span className="text-sm font-medium">Practitioner</span>
                <select
                  value={target}
                  onChange={(e) => onPickTarget(e.target.value)}
                  disabled={submitting}
                  aria-label="Practitioner"
                  className="mt-1 block w-full rounded-lg border border-neutral-300 px-3 py-3 text-base focus:border-neutral-900 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900"
                >
                  {(reassignmentNotice !== null || target === "") && <option value="">Choose a practitioner…</option>}
                  {eligible.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                      {p.id === currentPractitionerId ? " (current)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {reassignmentNotice && (
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-300" data-testid="reassignment-required">
                  {reassignmentNotice}
                </p>
              )}
              {isReassign && targetName && (
                <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400" data-testid="reassign-from-to">
                  Reassigning {currentName ? <>from {currentName} </> : null}→{" "}
                  <span className="font-medium text-neutral-900 dark:text-neutral-100">{targetName}</span>
                </p>
              )}
            </div>
          )}

          {canUseCustomTime && (
            <div className="mt-5" role="group" aria-label="How to choose the time">
              <span className="text-sm font-medium">How to choose the time</span>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button type="button" onClick={switchToAvailable} aria-pressed={mode === "available_slot"} disabled={submitting} className={segClass(mode === "available_slot")}>
                  Available times
                </button>
                <button type="button" onClick={switchToCustom} aria-pressed={mode === "custom_time"} disabled={submitting} className={segClass(mode === "custom_time")}>
                  Custom time
                </button>
              </div>
            </div>
          )}

          <label className="mt-5 block">
            <span className="text-sm font-medium">New date</span>
            <input
              type="date"
              value={date}
              min={todayLocal}
              onChange={(e) => onPickDate(e.target.value)}
              disabled={submitting}
              className="mt-1 block w-full rounded-lg border border-neutral-300 px-3 py-3 text-base focus:border-neutral-900 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900"
            />
          </label>

          {mode === "available_slot" ? (
            <div className="mt-5">
              <span className="text-sm font-medium">New time</span>
              {loadingSlots ? (
                <p className="mt-3 text-sm text-neutral-500">Loading available times…</p>
              ) : loadError ? (
                <div className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  {loadError}{" "}
                  <button type="button" onClick={() => load(date, target)} className="underline">Try again</button>
                </div>
              ) : slots && slots.length === 0 ? (
                <p className="mt-3 text-sm text-neutral-500">No available times on this date.</p>
              ) : (
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  {(slots ?? []).map((s) => {
                    const isSel = selected?.start === s.start;
                    return (
                      <button
                        key={s.start}
                        type="button"
                        onClick={() => { setSelected(s); setMoveError(null); }}
                        disabled={submitting}
                        aria-pressed={isSel}
                        className={cx(CONTROL_MIN_TOUCH, FOCUS_RING, PRESS_TRANSITION, "rounded-lg border px-2 py-2 text-sm", isSel ? TILE_SELECTED : TILE_IDLE)}
                      >
                        {s.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="mt-5">
              <label className="block">
                <span className="text-sm font-medium">Custom time</span>
                <input
                  type={typeCustomTime ? "text" : "time"}
                  step={typeCustomTime ? undefined : 900}
                  placeholder={typeCustomTime ? "3:30 PM or 15:30" : undefined}
                  value={customTimeInput}
                  onChange={(e) => { setCustomTimeInput(e.currentTarget.value); setCustomOccurrence(null); setMoveError(null); }}
                  onBlur={(e) => {
                    if (!typeCustomTime) setCustomTimeInput(e.currentTarget.value);
                  }}
                  disabled={submitting}
                  aria-label="Custom time"
                  className="mt-1 block w-full rounded-lg border border-neutral-300 px-3 py-3 text-base focus:border-neutral-900 focus:outline-none focus:ring-2 focus:ring-neutral-900/10 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900"
                />
              </label>
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setCustomTimeInput(customTime);
                  setTypeCustomTime(!typeCustomTime);
                  setMoveError(null);
                }}
                className="min-h-[44px] text-sm underline underline-offset-2 disabled:opacity-50"
              >
                {typeCustomTime ? "Use time picker" : "Type a time instead"}
              </button>
              <p className="mt-1 text-xs text-neutral-500">Studio time zone: {tz}</p>
              {customProblem && (
                <LocalTimeProblem
                  problem={customProblem}
                  disabled={submitting}
                  onPick={(option) => {
                    setCustomTimeInput(option.localTime);
                    setCustomOccurrence(option.occurrence);
                    setMoveError(null);
                  }}
                />
              )}
              <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs leading-relaxed text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                Custom time can be outside regular operating hours. Existing appointments, buffers and blocked time still apply.
              </p>
              <label className="mt-3 flex min-h-[44px] items-center gap-3">
                <input
                  type="checkbox"
                  checked={ackOverride}
                  onChange={(e) => { setAckOverride(e.target.checked); setMoveError(null); }}
                  disabled={submitting}
                  className="h-5 w-5 flex-shrink-0 rounded border-neutral-400 disabled:opacity-50"
                />
                <span className="text-sm">I understand this time overrides regular availability.</span>
              </label>
            </div>
          )}

          {mode === "available_slot" && selected && (
            <section className="mt-5 rounded-xl border border-neutral-200 p-4 text-sm dark:border-neutral-800">
              <div className="font-medium" data-testid="confirm-title">{confirmTitle}</div>
              <div className="mt-2 flex flex-col gap-1 text-neutral-600 dark:text-neutral-400">
                <span>From: {currentDayLabel} at {currentTimeLabel}</span>
                <span className="font-medium text-neutral-900 dark:text-neutral-100">To: {newDayLabel} at {selected.label}</span>
                {isReassign && targetName && (
                  <span className="font-medium text-neutral-900 dark:text-neutral-100">
                    Practitioner: {currentName ? `${currentName} → ` : ""}{targetName}
                  </span>
                )}
                <span>Duration unchanged: {appointment.durationMinutes} min</span>
              </div>
            </section>
          )}
          {mode === "custom_time" && customInstant && (
            <section className="mt-5 rounded-xl border border-neutral-200 p-4 text-sm dark:border-neutral-800">
              <div className="flex items-center justify-between gap-3">
                <div className="font-medium" data-testid="confirm-title">{confirmTitle}</div>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">Custom-time override</span>
              </div>
              <div className="mt-2 flex flex-col gap-1 text-neutral-600 dark:text-neutral-400">
                <span>{appointment.clientName ?? "Client"} · {appointment.serviceName ?? "Appointment"}</span>
                <span>From: {currentDayLabel} at {currentTimeLabel}</span>
                <span className="font-medium text-neutral-900 dark:text-neutral-100">To: {customDayLabel} at {customTimeLabel}</span>
                {isReassign && targetName && (
                  <span className="font-medium text-neutral-900 dark:text-neutral-100">
                    Practitioner: {currentName ? `${currentName} → ` : ""}{targetName}
                  </span>
                )}
                <span>Duration unchanged: {appointment.durationMinutes} min</span>
              </div>
            </section>
          )}

          {moveError && (
            <div role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{moveError}</div>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-3 border-t border-neutral-200 bg-white px-5 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))] dark:border-neutral-800 dark:bg-neutral-950 sm:pb-4">
          {disabledReason && (
            <p id="move-confirm-reason" data-testid="confirm-disabled-reason" className="text-sm text-neutral-600 dark:text-neutral-400">
              {disabledReason}
            </p>
          )}
          <div className="flex items-center justify-end gap-3">
            <button type="button" onClick={() => { if (!submitting) onClose(); }} disabled={submitting} className={buttonClasses({ variant: "quiet" })}>Keep current time</button>
            <button type="button" onClick={() => confirmMove()} disabled={!canConfirm || submitting} aria-busy={submitting} aria-describedby={disabledReason ? "move-confirm-reason" : undefined} className={buttonClasses({ variant: "primary" })}>
              {submitting && (
                <span aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-white/40 border-t-white dark:border-neutral-900/40 dark:border-t-neutral-900" />
              )}
              {submitting ? opBusy : opVerb}
            </button>
          </div>
        </div>
      </div>
      <SameDayWarningDialog
        warning={sameDay}
        pending={submitting}
        onKeepBoth={(ack) => {
          setSameDay(null);
          confirmMove(ack);
        }}
        onChooseAnother={() => {
          setSameDay(null);
          setSelected(null);
        }}
      />
    </div>
  );
}
