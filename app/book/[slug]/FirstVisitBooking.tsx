"use client";

import { absorbUnconfirmedResponse } from "@/lib/reliability/server-action-transport";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import FirstVisitCardField from "@/components/booking/FirstVisitCardField";
import type { FirstVisitCardFieldHandle } from "@/lib/booking/card-slot-contract";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { BookingConfirmed } from "@/components/booking/BookingConfirmed";
import { fieldControlClass } from "@/components/ui/field";
import type { ServiceMenuItem } from "@/lib/booking/format";
import type { Slot } from "@/lib/booking/slots";
import type { FirstVisitConsent, FirstVisitSetup } from "@/lib/booking/first-visit-setup";
import { contactErrors, formsBeforeBooking } from "@/lib/booking/first-visit-request";
import { revealFirstInvalid } from "@/lib/forms/reveal-first-invalid";
import { addDays } from "@/lib/booking/tz";
import { monthYearLabel, dayOfMonth } from "@/lib/booking/month-grid";
import {
  canShowNextMonth,
  canShowPreviousMonth,
  initials,
  monthCells,
  monthRange,
  nextMonth,
  previousMonth,
  weekRange,
  type CalendarView,
} from "@/lib/booking/first-visit-calendar";
import {
  firstVisitPractitionersAction,
  firstVisitSlotsAction,
  startFirstVisitBookingAction,
  type FirstVisitPractitioner,
} from "./first-visit-actions";
import { finishBookingAction } from "./visit/finish/actions";
import { firstVisitFinishHref } from "@/lib/booking/finish-policy-hash";

type Props = {
  slug: string;
  studioName: string;
  services: ServiceMenuItem[];
  setup: FirstVisitSetup;
  defaultDate: string;
  minDate: string;
  maxDate: string;
  onChangeClientType: () => void;
  portalEnabled: boolean;
};

type Booked = { serviceName: string; when: string; manageUrl: string; emailLine: string | null };

const ANY = "any";

function dayLabel(date: string, options: Intl.DateTimeFormatOptions): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, 12)).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}

function money(cents: number | null): string | null {
  if (cents == null || !Number.isFinite(cents) || cents < 0) return null;
  if (cents === 0) return "Free";
  return `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`;
}

function Avatar({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-subtle,#eeefe9)] text-sm font-semibold">
      {initials(name)}
    </span>
  );
}

const fieldId = (key: string) => `first-visit-${key}`;

function FieldError({ id, error }: { id: string; error?: string }) {
  return error ? <p id={`${id}-error`} className="mt-1 text-[13px] text-danger-fg">{error}</p> : null;
}

function Tick({ id, label, checked, onChange, error }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void; error?: string }) {
  return (
    <div>
      <label className="flex min-h-11 items-start gap-3 text-sm font-normal">
        <input
          id={id}
          type="checkbox"
          className="mt-0.5 h-[17px] w-[17px] accent-[var(--color-accent)]"
          checked={checked}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>{label}</span>
      </label>
      <FieldError id={id} error={error} />
    </div>
  );
}

