"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { requestPortalMagicLinkAction } from "@/app/portal/login/actions";
import { addDays } from "@/lib/booking/tz";
import type { Service } from "@/lib/types/database";
import type { PractitionerChoice } from "@/lib/booking/practitioner-choice";
import {
  formatServiceLabel,
  groupServicesByModality,
} from "@/lib/booking/format";
import { clientOnlineBookingDisabledMessage } from "@/lib/booking/client-self-service-policy";
import { UNAVAILABLE_PUBLIC_BOOKING_MESSAGE } from "@/lib/booking/readiness";
import {
  publicBookFormSurface,
  publicBookingProgress,
  type PublicBookingProgress,
} from "@/lib/booking/new-client-admission-surface";
import { isConsultationService } from "@/lib/booking/consultation";
import {
  pushAvailabilityHistory,
  popAvailabilityHistory,
} from "@/lib/booking/availability-history";
import { MARKETING_CONSENT_FIELD } from "@/lib/booking/marketing-consent";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { BookingMarketingConsent } from "@/components/booking/BookingMarketingConsent";
import { REFERRAL_SOURCE_OPTIONS } from "@/lib/booking/referral-source";
import {
  buildBookingConfirmationCopy,
  type ConfirmationEmailStatus,
} from "@/lib/booking/confirmation-presentation";
import {
  fetchNextAvailableDateAction,
  fetchPublicSlotsAction,
  publicBookAppointmentAction,
} from "./actions";
import { NewClientWaitlistForm } from "./NewClientWaitlistForm";
import { requestBookingSignupAction } from "./signup-actions";
import { FirstVisitBooking } from "./FirstVisitBooking";
import type { FirstVisitSetup } from "@/lib/booking/first-visit-setup";

type ClientType = "new" | "existing" | null;

type Slot = { start: string; end: string; startLabel: string };

type Props = {
  slug: string;
  studioName: string;
  studioAddress: string | null;
  services: Service[];
  practitionerChoices?: Record<string, PractitionerChoice[]>;
  defaultDate: string;
  minDate: string;
  maxDate: string;
  newClientAdmission?: "open" | "waitlist" | "closed" | "unknown";
  structurallyBookable?: boolean;
  clientPortalEnabled?: boolean;
  returningLogin?: React.ReactNode;
  timeZone?: string;
  stepsFirst?: boolean;
  firstVisitSetup?: FirstVisitSetup | null;
};

type Confirmation = {
  when: string;
  dateLocal: string;
  service: Service | null;
  email: string;
  manageUrl: string | null;
  emailStatus: ConfirmationEmailStatus;
  selfService: { cancellation: boolean; reschedule: boolean };
};

