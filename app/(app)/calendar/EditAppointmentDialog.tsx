"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatTimeForStudio, localDateString, localLongDate, localTimeString } from "@/lib/booking/tz";
import { LocalTimeProblem } from "@/components/booking/LocalTimeProblem";
import { SameDayWarningDialog } from "@/components/booking/SameDayWarningDialog";
import { Button, buttonClasses } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { CONTROL_MIN_TOUCH, FOCUS_RING, NAV_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import {
  EDIT_NOTES_MAX,
  editChanges,
  editDurationOptions,
  editPractitionerReady,
  editServiceReady,
  editStart,
  normalizeEditNotes,
  repeatedHourOccurrence,
} from "@/lib/appointments/edit-appointment";
import type { SameDayWarning } from "@/lib/booking/same-day-shared";
import { actionFailureMessage } from "@/lib/actions/action-result";
import { resolveAuthoritativeSessionPaymentAmount } from "@/lib/billing/session-payment-amount";
import {
  editAppointmentAction,
  loadEditAppointmentAction,
  loadEditSlotsAction,
  type EditAppointmentContext,
  type EditAppointmentResult,
} from "./edit-appointment-actions";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

type Props = {
  open: boolean;
  appointmentId: string;
  showPrices?: boolean;
  onClose: () => void;
  onSaved: (r: Extract<EditAppointmentResult, { ok: true }>) => void;
};

const OVERRIDE_LABELS: Record<string, string> = {
  outside_availability: "Book outside working hours anyway",
  buffer_gap: "Book without the required gap anyway",
  not_offered: "Use this time anyway",
};

function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export default function EditAppointmentDialog({ open, appointmentId, showPrices = false, onClose, onSaved }: Props) {
  const [ctx, setCtx] = useState<EditAppointmentContext | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [serviceId, setServiceId] = useState("");
  const [duration, setDuration] = useState(0);
  const [practitionerId, setPractitionerId] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [occurrence, setOccurrence] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [refusal, setRefusal] = useState<{ code: string; text: string } | null>(null);
  const [alternatives, setAlternatives] = useState<{ start: string; label: string }[] | null>(null);
  const [override, setOverride] = useState(false);
  const [sameDay, setSameDay] = useState<SameDayWarning | null>(null);
  const sameDayOpenRef = useRef(false);
  useEffect(() => {
    sameDayOpenRef.current = sameDay !== null;
  }, [sameDay]);
  const loadReq = useRef(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const reset = useCallback((c: EditAppointmentContext) => {
    const a = c.appointment;
    setServiceId(a.serviceId ?? "");
    setDuration(a.durationMinutes);
    setPractitionerId(a.practitionerId ?? "");
    setDate(localDateString(new Date(a.startsAt), c.timezone));
    setTime(localTimeString(new Date(a.startsAt), c.timezone));
    setOccurrence(null);
    setNotes(a.notes ?? "");
    setSameDay(null);
    setRefusal(null);
    setAlternatives(null);
    setOverride(false);
  }, []);

  const load = useCallback(() => {
    const req = ++loadReq.current;
    setCtx(null);
    setLoadError(null);
    void (async () => {
      let res: Awaited<ReturnType<typeof loadEditAppointmentAction>>;
      try {
        res = await loadEditAppointmentAction({ appointmentId, showPrices });
      } catch {
        if (req === loadReq.current) setLoadError("Could not load this appointment. Please try again.");
        return;
      }
      if (req !== loadReq.current) return;
      if (!res.ok) {
        setLoadError(res.error);
        return;
      }
      setCtx(res.context);
      reset(res.context);
    })();
  }, [appointmentId, showPrices, reset]);

  useEffect(() => {
    if (!open) return;
    openerRef.current = (document.activeElement as HTMLElement) ?? null;
    setSubmitting(false);
    load();
    const t = window.setTimeout(() => panelRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(t);
      openerRef.current?.focus?.();
    };
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (sameDayOpenRef.current) {
        if (e.key === "Escape") e.stopPropagation();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!submitting) onClose();
        return;
      }
      if (e.key === "Tab" && panelRef.current) {
        const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null);
        if (nodes.length === 0) return;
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
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, submitting, onClose]);

  const tz = ctx?.timezone ?? "UTC";
  const service = ctx?.services.find((s) => s.id === serviceId) ?? null;
  const shapeLocked = ctx?.shapeLockedReason ?? null;
  const durationOptions = useMemo(
    () =>
      ctx
        ? editDurationOptions({
            current: ctx.appointment.durationMinutes,
            serviceDefault: service?.defaultDurationMinutes ?? null,
            canOverride: ctx.isOwner,
          })
        : [],
    [ctx, service],
  );
  const practitionerOptions = useMemo(() => {
    if (!ctx) return [];
    const allowed = service?.practitionerIds;
    return ctx.practitioners.filter((p) => !allowed || allowed.includes(p.id) || p.id === ctx.appointment.practitionerId);
  }, [ctx, service]);

  const choice = useMemo(
    () =>
      ctx
        ? editStart({ originalStartsAt: ctx.appointment.startsAt, localDate: date, localTime: time, timezone: tz, timeFormat: ctx.timeFormat, occurrence })
        : null,
    [ctx, date, time, tz, occurrence],
  );
  const start = choice?.ok ? choice.instant : null;
  const timeProblem = choice && !choice.ok ? choice : null;
  const end = start ? new Date(start.getTime() + duration * 60_000) : null;
  const serviceReady =
    !!ctx &&
    editServiceReady({
      originalServiceId: ctx.appointment.serviceId,
      serviceId,
      originalDuration: ctx.appointment.durationMinutes,
      duration,
    });
  const practitionerReady =
    !!ctx &&
    editPractitionerReady({
      originalPractitionerId: ctx.appointment.practitionerId,
      practitionerId,
      practitionerRequired: ctx.practitionerRequired,
    });

  const changed = useMemo(() => {
    if (!ctx || !start) return [];
    return editChanges(
      {
        startsAt: ctx.appointment.startsAt,
        durationMinutes: ctx.appointment.durationMinutes,
        serviceId: ctx.appointment.serviceId,
        practitionerId: ctx.appointment.practitionerId,
        notes: ctx.appointment.notes,
      },
      { startsAt: start.toISOString(), durationMinutes: duration, serviceId: serviceId || null, practitionerId: practitionerId || null, notes },
    );
  }, [ctx, start, duration, serviceId, practitionerId, notes]);

  const price = useMemo(() => {
    if (!ctx?.customPricing || !service) return null;
    const r = resolveAuthoritativeSessionPaymentAmount({
      service: { name: service.name, price_cents: service.priceCents },
      appointmentDurationMinutes: duration,
      customPricing: ctx.customPricing,
      today: ctx.today,
    });
    if (r.kind === "resolved") return money(r.amountCents);
    if (r.kind === "free") return "No charge";
    return "Price not set";
  }, [ctx, service, duration]);

  const clearOutcome = () => {
    setRefusal(null);
    setAlternatives(null);
    setOverride(false);
  };

  const onPickService = (id: string) => {
    setServiceId(id);
    const svc = ctx?.services.find((s) => s.id === id);
    if (svc) setDuration(svc.defaultDurationMinutes);
    if (svc?.practitionerIds && practitionerId && !svc.practitionerIds.includes(practitionerId) && ctx?.isOwner) {
      setPractitionerId("");
    }
    clearOutcome();
  };

  const loadAlternatives = (forDate: string) => {
    if (!practitionerId && ctx?.practitionerRequired) return;
    void (async () => {
      try {
        const r = await loadEditSlotsAction({ appointmentId, localDate: forDate, durationMinutes: duration, practitionerId: practitionerId || null });
        setAlternatives(r.ok ? r.slots.slice(0, 12) : []);
      } catch {
        setAlternatives([]);
      }
    })();
  };

  const save = (sameDayAck: string | null = null) => {
    if (!ctx || !start || submitting || changed.length === 0 || !serviceReady || !practitionerReady) return;
    setSubmitting(true);
    setRefusal(null);
    const notesChanged = changed.includes("notes");
    void (async () => {
      let res: EditAppointmentResult;
      try {
        res = await editAppointmentAction({
          appointmentId,
          expected: {
            startsAt: ctx.appointment.startsAt,
            endsAt: ctx.appointment.endsAt,
            serviceId: ctx.appointment.serviceId,
            practitionerId: ctx.appointment.practitionerId,
            notesFingerprint: ctx.appointment.notesFingerprint,
          },
          localDate: date,
          localTime: time,
          occurrence,
          serviceId: serviceId || null,
          durationMinutes: duration,
          practitionerId: practitionerId || null,
          notesChanged,
          notes: notesChanged ? normalizeEditNotes(notes) : null,
          outsideAvailabilityConfirmed: override,
          sameDayAck,
        });
      } catch (caught) {
        setSubmitting(false);
        setSameDay(null);
        setRefusal({ code: "invalid", text: actionFailureMessage(caught, "We couldn't save these changes. Check your connection and try again.") });
        return;
      }
      if (res.ok) {
        setSameDay(null);
        onSaved(res);
        return;
      }
      setSubmitting(false);
      if (res.code === "same_day") {
        setSameDay(res.sameDay);
        return;
      }
      setSameDay(null);
      setRefusal({ code: res.code, text: res.error });
      if (res.code === "conflict" || res.code === "not_offered") loadAlternatives(date);
    })();
  };

  if (!open) return null;

  const currentLabel = ctx
    ? `${localLongDate(new Date(ctx.appointment.startsAt), tz)} at ${formatTimeForStudio(new Date(ctx.appointment.startsAt), tz, ctx.timeFormat)}`
    : "";
  const endLabel = end && ctx ? formatTimeForStudio(end, tz, ctx.timeFormat) : null;
  const startLabel = start && ctx ? formatTimeForStudio(start, tz, ctx.timeFormat) : null;
  const canSave = !!ctx && !!start && changed.length > 0 && serviceReady && practitionerReady && !submitting;
  const disabledReason = !ctx
    ? null
    : !start
      ? timeProblem
        ? "Choose a start time that works on this day."
        : "Choose a date and start time."
      : !serviceReady
        ? "Choose a service."
        : !practitionerReady
          ? "Choose a practitioner."
          : changed.length === 0
            ? "Change a detail to save."
            : null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-labelledby="edit-appt-title">
      <button type="button" aria-hidden="true" tabIndex={-1} onClick={() => { if (!submitting) onClose(); }} className="absolute inset-0 bg-black/40" />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="relative flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-surface shadow-xl outline-hidden sm:max-h-[85vh] sm:w-[560px] sm:rounded-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-line px-5 py-4">
          <h2 id="edit-appt-title" className="font-serif text-lg font-semibold">Edit appointment</h2>
          <button type="button" onClick={() => { if (!submitting) onClose(); }} disabled={submitting} aria-label="Close" className={cx(CONTROL_MIN_TOUCH, "min-w-[44px] justify-center rounded-lg px-2 text-fg-muted disabled:opacity-50", NAV_ROW_FEEDBACK, FOCUS_RING)}>✕</button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loadError ? (
            <div role="alert" className="rounded-lg bg-danger-surface p-3 text-sm text-danger-fg">
              {loadError}{" "}
              <button type="button" onClick={load} className="underline underline-offset-2">Try again</button>
            </div>
          ) : !ctx ? (
            <p className="text-sm text-fg-muted" role="status">Loading appointment…</p>
          ) : (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                save();
              }}
            >
              <div className="text-sm">
                <div className="font-medium">{ctx.appointment.clientName ?? "Client"}</div>
                <div className="text-fg-muted">Currently {currentLabel}, {ctx.appointment.durationMinutes} min</div>
              </div>

              <FieldLabel label="Service">
                <select
                  value={serviceId}
                  onChange={(e) => onPickService(e.target.value)}
                  disabled={submitting || !!shapeLocked}
                  className={fieldControlClass()}
                  data-testid="edit-service"
                >
                  {!serviceId && <option value="">Choose a service…</option>}
                  {ctx.services.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </FieldLabel>

              <FieldLabel label="Length">
                <select
                  value={duration}
                  onChange={(e) => { setDuration(Number(e.target.value)); clearOutcome(); }}
                  disabled={submitting || !!shapeLocked}
                  className={fieldControlClass()}
                  data-testid="edit-duration"
                >
                  {durationOptions.map((m) => (
                    <option key={m} value={m}>{m} min</option>
                  ))}
                </select>
              </FieldLabel>
              {shapeLocked && <p className="-mt-2 text-xs text-fg-muted" data-testid="edit-shape-locked">{shapeLocked}</p>}

              {ctx.isOwner && (
                <FieldLabel label="Practitioner">
                  <select
                    value={practitionerId}
                    onChange={(e) => { setPractitionerId(e.target.value); clearOutcome(); }}
                    disabled={submitting}
                    className={fieldControlClass()}
                    data-testid="edit-practitioner"
                  >
                    {!practitionerId && <option value="">Choose a practitioner…</option>}
                    {practitionerOptions.map((p) => (
                      <option key={p.id} value={p.id}>{p.displayName}</option>
                    ))}
                  </select>
                </FieldLabel>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FieldLabel label="Date">
                  <input
                    type="date"
                    value={date}
                    min={ctx.today}
                    onChange={(e) => { setDate(e.target.value); setOccurrence(null); clearOutcome(); }}
                    disabled={submitting}
                    className={fieldControlClass()}
                    data-testid="edit-date"
                  />
                </FieldLabel>
                <FieldLabel label="Start time">
                  <input
                    type="time"
                    step={900}
                    value={time}
                    onChange={(e) => { setTime(e.target.value.slice(0, 5)); setOccurrence(null); clearOutcome(); }}
                    disabled={submitting}
                    className={fieldControlClass()}
                    data-testid="edit-time"
                  />
                </FieldLabel>
              </div>

              {timeProblem && (
                <LocalTimeProblem
                  problem={timeProblem}
                  disabled={submitting}
                  onPick={(option) => {
                    setTime(option.localTime);
                    setOccurrence(option.occurrence);
                    clearOutcome();
                  }}
                />
              )}

              <FieldLabel label="Notes" hint="Notes are for the studio. Changing only notes sends the client nothing.">
                <textarea
                  value={notes}
                  maxLength={EDIT_NOTES_MAX}
                  rows={3}
                  onChange={(e) => { setNotes(e.target.value); setRefusal(null); }}
                  disabled={submitting}
                  className={fieldControlClass()}
                  data-testid="edit-notes"
                />
              </FieldLabel>

              <section aria-live="polite" className="rounded-xl bg-surface-sunken p-4 text-sm" data-testid="edit-summary">
                <div className="font-medium">After saving</div>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                  <dt className="text-fg-muted">Length</dt>
                  <dd data-testid="edit-summary-length">{duration} min</dd>
                  <dt className="text-fg-muted">Time</dt>
                  <dd data-testid="edit-summary-time">{startLabel && endLabel ? `${startLabel} to ${endLabel}` : "Choose a start time"}</dd>
                  {price !== null && (
                    <>
                      <dt className="text-fg-muted">Price</dt>
                      <dd data-testid="edit-summary-price">{price}</dd>
                    </>
                  )}
                </dl>
              </section>

              {refusal && (
                <div role="alert" className="rounded-lg bg-danger-surface p-3 text-sm text-danger-fg" data-testid="edit-error">
                  {refusal.text}
                  {refusal.code === "stale" && (
                    <>
                      {" "}
                      <button type="button" onClick={load} className="underline underline-offset-2">Load the latest details</button>
                    </>
                  )}
                </div>
              )}

              {refusal && OVERRIDE_LABELS[refusal.code] && ctx.isOwner && (
                <label className="flex min-h-[44px] items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    checked={override}
                    onChange={(e) => setOverride(e.target.checked)}
                    disabled={submitting}
                    className="h-5 w-5 shrink-0 rounded"
                    data-testid="edit-override"
                  />
                  {OVERRIDE_LABELS[refusal.code]}
                </label>
              )}

              {alternatives && (
                <div data-testid="edit-alternatives">
                  <div className="text-sm font-medium">
                    {alternatives.length > 0 ? `Times that fit ${duration} min on this day` : "No times fit this length on this day. Try another date or a shorter length."}
                  </div>
                  {alternatives.length > 0 && (
                    <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
                      {alternatives.map((s) => (
                        <button
                          key={s.start}
                          type="button"
                          onClick={() => {
                            setTime(localTimeString(new Date(s.start), tz));
                            setOccurrence(repeatedHourOccurrence(new Date(s.start), tz));
                            clearOutcome();
                          }}
                          className={buttonClasses({ variant: "secondary", size: "sm" })}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
            </form>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-2 border-t border-line px-5 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-4">
          {disabledReason && <p id="edit-save-reason" className="text-sm text-fg-muted">{disabledReason}</p>}
          <div className="flex items-center justify-end gap-3">
            <Button variant="quiet" onClick={() => { if (!submitting) onClose(); }} disabled={submitting}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => save()}
              disabled={!canSave}
              pending={submitting}
              aria-describedby={disabledReason ? "edit-save-reason" : undefined}
              data-testid="edit-save"
            >
              Save changes
            </Button>
          </div>
        </div>
      </div>
      <SameDayWarningDialog
        warning={sameDay}
        pending={submitting}
        onKeepBoth={(ack) => save(ack)}
        onChooseAnother={() => setSameDay(null)}
      />
    </div>
  );
}