function TextField({ id, label, value, onChange, error, required = false, hint, ...input }: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  required?: boolean;
  hint?: string;
} & Pick<React.InputHTMLAttributes<HTMLInputElement>, "type" | "autoComplete" | "maxLength" | "placeholder" | "inputMode">) {
  const described = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(" ");
  return (
    <div>
      <label className="text-[13px] font-semibold">
        {label}
        {required ? <span className="ml-1.5 font-normal text-fg-muted">Required</span> : null}
        <input
          id={id}
          className={fieldControlClass({ className: "mt-1.5 font-normal" })}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-required={required || undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={described || undefined}
          {...input}
        />
      </label>
      {hint ? <p id={`${id}-hint`} className="mt-1 text-[13px] text-fg-muted">{hint}</p> : null}
      <FieldError id={id} error={error} />
    </div>
  );
}

function ConsentRow({ form, checked, onChange, error }: { form: FirstVisitConsent; checked: boolean; onChange: (v: boolean) => void; error?: string }) {
  return (
    <div className="border-t border-line pt-3">
      <details>
        <summary className="cursor-pointer text-sm font-semibold">{form.title}</summary>
        <p className="mt-3 whitespace-pre-wrap text-sm">{form.body}</p>
      </details>
      <Tick id={fieldId(`agree-${form.id}`)} label={`I agree to “${form.title}”.`} checked={checked} onChange={onChange} error={error} />
    </div>
  );
}

export function FirstVisitBooking({ slug, studioName, services, setup, defaultDate, minDate, maxDate, onChangeClientType, portalEnabled }: Props) {
  const router = useRouter();
  const [serviceId, setServiceId] = useState(services[0]?.id ?? "");
  const [practitioners, setPractitioners] = useState<FirstVisitPractitioner[] | null>(null);
  const [practitionerChoice, setPractitionerChoice] = useState<string>(ANY);
  const [view, setView] = useState<CalendarView>("week");
  const [weekStart, setWeekStart] = useState(defaultDate);
  const [monthAnchor, setMonthAnchor] = useState(defaultDate);
  const [date, setDate] = useState(defaultDate);
  const [days, setDays] = useState<{ date: string; slots: Slot[] }[]>([]);
  const [practitionerRetry, setPractitionerRetry] = useState(0);
  const [slotsRetry, setSlotsRetry] = useState(0);
  const [slotsState, setSlotsState] = useState<"loading" | "ready" | "failed">("loading");
  const [picked, setPicked] = useState<Slot | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [agreed, setAgreed] = useState<Record<string, string | undefined>>({});
  const [acceptedPolicy, setAcceptedPolicy] = useState<string | null>(null);
  const cardRef = useRef<FirstVisitCardFieldHandle>(null);
  const [cardSelected, setCardSelected] = useState(setup.cardPolicy === "required");
  const [cardComplete, setCardComplete] = useState(false);
  const reservation = useRef<{
    key: string;
    result: Extract<Awaited<ReturnType<typeof startFirstVisitBookingAction>>, { ok: true }>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [booked, setBooked] = useState<Booked | null>(null);
  const [pending, startPending] = useTransition();
  const lock = useRef(false);

  const service = services.find((s) => s.id === serviceId) ?? null;
  const single = practitioners?.length === 1 ? practitioners[0]! : null;
  const practitionerId = single ? single.id : practitionerChoice === ANY ? null : practitionerChoice;
  const intakeNext = setup.intakePolicy === "before_confirmation";
  const forms = useMemo(
    () => [...formsBeforeBooking(setup), ...(setup.cardAuthorization && cardSelected ? [setup.cardAuthorization] : [])],
    [setup, cardSelected],
  );
  const askPolicy = setup.policyText != null;
  const policyKey = JSON.stringify([setup.policyHash, setup.policyText]);
  const policyOk = acceptedPolicy === policyKey;
  function formKey(f: FirstVisitConsent) {
    return JSON.stringify([f.form_type, f.templateHash]);
  }
  function isAgreed(f: FirstVisitConsent) {
    return !!f.templateHash && agreed[f.id] === formKey(f);
  }
  const signingFor = JSON.stringify(forms.map((f) => [f.id, formKey(f)]));
  const [signedName, setSignedName] = useState({ signingFor, value: "" });
  const signature = signedName.signingFor === signingFor ? signedName.value : "";
  const signsAfterIntake = intakeNext && setup.consents.length > formsBeforeBooking(setup).length;

  useEffect(() => {
    if (!serviceId) return;
    let live = true;
    setPractitioners(null);
    setPractitionerChoice(ANY);
    setSlotsState("loading");
    void firstVisitPractitionersAction({ slug, serviceId }).catch(absorbUnconfirmedResponse).then((r) => {
      if (!live) return;
      if (!r || !r.ok) setSlotsState("failed");
      else setPractitioners(r.practitioners);
    });
    return () => {
      live = false;
    };
  }, [slug, serviceId, practitionerRetry]);

  const range = useMemo(
    () => view === "week" ? weekRange(weekStart, minDate, maxDate) : monthRange(monthAnchor, minDate, maxDate),
    [view, weekStart, monthAnchor, minDate, maxDate],
  );
  const rangeKey = range ? `${range.from}:${range.days}` : "none";
  useEffect(() => {
    if (!serviceId || practitioners === null || !range) return;
    let live = true;
    setSlotsState("loading");
    void firstVisitSlotsAction({ slug, serviceId, practitionerId, from: range.from, days: range.days }).catch(absorbUnconfirmedResponse).then((r) => {
      if (!live) return;
      if (!r || !r.ok) {
        setSlotsState("failed");
        setDays([]);
        return;
      }
      setDays(r.days);
      setSlotsState("ready");
      const firstOpen = r.days.find((d) => d.slots.length > 0)?.date;
      setDate((current) => (r.days.some((d) => d.date === current) ? current : firstOpen ?? r.days[0]?.date ?? current));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, serviceId, practitionerId, practitioners, rangeKey, slotsRetry]);

  const calendarHeading = useMemo(
    () => view === "week" ? dayLabel(date, { weekday: "long", month: "long", day: "numeric" }) : monthYearLabel(monthAnchor),
    [view, date, monthAnchor],
  );
  const weekDays = useMemo(() => {
    if (view !== "week" || !range) return [];
    return Array.from({ length: range.days }, (_, i) => {
      const date = addDays(range.from, i);
      return { date, weekday: dayLabel(date, { weekday: "short" }) };
    });
  }, [view, range]);
  const month = useMemo(() => {
    const cells = view === "month" ? monthCells(monthAnchor) : [];
    return {
      weekdays: cells.slice(0, 7).map(({ date }) => ({ date, label: dayLabel(date, { weekday: "short" }) })),
      cells: cells.map((cell) => ({
        ...cell,
        label: dayLabel(cell.date, { weekday: "long", month: "long", day: "numeric" }),
      })),
    };
  }, [view, monthAnchor]);

  const slots = days.find((d) => d.date === date)?.slots ?? [];
  const openDates = new Set(days.filter((d) => d.slots.length > 0).map((d) => d.date));

  function changeService(next: string) {
    setServiceId(next);
    setPractitioners(null);
    setSlotsState("loading");
    setDays([]);
    setPicked(null);
  }

  function pickSlot(slot: Slot) {
    setPicked(slot);
    setError(null);
  }

  function showDate(next: string) {
    if (next !== date) setPicked(null);
    setDate(next);
  }

  function showWeek(next: string) {
    setPicked(null);
    setWeekStart(next < minDate ? minDate : next);
  }

  function showMonth(next: string) {
    setPicked(null);
    setMonthAnchor(next);
  }

  function changeView(next: CalendarView) {
    if (next !== view) setPicked(null);
    setView(next);
    if (next === "month") setMonthAnchor(date);
    else setWeekStart(date < minDate ? minDate : date);
  }

  function detailErrors(): Record<string, string> {
    const errors: Record<string, string> = { ...contactErrors({ name, email, phone }) };
    if (setup.cardPolicy === "required" && !cardSelected) errors.card = `${studioName} asks for a card on file to book online.`;
    else if (cardSelected && !setup.cardConnection) errors.card = "Card setup is unavailable. Please contact the studio.";
    else if (cardSelected && !cardComplete) errors.card = "Complete the card details before continuing.";
    for (const f of forms) if (!isAgreed(f)) errors[`agree-${f.id}`] = `Check the box to agree to “${f.title}”.`;
    if (askPolicy && !policyOk) errors.policy = "Check the box to accept the booking policy.";
    if (forms.length > 0 && signature.trim().length < 2) errors.signature = "Type your full name to sign.";
    return errors;
  }

  function clearError(key: string) {
    setFieldErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (lock.current) return;
    setError(null);
    if (!picked || !service) return setError("Pick a time first.");
    const problems = detailErrors();
    setFieldErrors(problems);
    if (revealFirstInvalid(Object.keys(problems), problems, fieldId)) return;
    if (cardSelected && !cardRef.current) return setError("Card setup is unavailable. Please contact the studio.");
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("service_id", service.id);
    if (practitionerId) fd.set("practitioner_id", practitionerId);
    fd.set("starts_at", picked.start);
    fd.set("name", name.trim());
    fd.set("email", email.trim());
    fd.set("phone", phone.trim());
    fd.set("signature_name", signature.trim());
    fd.set("card_selected", String(cardSelected));
    if (askPolicy) fd.set("policy_accepted", String(policyOk));
    for (const f of forms) {
      fd.append("template", `${f.id}:${f.templateHash}`);
      fd.set(`agree_${f.id}`, "true");
    }
    lock.current = true;
    startPending(async () => {
      try {
        const key = JSON.stringify(Array.from(fd.entries()));
        const held = reservation.current;
        const started = held && held.key === key && Date.parse(held.result.expiresAt) > Date.now()
          ? held.result : await startFirstVisitBookingAction(fd);
        if (!started.ok) {
          setError(started.error);
          if (started.code === "slot_taken") setPicked(null);
          return;
        }
        reservation.current = { key, result: started };
        if (cardSelected) {
          const saved = await cardRef.current?.confirm(started.holdId);
          if (!saved?.ok) {
            setError(saved?.message ?? "Card setup was interrupted. Try again.");
            return;
          }
        }
        if (started.intakeNext) {
          router.push(firstVisitFinishHref(slug, started.holdId, askPolicy && policyOk ? setup.policyHash ?? null : null));
          return;
        }
        const confirm = new FormData();
        confirm.set("holdId", started.holdId);
        confirm.set("signature_name", signature.trim() || name.trim());
        confirm.set("policy_accepted", "true");
        if (askPolicy && policyOk && setup.policyHash) confirm.set("policy_hash", setup.policyHash);
        confirm.set("accuracy_confirmed", "true");
        const done = await finishBookingAction(confirm);
        if (!done.ok) {
          setError(done.error);
          return;
        }
        setBooked({
          serviceName: done.serviceName,
          when: `${dayLabel(date, { weekday: "long", month: "long", day: "numeric" })} at ${picked.startLabel}`,
          manageUrl: done.manageUrl,
          emailLine: done.confirmationEmail && (done.confirmationEmailQueued || done.confirmationEmailStatus === "sent")
            ? `We're emailing the details to ${done.confirmationEmail}.`
            : null,
        });
      } catch {
        setError("We couldn’t verify the result. Check your appointment before retrying.");
      } finally {
        lock.current = false;
      }
    });
  }

  if (booked) {
    return (
      <BookingConfirmed
        serviceName={booked.serviceName}
        when={booked.when}
        detail={["Nothing was charged today.", booked.emailLine].filter(Boolean).join(" ")}
        manageUrl={booked.manageUrl}
        portal={portalEnabled ? { kind: "email", email: email.trim(), studioSlug: slug } : null}
      />
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-8" noValidate>
      <fieldset disabled={pending} className="contents">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[13px] text-fg-muted">Booking your first visit</p>
        <button type="button" onClick={onChangeClientType} className="text-[13px] underline">Change</button>
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-lg font-semibold">Service</legend>
        {services.map((s) => (
          <label key={s.id} className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 ${s.id === serviceId ? "border-fg" : "border-line"}`}>
            <input type="radio" name="service" className="mt-1" checked={s.id === serviceId} onChange={() => changeService(s.id)} />
            <span className="flex flex-col">
              <span className="text-sm font-semibold">{s.name}</span>
              <span className="text-[13px] text-fg-muted">
                {[`${s.default_duration_minutes} min`, money(s.price_cents)].filter(Boolean).join(" · ")}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {practitioners === null ? (
        slotsState === "loading" && <p className="text-sm text-fg-muted">Loading practitioners…</p>
      ) : single ? (
        <p className="flex items-center gap-3 text-sm"><Avatar name={single.name} /> With {single.name}</p>
      ) : practitioners.length > 1 ? (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-lg font-semibold">Practitioner</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[{ id: ANY, name: "Any available" }, ...practitioners].map((p) => (
              <label key={p.id} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border p-3 ${practitionerChoice === p.id ? "border-fg" : "border-line"}`}>
                <input type="radio" name="practitioner" className="sr-only" checked={practitionerChoice === p.id} onChange={() => { setPractitionerChoice(p.id); setPicked(null); }} />
                {p.id === ANY ? <span aria-hidden="true" className="flex h-10 w-10 items-center justify-center rounded-full border border-line">★</span> : <Avatar name={p.name} />}
                <span className="text-sm font-semibold">{p.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      <section className="flex flex-col gap-4" aria-labelledby="first-visit-date-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="first-visit-date-heading" className="text-lg font-semibold">
            {calendarHeading}
          </h2>
          <div role="group" aria-label="Calendar view" className="inline-flex rounded-lg border border-line p-0.5">
            {(["week", "month"] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => changeView(v)} className={`min-h-11 rounded-md px-4 text-sm font-semibold ${view === v ? "bg-fg text-white" : ""}`}>
                {v === "week" ? "Week" : "Month"}
              </button>
            ))}
          </div>
        </div>

        {view === "week" ? (
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Previous week" disabled={weekStart <= minDate} onClick={() => showWeek(addDays(weekStart, -7))} className="min-h-11 min-w-11 rounded-md border border-line disabled:opacity-40">‹</button>
            <div className="grid flex-1 grid-cols-7 gap-1">
              {weekDays.map(({ date: d, weekday }) => (
                <button key={d} type="button" aria-pressed={d === date} onClick={() => showDate(d)} className={`flex min-h-14 flex-col items-center justify-center rounded-md border text-[13px] ${d === date ? "border-fg font-semibold" : "border-line"} ${openDates.has(d) ? "" : "text-fg-muted"}`}>
                  <span>{weekday}</span>
                  <span>{dayOfMonth(d)}</span>
                </button>
              ))}
            </div>
            <button type="button" aria-label="Next week" disabled={addDays(weekStart, 7) > maxDate} onClick={() => showWeek(addDays(weekStart, 7))} className="min-h-11 min-w-11 rounded-md border border-line disabled:opacity-40">›</button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <button type="button" aria-label="Previous month" disabled={!canShowPreviousMonth(monthAnchor, minDate)} onClick={() => showMonth(previousMonth(monthAnchor))} className="min-h-11 min-w-11 rounded-md border border-line disabled:opacity-40">‹</button>
              <button type="button" aria-label="Next month" disabled={!canShowNextMonth(monthAnchor, maxDate)} onClick={() => showMonth(nextMonth(monthAnchor))} className="min-h-11 min-w-11 rounded-md border border-line disabled:opacity-40">›</button>
            </div>
            <div className="grid grid-cols-7 gap-1 text-center text-xs text-fg-muted" aria-hidden="true" data-testid="month-weekdays">
              {month.weekdays.map(({ date, label }) => <span key={date}>{label}</span>)}
            </div>
            <div className="grid grid-cols-7 gap-1" role="grid" aria-label={calendarHeading}>
              {month.cells.map(({ date: d, inMonth, label }) => {
                const open = inMonth && openDates.has(d);
                return (
                  <button
                    key={d}
                    type="button"
                    role="gridcell"
                    disabled={!open}
                    aria-selected={d === date}
                    aria-label={`${label}${slotsState === "ready" && !open ? ", no times" : ""}`}
                    onClick={() => showDate(d)}
                    className={`min-h-11 rounded-md text-sm ${inMonth ? "" : "invisible"} ${d === date ? "bg-fg text-white" : open ? "border border-line font-semibold" : "text-fg-muted"}`}
                  >
                    {dayOfMonth(d)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {slotsState === "loading" ? (
          <p className="text-sm text-fg-muted">Loading times…</p>
        ) : slotsState === "failed" ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-sm">We couldn&apos;t load times. Please try again.</p>
            <Button onClick={() => {
              if (practitioners === null) setPractitionerRetry((n) => n + 1);
              else setSlotsRetry((n) => n + 1);
            }}>Try again</Button>
          </div>
        ) : openDates.size === 0 ? (
          <p className="text-sm">No times are open {view === "week" ? "this week" : "this month"}. Try the next {view}.</p>
        ) : slots.length === 0 ? (
          <p className="text-sm">No times on this day. Choose a highlighted day.</p>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="group" aria-label="Available times">
            {slots.map((s) => (
              <button key={s.start} type="button" aria-pressed={picked?.start === s.start} onClick={() => pickSlot(s)} className={`min-h-11 rounded-md border text-sm ${picked?.start === s.start ? "border-fg bg-fg text-white" : "border-line"}`}>
                {s.startLabel}
              </button>
            ))}
          </div>
        )}
      </section>

      {picked ? (
        <section className="flex flex-col gap-4" aria-labelledby="first-visit-details-heading">
          <h2 id="first-visit-details-heading" className="text-lg font-semibold">Your details</h2>
          <TextField id={fieldId("name")} label="Full name" required autoComplete="name" maxLength={200} value={name}
            error={fieldErrors.name} onChange={(v) => { setName(v); clearError("name"); }} />
          <TextField id={fieldId("email")} label="Email" required type="email" autoComplete="email" maxLength={254} value={email}
            error={fieldErrors.email} onChange={(v) => { setEmail(v); clearError("email"); }} />
          <TextField id={fieldId("phone")} label="Phone" required type="tel" inputMode="tel" autoComplete="tel" maxLength={40} value={phone}
            error={fieldErrors.phone} onChange={(v) => { setPhone(v); clearError("phone"); }} />

          {setup.cardPolicy !== "disabled" ? (
            <div id={fieldId("card")} tabIndex={-1} className="border-t border-line pt-3 text-sm" data-testid="first-visit-card-slot">
              {setup.cardConnection ? (
                <FirstVisitCardField
                  ref={cardRef}
                  policy={setup.cardPolicy}
                  disabled={pending}
                  {...setup.cardConnection}
                  onChange={({ selected, complete }) => {
                    setCardSelected(selected);
                    setCardComplete(complete);
                    clearError("card");
                  }}
                />
              ) : setup.cardPolicy === "required"
                ? "Card setup is unavailable. Please contact the studio to book."
                : "You can add a card at your visit."}
              <FieldError id={fieldId("card")} error={fieldErrors.card} />
            </div>
          ) : null}

          {forms.map((f) => (
            <ConsentRow key={f.id} form={f} checked={isAgreed(f)} error={fieldErrors[`agree-${f.id}`]}
              onChange={(v) => { setAgreed((a) => ({ ...a, [f.id]: v ? formKey(f) : undefined })); clearError(`agree-${f.id}`); }} />
          ))}
          {askPolicy ? (
            <div className="border-t border-line pt-3">
              <details>
                <summary className="cursor-pointer text-sm font-semibold">Booking policy</summary>
                <p className="mt-3 whitespace-pre-wrap text-sm">{setup.policyText}</p>
              </details>
              <Tick id={fieldId("policy")} label="I accept the studio's booking policy." checked={policyOk} error={fieldErrors.policy}
                onChange={(v) => { setAcceptedPolicy(v ? policyKey : null); clearError("policy"); }} />
            </div>
          ) : null}
          {forms.length > 0 ? (
            <TextField
              id={fieldId("signature")}
              label="Type your name to sign"
              hint={signsAfterIntake
                ? "This signature covers each agreement you checked above. Treatment forms that rely on your health answers are signed once, after your intake."
                : intakeNext
                  ? "This is your only signature. It covers each agreement you checked above. After your intake you only confirm that your answers are accurate."
                  : "One signature covers each agreement you checked above."}
              autoComplete="name"
              maxLength={200}
              placeholder={name || "Your full name"}
              value={signature}
              error={fieldErrors.signature}
              onChange={(v) => { setSignedName({ signingFor, value: v }); clearError("signature"); }}
            />
          ) : null}

          <Button type="submit" variant="primary" pending={pending}>
            {intakeNext ? "Continue to intake" : "Book appointment"}
          </Button>
        </section>
      ) : null}
      <span role="alert" className="text-sm text-danger-fg">{error ?? ""}</span>
      </fieldset>
    </form>
  );
}