function combineAreasAndNotes(areas: string, notes: string): string {
  const trimmedAreas = areas.trim();
  const trimmedNotes = notes.trim();
  const parts: string[] = [];
  if (trimmedAreas) parts.push(`Areas: ${trimmedAreas}`);
  if (trimmedNotes) parts.push(`Notes: ${trimmedNotes}`);
  return parts.join("\n");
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

export function PublicBookForm({
  slug,
  studioName,
  studioAddress,
  services,
  practitionerChoices,
  defaultDate,
  minDate,
  maxDate,
  newClientAdmission = "open",
  structurallyBookable = true,
  clientPortalEnabled = true,
  returningLogin,
  timeZone,
  stepsFirst = false,
  firstVisitSetup = null,
}: Props) {
  const consultationServices = useMemo(
    () => services.filter((s) => isConsultationService(s)),
    [services],
  );
  const existingClientServices = services;

  const [clientType, setClientType] = useState<ClientType>(null);
  const [signupSent, setSignupSent] = useState<string | null>(null);

  const isNewClient = clientType === "new";
  const verifyFirst = stepsFirst && isNewClient;
  const waitlistNewClient = isNewClient && newClientAdmission === "waitlist";
  const closedToNewClient = isNewClient && newClientAdmission === "closed";
  const unknownForNewClient = isNewClient && newClientAdmission === "unknown";

  const surface = publicBookFormSurface({
    clientType,
    newClientAdmission,
    servicesCount: services.length,
    structurallyBookable,
  });
  const newClientBlocked = waitlistNewClient || closedToNewClient || unknownForNewClient;
  const visibleServices =
    clientType === "new"
      ? consultationServices
      : clientType === "existing"
        ? existingClientServices
        : services;
  const groups = useMemo(
    () => groupServicesByModality(visibleServices),
    [visibleServices],
  );
  const firstServiceId = groups[0]?.services[0]?.id ?? "";
  const [serviceId, setServiceId] = useState(firstServiceId);
  const [practitionerPick, setPractitionerPick] = useState("");
  const serviceChoices: PractitionerChoice[] = practitionerChoices?.[serviceId] ?? [];
  const chosenPractitionerId = serviceChoices.some((c) => c.id === practitionerPick)
    ? practitionerPick
    : "";
  const [date, setDate] = useState(defaultDate);
  const [weekStart, setWeekStart] = useState(defaultDate);
  const [days, setDays] = useState<{ date: string; slots: Slot[] }[]>([]);
  const slots = days.find((day) => day.date === date)?.slots ?? [];
  const [slotsFailed, setSlotsFailed] = useState(false);
  const [slotsRetry, setSlotsRetry] = useState(0);
  const [picked, setPicked] = useState<Slot | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [areasWanted, setAreasWanted] = useState("");
  const [notes, setNotes] = useState("");
  const [referralSource, setReferralSource] = useState("");
  const [smsConsent, setSmsConsent] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Confirmation | null>(null);
  const [loadingSlots, startLoading] = useTransition();
  const [submitting, startSubmitting] = useTransition();
  const submitLockRef = useRef(false);
  const keepErrorOnRefetchRef = useRef(false);
  const nextSearchRef = useRef(0);
  const [findingNext, startFindingNext] = useTransition();
  const [nextSearched, setNextSearched] = useState(false);
  const [noneInHorizon, setNoneInHorizon] = useState(false);
  const [dateHistory, setDateHistory] = useState<string[]>([]);

  useEffect(() => {
    if (clientType == null) return;
    const stillVisible = visibleServices.some((s) => s.id === serviceId);
    if (stillVisible) return;
    setServiceId(visibleServices[0]?.id ?? "");
  }, [clientType, visibleServices, serviceId]);

  useEffect(() => {
    nextSearchRef.current += 1;
    if (done || submitLockRef.current) return;
    if (clientType !== "new" || newClientBlocked || !serviceId || !weekStart || !consultationServices.some((s) => s.id === serviceId)) {
      setDays([]);
      setPicked(null);
      setError(null);
      setSlotsFailed(false);
      setNextSearched(false);
      setNoneInHorizon(false);
      return;
    }
    let cancelled = false;
    if (keepErrorOnRefetchRef.current) keepErrorOnRefetchRef.current = false;
    else setError(null);
    setSlotsFailed(false);
    setPicked(null);
    setNextSearched(false);
    setNoneInHorizon(false);
    startLoading(async () => {
      const r = await fetchPublicSlotsAction({ slug, serviceId, date: weekStart, week: true, practitionerId: chosenPractitionerId || null });
      if (cancelled) return;
      if (!r.ok) {
        setError(r.error);
        setDays([]);
        setSlotsFailed(true);
        return;
      }
      setDays(r.days ?? [{ date: weekStart, slots: r.slots }]);
    });
    return () => {
      cancelled = true;
    };
  }, [slug, serviceId, weekStart, clientType, newClientBlocked, slotsRetry, consultationServices, done, chosenPractitionerId]);

  useEffect(() => {
    setDateHistory([]);
  }, [serviceId]);

  function onService(v: string) {
    setPicked(null);
    setServiceId(v);
  }
  function onDate(v: string) {
    setPicked(null);
    setError(null);
    setNextSearched(false);
    setNoneInHorizon(false);
    if (!days.some((day) => day.date === v)) setWeekStart(v);
    setDate(v);
  }

  function onFindNext() {
    if (clientType == null) return;
    if (!serviceId) return;
    setError(null);
    setNextSearched(false);
    setNoneInHorizon(false);
    const startFrom = addOneDayLocal(date);
    const search = ++nextSearchRef.current;
    startFindingNext(async () => {
      const r = await fetchNextAvailableDateAction({
        slug,
        serviceId,
        fromDate: startFrom,
        practitionerId: chosenPractitionerId || null,
      });
      if (search !== nextSearchRef.current) return;
      setNextSearched(true);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (r.date == null) {
        setNoneInHorizon(true);
        return;
      }
      setDateHistory((h) => pushAvailabilityHistory(h, date));
      setWeekStart(r.date);
      setDate(r.date);
    });
  }

  function onPrevious() {
    const { previous, rest } = popAvailabilityHistory(dateHistory);
    if (previous == null) return;
    setError(null);
    setNextSearched(false);
    setNoneInHorizon(false);
    setDateHistory(rest);
    setWeekStart(previous);
    setDate(previous);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (clientType == null) {
      setError("Please choose new or existing client first.");
      return;
    }
    if (!picked) {
      setError("Pick a time first.");
      return;
    }
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setError(null);
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("client_type", clientType);
    fd.set("service_id", serviceId);
    fd.set("practitioner_id", chosenPractitionerId);
    fd.set("starts_at", picked.start);
    fd.set("name", name);
    fd.set("email", email);
    fd.set("phone", phone);
    if (verifyFirst) {
      startSubmitting(async () => {
        try {
          const sent = await requestBookingSignupAction(fd);
          if (sent.ok) setSignupSent(sent.message);
          else setError(sent.error);
        } finally {
          submitLockRef.current = false;
        }
      });
      return;
    }
    fd.set("sms_consent", smsConsent ? "true" : "false");
    fd.set(MARKETING_CONSENT_FIELD, marketingConsent ? "true" : "false");
    fd.set("referral_source", referralSource);
    fd.set("notes", isNewClient ? combineAreasAndNotes(areasWanted, notes) : notes.trim());
    startSubmitting(async () => {
      let r: Awaited<ReturnType<typeof publicBookAppointmentAction>>;
      try {
        r = await publicBookAppointmentAction(fd);
      } catch (error) {
        submitLockRef.current = false;
        throw error;
      }
      if (!r.ok) {
        submitLockRef.current = false;
        if (r.code === "slot_taken") {
          setPicked(null);
          keepErrorOnRefetchRef.current = true;
          setSlotsRetry((n) => n + 1);
        }
        setError(r.error);
        return;
      }
      const bookedService =
        services.find((s) => s.id === serviceId) ?? null;
      setDone({
        when: picked.startLabel,
        dateLocal: date,
        service: bookedService,
        email,
        manageUrl: r.manageUrl,
        emailStatus: r.confirmationEmailStatus,
        selfService: r.selfService,
      });
    });
  }

  const progress = publicBookingProgress(surface, done != null);

  if (signupSent) {
    return (
      <div role="status" data-testid="booking-signup-sent" className="flex flex-col gap-3">
        <h2 className="text-[22px] font-semibold">Check your email</h2>
        <p className="text-[15px] leading-[1.6]">{signupSent}</p>
        <p className="text-[13px] text-[#6B6B6B]">
          The link confirms your email. You then finish your intake and forms before your visit is booked.
        </p>
      </div>
    );
  }

  if (done) {
    return (
      <WithProgress progress={progress}>
      <ConfirmationView
        confirmation={done}
        studioName={studioName}
        studioAddress={studioAddress}
        studioSlug={slug}
        clientPortalEnabled={clientPortalEnabled}
      />
      </WithProgress>
    );
  }

  const noServicesNotice = (
    <p className="text-sm text-[#6B6B6B]">
      This studio isn&rsquo;t accepting bookings yet. Please reach out
      directly.
    </p>
  );

  if (surface === "chooser" && returningLogin && clientPortalEnabled && structurallyBookable) {
    const waitlist = newClientAdmission === "waitlist";
    const consult = newClientAdmission === "open" && consultationServices.length > 0;
    return (
      <WithProgress progress={consult ? progress : null}>
      <div className="grid gap-5 md:grid-cols-2">
        <section className="flex flex-col gap-5 rounded-2xl border border-[#dedfd8] bg-white p-6 md:p-8">
          <h2 className="font-[var(--font-fraunces)] text-[28px] leading-tight tracking-tight">Welcome back</h2>
          <p className="text-[15px] leading-relaxed text-[#55574f]">
            Enter the email {studioName} has on file. Open the secure link and confirm to sign in.
          </p>
          {returningLogin}
        </section>
        <section className="flex flex-col items-start gap-5 rounded-2xl border border-[#dedfd8] bg-[#eeefe9] p-6 md:p-8">
          <h2 className="font-[var(--font-fraunces)] text-[28px] leading-tight tracking-tight">First visit?</h2>
          <p className="text-[15px] leading-relaxed text-[#55574f]">
            {waitlist ? "Leave your contact details so the studio can reach you when an appointment opens."
              : consult ? "Choose a consultation time to discuss your goals and treatment plan."
              : newClientAdmission === "closed" ? `${studioName} is only booking returning clients right now.`
              : newClientAdmission === "unknown" ? "We couldn’t check availability for new clients. Please try again later."
              : `Please contact ${studioName} to arrange your first consultation.`}
          </p>
          {(consult || waitlist) && (
            <button type="button" onClick={() => setClientType("new")}
              className="mt-auto min-h-12 rounded-full border border-[#171914] px-6 py-3 text-sm font-medium transition hover:bg-[#171914] hover:text-white">
              {waitlist ? "New clients · Join the waitlist" : "New clients · Book a consultation"}
            </button>
          )}
        </section>
      </div>
      </WithProgress>
    );
  }

  if (surface === "chooser") {
    return (
      <WithProgress progress={progress}>
      <ClientTypeChooser
        studioName={studioName}
        onChoose={setClientType}
      />
      </WithProgress>
    );
  }

  if (surface === "existing_no_services") {
    return noServicesNotice;
  }

  if (surface === "existing_unavailable") {
    return (
      <p className="text-sm text-neutral-700">
        {UNAVAILABLE_PUBLIC_BOOKING_MESSAGE}
      </p>
    );
  }

  if (surface === "existing_portal" && !clientPortalEnabled) {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
            Booking as an{" "}
            <strong className="font-medium text-[#0A0A0A]">
              existing client
            </strong>
            .
          </p>
          <button
            type="button"
            onClick={() => setClientType(null)}
            className="text-[13px] underline"
            style={{ color: "#6B6B6B" }}
          >
            Change
          </button>
        </div>
        <p
          className="text-[15px] leading-relaxed text-[#0A0A0A]"
          data-testid="returning-client-booking-disabled"
        >
          {clientOnlineBookingDisabledMessage(studioName)}
        </p>
      </div>
    );
  }

  if (surface === "existing_portal") {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
            Booking as an{" "}
            <strong className="font-medium text-[#0A0A0A]">
              existing client
            </strong>
            .
          </p>
          <button
            type="button"
            onClick={() => setClientType(null)}
            className="text-[13px] underline"
            style={{ color: "#6B6B6B" }}
          >
            Change
          </button>
        </div>
        <div
          className="flex flex-col gap-4 p-6"
          style={{
            backgroundColor: "#FAFAF7",
            border: "1px solid #E5E2D9",
          }}
        >
          <h2
            className="font-[var(--font-fraunces)] text-[22px] font-bold leading-tight md:text-[26px]"
            style={{ letterSpacing: "-0.02em" }}
          >
            Already a {studioName} client?
          </h2>
          <p className="text-[15px] leading-relaxed text-[#0A0A0A]">
            Sign in to your secure client portal to manage your upcoming
            appointments.
          </p>
          {returningLogin ?? (
          <a
            href={`/portal/login?studio=${encodeURIComponent(slug)}`}
            className="self-start px-6 py-3 text-[13px] font-medium uppercase"
            style={{
              backgroundColor: "#0A0A0A",
              color: "#FAFAF7",
              letterSpacing: "0.1em",
            }}
          >
            Sign in to client portal
          </a>
          )}
          <p className="text-[12px]" style={{ color: "#6B6B6B" }}>
            Use the email {studioName} has on file.
          </p>
        </div>
      </div>
    );
  }

  if (surface === "closed_notice") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-neutral-700">
          {studioName} is not accepting new clients right now.
        </p>
        <button
          type="button"
          onClick={() => setClientType("existing")}
          className="self-start text-sm underline"
        >
          I&rsquo;m already a client
        </button>
      </div>
    );
  }

  if (surface === "unknown_notice") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-neutral-700">
          We can&rsquo;t check {studioName}&rsquo;s availability for new clients
          just now. Please try again shortly.
        </p>
        <button
          type="button"
          onClick={() => setClientType("existing")}
          className="self-start text-sm underline"
        >
          I&rsquo;m already a client
        </button>
      </div>
    );
  }

  if (surface === "waitlist_journey") {
    return (
      <NewClientWaitlistForm
        slug={slug}
        studioName={studioName}
        onContinueAsExistingClient={() => setClientType("existing")}
      />
    );
  }

  if (surface === "no_services_notice") {
    return noServicesNotice;
  }

  if (clientType === "new" && consultationServices.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-[15px] leading-[1.6]">
          Online consultation booking is not set up yet. Please contact{" "}
          {studioName}.
        </p>
        <button
          type="button"
          onClick={() => setClientType(null)}
          className="self-start text-[13px] underline"
          style={{ color: "#6B6B6B" }}
        >
          Change
        </button>
      </div>
    );
  }

  if (verifyFirst && newClientAdmission === "open" && firstVisitSetup) {
    return (
      <FirstVisitBooking
        slug={slug}
        studioName={studioName}
        services={consultationServices}
        setup={firstVisitSetup}
        defaultDate={defaultDate}
        minDate={minDate}
        maxDate={maxDate}
        onChangeClientType={() => setClientType(null)}
        portalEnabled={clientPortalEnabled}
      />
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-8">
      {progress && <BookingProgress progress={progress} />}
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
          Booking as a{" "}
          <strong className="font-medium text-[#0A0A0A]">
            {clientType === "new" ? "new client" : "existing client"}
          </strong>
          .
        </p>
        <button
          type="button"
          onClick={() => setClientType(null)}
          className="text-[13px] underline"
          style={{ color: "#6B6B6B" }}
        >
          Change
        </button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Service" required>
          <select
            disabled={findingNext || submitting}
            value={serviceId}
            onChange={(e) => onService(e.target.value)}
            className="w-full bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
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
        </Field>
        {serviceChoices.length > 0 && (
          <Field label="Practitioner">
            <select
              data-testid="practitioner-picker"
              value={chosenPractitionerId}
              onChange={(e) => setPractitionerPick(e.target.value)}
              className="w-full bg-transparent py-2 text-[16px] outline-hidden focus-visible:ring-2 focus-visible:ring-[#0A0A0A] focus-visible:ring-offset-2"
              style={{ borderBottom: "1px solid #0A0A0A" }}
            >
              <option value="">No preference</option>
              {serviceChoices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Date" required>
          <input
            type="date"
            disabled={findingNext || submitting}
            value={date}
            min={minDate}
            max={maxDate}
            onChange={(e) => onDate(e.target.value)}
            className="w-full bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
          />
        </Field>
      </div>

      {!loadingSlots && !slotsFailed && days.length > 0 && (
        <div role="group" aria-label="Week availability" className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <button type="button" disabled={findingNext || submitting || weekStart <= minDate}
              className="min-h-11 underline underline-offset-4 disabled:opacity-40"
              onClick={() => onDate(addDays(weekStart, -7) < minDate ? minDate : addDays(weekStart, -7))}>
              Previous week
            </button>
            <span className="text-center text-[#62655b]">{timeZone?.replaceAll("_", " ") ?? "Studio time"}</span>
            <button type="button" disabled={findingNext || submitting || addDays(weekStart, 7) > maxDate}
              className="min-h-11 underline underline-offset-4 disabled:opacity-40"
              onClick={() => onDate(addDays(weekStart, 7))}>
              Next week
            </button>
          </div>
          <div className="grid grid-cols-7 gap-1 sm:gap-2">
            {days.map((day) => (
              <button type="button" key={day.date} aria-pressed={day.date === date}
                aria-label={`${formatLocalDate(day.date)}, ${day.slots.length} times`}
                disabled={findingNext || submitting}
                className="flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border border-[#dedfd8] bg-white text-xs aria-pressed:border-[#171914] aria-pressed:bg-[#171914] aria-pressed:text-white"
                onClick={() => onDate(day.date)}>
                <span>{new Date(day.date + "T12:00:00Z").toLocaleDateString("en-CA", { weekday: "short", timeZone: "UTC" })}</span>
                <span className="text-lg font-medium">{Number(day.date.slice(-2))}</span>
                <span className="text-[11px] opacity-80">{day.slots.length || "None"}</span>
              </button>
            ))}
          </div>
          <span className="text-xs text-[#62655b]">The number under each day is how many times are open.</span>
        </div>
      )}
      <div className="flex flex-col gap-3">
        <span
          className="text-[12px] font-medium uppercase"
          style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
        >
          {`Available times for ${formatLocalDate(date)}`}
        </span>
        {loadingSlots ? (
          <p className="text-sm text-[#6B6B6B]">Loading slots…</p>
        ) : slotsFailed ? (
          <div className="flex flex-col gap-3" role="alert" data-testid="slots-load-failed">
            <p className="text-sm text-[#6B6B6B]">
              {`Times for ${formatLocalDate(date)} could not be loaded. This is not the same as no availability.`}
            </p>
            <button
              type="button"
              onClick={() => setSlotsRetry((n) => n + 1)}
              className="self-start px-3 py-1.5 text-xs font-medium uppercase"
              style={{
                border: "1px solid #0A0A0A",
                backgroundColor: "transparent",
                color: "#0A0A0A",
                letterSpacing: "0.1em",
              }}
            >
              Try again
            </button>
          </div>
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
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={onFindNext}
                  disabled={findingNext}
                  className="px-3 py-1.5 text-xs font-medium uppercase disabled:opacity-50"
                  style={{
                    border: "1px solid #0A0A0A",
                    backgroundColor: "transparent",
                    color: "#0A0A0A",
                    letterSpacing: "0.1em",
                  }}
                >
                  {findingNext ? "Finding…" : "Next available"}
                </button>
                {nextSearched && (
                  <span className="text-xs text-[#6B6B6B]">
                    Tap a time to confirm.
                  </span>
                )}
              </div>
            )}
            {dateHistory.length > 0 && (
              <button
                type="button"
                onClick={onPrevious}
                disabled={findingNext}
                className="self-start px-3 py-1.5 text-xs font-medium uppercase disabled:opacity-50"
                style={{
                  border: "1px solid #0A0A0A",
                  backgroundColor: "transparent",
                  color: "#0A0A0A",
                  letterSpacing: "0.1em",
                }}
              >
                Back to previous result
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              {slots.map((s) => {
                const sel = picked?.start === s.start;
                return (
                  <button
                    key={s.start}
                    type="button"
                    onClick={() => setPicked(s)}
                    className={`px-4 py-2 text-sm transition ${
                      sel
                        ? "bg-[#0A0A0A] text-[#FAFAF7]"
                        : "bg-white text-[#0A0A0A] hover:bg-[#F5F2EB]"
                    }`}
                    style={{ border: "1px solid #0A0A0A" }}
                  >
                    {s.startLabel}
                  </button>
                );
              })}
            </div>

            {noneInHorizon ? (
              <p className="text-sm text-[#6B6B6B]">
                No later availability is currently published. Please
                contact the studio.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs" style={{ color: "#6B6B6B" }}>
                  Do these times not work? Check the next available day.
                </p>
                <button
                  type="button"
                  onClick={onFindNext}
                  disabled={findingNext}
                  className="self-start px-3 py-1.5 text-xs font-medium uppercase disabled:opacity-50"
                  style={{
                    border: "1px solid #0A0A0A",
                    backgroundColor: "transparent",
                    color: "#0A0A0A",
                    letterSpacing: "0.1em",
                  }}
                >
                  {findingNext ? "Finding next day..." : "Next available day"}
                </button>
              </div>
            )}
            {dateHistory.length > 0 && (
              <button
                type="button"
                onClick={onPrevious}
                disabled={findingNext}
                className="self-start px-3 py-1.5 text-xs font-medium uppercase disabled:opacity-50"
                style={{
                  border: "1px solid #0A0A0A",
                  backgroundColor: "transparent",
                  color: "#0A0A0A",
                  letterSpacing: "0.1em",
                }}
              >
                Back to previous result
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Your name" required>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="w-full bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
          />
        </Field>
        <Field label="Email" required>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="w-full bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
          />
        </Field>
      </div>

      <Field label="Phone" required>
        <input
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          required
          className="w-full bg-transparent py-2 text-[16px] outline-none"
          style={{ borderBottom: "1px solid #0A0A0A" }}
        />
      </Field>

      {!verifyFirst && (
        <>
          <AppointmentSmsConsent studioName={studioName} checked={smsConsent} onChange={setSmsConsent} />
          <BookingMarketingConsent checked={marketingConsent} onChange={setMarketingConsent} />
        </>
      )}

      {verifyFirst ? (
        <p className="text-[13px] text-[#6B6B6B]">
          You can add treatment areas and a note after verifying your email.
        </p>
      ) : (
        <>
          {isNewClient && (
            <Field
              label="What areas are you wanting treated?"
              helperText="For example: upper lip, chin, underarms, bikini line."
            >
              <textarea
                rows={2}
                value={areasWanted}
                onChange={(e) => setAreasWanted(e.target.value)}
                className="w-full resize-none bg-transparent py-2 text-[16px] outline-none"
                style={{ borderBottom: "1px solid #0A0A0A" }}
              />
            </Field>
          )}
          <Field label="Anything else?">
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full resize-none bg-transparent py-2 text-[16px] outline-none"
              style={{ borderBottom: "1px solid #0A0A0A" }}
            />
          </Field>
        </>
      )}

      {!verifyFirst && (
        <Field
          label="How did you hear about us?"
          helperText="Optional. Helps the studio understand where new clients come from."
        >
          <select
            name="referral_source"
            value={referralSource}
            onChange={(e) => setReferralSource(e.target.value)}
            className="w-full bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
          >
            <option value="">Select an option (optional)</option>
            {REFERRAL_SOURCE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </Field>
      )}

      <div className="flex items-center gap-4">
        <button
          type="submit"
          disabled={submitting}
          className="px-8 py-4 text-[14px] font-medium uppercase disabled:opacity-50"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FAFAF7",
            letterSpacing: "0.1em",
          }}
        >
          {verifyFirst
            ? submitting ? "Sending…" : "Continue with email"
            : submitting ? "Booking…" : "Book appointment"}
        </button>
        <span role="alert" data-testid="booking-error" className="text-[13px] text-red-600">
          {error ?? ""}
        </span>
      </div>
    </form>
  );
}

function BookingProgress({ progress }: { progress: PublicBookingProgress }) {
  return (
    <p
      data-testid="booking-progress"
      className="text-[12px] font-medium uppercase"
      style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
    >
      {`Step ${progress.step} of ${progress.total}: ${progress.label}`}
    </p>
  );
}

function WithProgress({
  progress,
  children,
}: {
  progress: PublicBookingProgress | null;
  children: React.ReactNode;
}) {
  if (!progress) return <>{children}</>;
  return (
    <div className="flex flex-col gap-6">
      <BookingProgress progress={progress} />
      {children}
    </div>
  );
}

function ClientTypeChooser({
  studioName,
  onChoose,
}: {
  studioName: string;
  onChoose: (type: "new" | "existing") => void;
}) {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <h2
          className="font-[var(--font-fraunces)] text-[28px] font-bold leading-tight md:text-[34px]"
          style={{ letterSpacing: "-0.02em" }}
        >
          Are you new to {studioName}?
        </h2>
        <p className="text-[15px] leading-[1.6]" style={{ color: "#3F3F3F" }}>
          New clients start with a consultation so {studioName} can review
          your goals, health history, and treatment plan before booking
          treatment time.
        </p>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
        <button
          type="button"
          onClick={() => onChoose("new")}
          className="flex flex-col items-start gap-1 border border-[#0A0A0A] bg-[#FAFAF7] px-6 py-4 text-left text-[#0A0A0A] transition hover:bg-[#0A0A0A] hover:text-[#FAFAF7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A0A0A] focus-visible:ring-offset-2"
        >
          <span className="text-[15px] font-medium uppercase tracking-[0.1em]">
            I&rsquo;m a new client
          </span>
          <span className="text-[12px] opacity-80">
            Start with a consultation.
          </span>
        </button>
        <button
          type="button"
          onClick={() => onChoose("existing")}
          className="flex flex-col items-start gap-1 border border-[#0A0A0A] bg-[#FAFAF7] px-6 py-4 text-left text-[#0A0A0A] transition hover:bg-[#0A0A0A] hover:text-[#FAFAF7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A0A0A] focus-visible:ring-offset-2"
        >
          <span className="text-[15px] font-medium uppercase tracking-[0.1em]">
            I&rsquo;m an existing client
          </span>
          <span className="text-[12px] opacity-80">
            For returning {studioName} clients. Use the email {studioName}{" "}
            has on file.
          </span>
        </button>
      </div>
    </div>
  );
}

function Field({
  label,
  required,
  helperText,
  children,
}: {
  label: string;
  required?: boolean;
  helperText?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-2">
      <span
        className="text-[12px] font-medium uppercase"
        style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
      >
        {label}
        {required && (
          <span
            aria-hidden
            className="ml-1 text-red-600 normal-case"
            style={{ letterSpacing: "0" }}
          >
            *
          </span>
        )}
      </span>
      {children}
      {helperText && (
        <span className="text-xs text-[#6B6B6B]">{helperText}</span>
      )}
    </label>
  );
}

function emphasiseEmail(step: string, email: string): React.ReactNode {
  if (!email || !step.includes(email)) return step;
  const [before, ...rest] = step.split(email);
  return (
    <>
      {before}
      <strong>{email}</strong>
      {rest.join(email)}
    </>
  );
}

function ConfirmationView({
  confirmation,
  studioName,
  studioAddress,
  studioSlug,
  clientPortalEnabled,
}: {
  confirmation: Confirmation;
  studioName: string;
  studioAddress: string | null;
  studioSlug: string;
  clientPortalEnabled: boolean;
}) {
  const [sending, startSending] = useTransition();
  const [linkStatus, setLinkStatus] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  function sendPortalLink() {
    setLinkError(null);
    const fields = new FormData();
    fields.set("studio_slug", studioSlug);
    fields.set("email", confirmation.email);
    startSending(async () => {
      try {
        const result = await requestPortalMagicLinkAction(fields);
        if (result.ok) setLinkStatus(result.message);
        else setLinkError(result.error);
      } catch {
        setLinkError("We couldn’t request a secure link. Try again or contact the studio.");
      }
    });
  }
  const formattedDate = formatLocalDate(confirmation.dateLocal);
  const serviceName = confirmation.service?.name ?? null;
  const durationMinutes =
    confirmation.service?.default_duration_minutes ?? null;
  const copy = buildBookingConfirmationCopy({
    emailStatus: confirmation.emailStatus,
    email: confirmation.email,
    selfService: {
      ...confirmation.selfService,
      manageLink: confirmation.manageUrl !== null,
    },
  });
  return (
    <div className="flex flex-col gap-8">
      <div>
        <span
          className="text-[12px] font-medium uppercase"
          style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
        >
          Confirmed
        </span>
        <h2
          className="font-[var(--font-fraunces)] mt-3 text-[32px] font-bold leading-tight md:text-[40px]"
          style={{ letterSpacing: "-0.025em" }}
        >
          Your appointment is booked
        </h2>
      </div>

      <dl
        className="flex flex-col gap-3 p-6"
        style={{
          backgroundColor: "#FAFAF7",
          border: "1px solid #E5E2D9",
        }}
      >
        {serviceName && (
          <ConfirmationRow label="Service">
            {serviceName}
            {durationMinutes != null && (
              <span style={{ color: "#6B6B6B" }}> · {durationMinutes} min</span>
            )}
          </ConfirmationRow>
        )}
        <ConfirmationRow label="When">
          <span className="font-medium">{formattedDate}</span>
          <span style={{ color: "#6B6B6B" }}> · {confirmation.when}</span>
        </ConfirmationRow>
        <ConfirmationRow label="Where">
          <span className="font-medium">{studioName}</span>
          {studioAddress && (
            <>
              <br />
              <span style={{ color: "#6B6B6B" }}>{studioAddress}</span>
            </>
          )}
        </ConfirmationRow>
      </dl>

      <div className="flex flex-col gap-3">
        <h3
          className="text-[12px] font-medium uppercase"
          style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
        >
          What happens next
        </h3>
        <ul className="flex flex-col gap-2 text-[16px] leading-relaxed text-[#0A0A0A]">
          {copy.steps.map((step) => (
            <li key={step}>{emphasiseEmail(step, confirmation.email)}</li>
          ))}
        </ul>
      </div>

      {confirmation.manageUrl ? (
      <div className="flex flex-col gap-3">
        <a
          href={confirmation.manageUrl}
          className="self-start px-6 py-3 text-[13px] font-medium uppercase"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FAFAF7",
            letterSpacing: "0.1em",
          }}
        >
          {copy.manageLabel}
        </a>
        {copy.urgesSavingLink && (
          <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
            Save that link: it&rsquo;s how you manage this appointment.
          </p>
        )}
      </div>
      ) : (
        <p className="text-[15px] leading-relaxed text-[#0A0A0A]">
          To change or cancel this appointment, please contact {studioName}{" "}
          directly.
        </p>
      )}

      {clientPortalEnabled && (
        <section className="flex flex-col items-start gap-3 rounded-2xl border border-[#dedfd8] bg-white p-6">
          <h3 className="font-[var(--font-fraunces)] text-2xl">Prepare for your visit</h3>
          <p className="text-sm leading-relaxed text-[#55574f]">
            Sign in to check for forms, consent requests and payment details from {studioName}.
            We’ll use {confirmation.email}.
          </p>
          {linkStatus ? (
            <p role="status">{linkStatus} Open it and confirm to continue.</p>
          ) : (
            <button type="button" disabled={sending} onClick={sendPortalLink}
              className="min-h-12 rounded-full bg-[#171914] px-6 py-3 text-sm font-medium text-white disabled:opacity-60">
              {sending ? "Sending…" : "Email me a secure portal link"}
            </button>
          )}
          {linkError && <p role="alert" className="text-sm text-red-700">{linkError}</p>}
          <a href={`/portal/login?studio=${encodeURIComponent(studioSlug)}`} className="text-sm underline">
            Sign in with a different email
          </a>
        </section>
      )}

      <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
        No payment was collected for this booking.
      </p>
    </div>
  );
}

function ConfirmationRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
      <dt
        className="flex-none text-[11px] font-medium uppercase sm:w-20"
        style={{ letterSpacing: "0.18em", color: "#6B6B6B" }}
      >
        {label}
      </dt>
      <dd className="text-[15px] text-[#0A0A0A]">{children}</dd>
    </div>
  );
}
