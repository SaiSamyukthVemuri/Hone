"use client";

import { useSubmissionTransition } from "@/components/use-submission-transition";
import { absorbUnconfirmedResponse } from "@/lib/reliability/server-action-transport";
import { EARLIER_ATTEMPT_MAY_HAVE_BOOKED, refusedBookingMessage } from "@/lib/booking/lost-booking-reply";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { requestPortalMagicLinkAction } from "@/app/portal/login/actions";
import { addDays } from "@/lib/booking/tz";
import {
  formatServiceLabel,
  groupServicesByModality,
  type ServiceMenuItem,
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
import { APPOINTMENT_SMS_CONSENT_VERSION_FIELD, appointmentSmsConsentText, smsConsentShown, type SmsConsentText } from "@/lib/sms/appointment-sms-copy";
import { CLIENT_PRIMARY, CLIENT_SECONDARY, DoneMark, StepBar, VisitFact, VisitFacts } from "@/components/booking/client-visit";
import { FOCUS_RING, INTERACTIVE_CARD, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { Skeleton } from "@/components/ui/skeleton";
import { REFERRAL_SOURCE_OPTIONS } from "@/lib/booking/referral-source";
import {
  buildBookingConfirmationCopy,
  smsConsentConfirmationLine,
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

const FIELD = cx("min-h-12 w-full rounded-xl border border-[#cfd0c8] bg-white px-4 py-2.5 text-[16px]", FOCUS_RING, UI_TRANSITION);
const TEXT_BUTTON = cx("inline-flex min-h-11 items-center rounded-sm text-[13px] text-[#5F5F5A] underline underline-offset-4 hover:text-[#0A0A0A] disabled:opacity-40", FOCUS_RING, UI_TRANSITION);

type ClientType = "new" | "existing" | null;

type Slot = { start: string; end: string; startLabel: string };

type Props = {
  slug: string;
  studioName: string;
  smsConsentText?: SmsConsentText | null;
  waitlistSmsLines?: ReadonlyArray<string> | null;
  studioAddress: string | null;
  services: ServiceMenuItem[];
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
  service: ServiceMenuItem | null;
  email: string;
  manageUrl: string | null;
  emailStatus: ConfirmationEmailStatus;
  selfService: { cancellation: boolean; reschedule: boolean };
  smsConsentNotSaved: boolean;
};

function combineAreasAndNotes(areas: string, notes: string): string {
  const trimmedAreas = areas.trim();
  const trimmedNotes = notes.trim();
  const parts: string[] = [];
  if (trimmedAreas) parts.push(`Areas: ${trimmedAreas}`);
  if (trimmedNotes) parts.push(`Notes: ${trimmedNotes}`);
  return parts.join("\n");
}

const TIME_GRID = "grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6";

function WeekLoading() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-3">
      <div className="flex min-h-11 items-center justify-between"><Skeleton className="h-4 w-24" /><Skeleton className="h-4 w-20" /></div>
      <div className="grid grid-cols-7 gap-1 sm:gap-2">
        {Array.from({ length: 7 }, (_, index) => <Skeleton key={index} className="h-20 rounded-xl" />)}
      </div>
      <Skeleton className="h-4 w-64 max-w-full" />
    </div>
  );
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

function formatLocalDate(localDate: string, currentYear = new Date().getFullYear()): string {
  const [y, m, d] = localDate.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return localDate;
  }
  const date = new Date(y, m - 1, d);
  const sameYear = date.getFullYear() === currentYear;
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
  smsConsentText = appointmentSmsConsentText(studioName),
  waitlistSmsLines,
  studioAddress,
  services,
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
  const showFirstVisit = verifyFirst && newClientAdmission === "open" && firstVisitSetup !== null;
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
  const [date, setDate] = useState(defaultDate);
  const [weekStart, setWeekStart] = useState(defaultDate);
  const [days, setDays] = useState<{ date: string; slots: Slot[] }[]>([]);
  const currentYear = new Date().getFullYear();
  const weekDays = useMemo(() => {
    if (verifyFirst && firstVisitSetup) return [];
    return days.map((day) => ({
      ...day,
      dateLabel: formatLocalDate(day.date, currentYear),
      weekday: new Date(day.date + "T12:00:00Z").toLocaleDateString("en-CA", { weekday: "short", timeZone: "UTC" }),
    }));
  }, [days, currentYear, verifyFirst, firstVisitSetup]);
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
  const smsOffer = smsConsentText ? JSON.stringify([slug, smsConsentShown(smsConsentText)]) : null;
  const [previousSmsOffer, setPreviousSmsOffer] = useState(smsOffer);
  if (smsOffer !== previousSmsOffer) {
    setPreviousSmsOffer(smsOffer);
    setSmsConsent(false);
  }
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [formError, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  const error = formError ?? unconfirmed;
  const [done, setDone] = useState<Confirmation | null>(null);
  const [loadingSlots, startLoading] = useTransition();
  const [submitting, startSubmitting] = useTransition();
  const submitLockRef = useRef(false);
  const bookingReplyLostRef = useRef(false);
  const keepErrorOnRefetchRef = useRef(false);
  const recoverInPlace = useRef(false);
  const [findingNext, startFindingNext] = useTransition();
  const nextSearchRevision = useRef(0);
  const [nextError, setNextError] = useState<string | null>(null);
  const [noneInHorizon, setNoneInHorizon] = useState(false);
  const [dateHistory, setDateHistory] = useState<string[]>([]);

  useEffect(() => {
    if (clientType == null) return;
    const stillVisible = visibleServices.some((s) => s.id === serviceId);
    if (stillVisible) return;
    setServiceId(visibleServices[0]?.id ?? "");
  }, [clientType, visibleServices, serviceId]);

  useEffect(() => {
    if (done || submitLockRef.current || showFirstVisit) return;
    if (clientType !== "new" || newClientBlocked || !serviceId || !weekStart || !consultationServices.some((s) => s.id === serviceId)) {
      setDays([]);
      setPicked(null);
      setError(null);
      setSlotsFailed(false);
      setNextError(null);
      setNoneInHorizon(false);
      return;
    }
    let cancelled = false;
    if (keepErrorOnRefetchRef.current) keepErrorOnRefetchRef.current = false;
    else setError(null);
    setSlotsFailed(false);
    setPicked(null);
    setNextError(null);
    setNoneInHorizon(false);
    startLoading(async () => {
      const r = await fetchPublicSlotsAction({ slug, serviceId, date: weekStart, week: true })
        .catch((error: unknown) => {
          if (!recoverInPlace.current && !cancelled) throw error;
          absorbUnconfirmedResponse(error);
        });
      if (cancelled) return;
      recoverInPlace.current = true;
      if (!r || !r.ok) {
        setError(r ? r.error : null);
        setDays([]);
        setSlotsFailed(true);
        return;
      }
      setDays(r.days ?? [{ date: weekStart, slots: r.slots }]);
    });
    return () => {
      cancelled = true;
    };
  }, [slug, serviceId, weekStart, clientType, newClientBlocked, showFirstVisit, slotsRetry, consultationServices, done]);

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
    setNextError(null);
    setNoneInHorizon(false);
    if (!days.some((day) => day.date === v)) setWeekStart(v);
    setDate(v);
  }

  useEffect(() => {
    return () => { nextSearchRevision.current += 1; };
  }, [slug, serviceId, clientType]);

  function onFindNext() {
    if (clientType == null) return;
    if (!serviceId) return;
    setError(null);
    setNextError(null);
    setNoneInHorizon(false);
    const revision = ++nextSearchRevision.current;
    const startFrom = addOneDayLocal(date);
    startFindingNext(async () => {
      const r = await fetchNextAvailableDateAction({
        slug,
        serviceId,
        fromDate: startFrom,
      }).catch(absorbUnconfirmedResponse);
      if (revision !== nextSearchRevision.current) return;
      if (!r || !r.ok) {
        setNextError(r ? r.error : "We couldn’t check later dates. Check your connection and try again.");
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
    setNextError(null);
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
    setUnconfirmed(null);
    setError(null);
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("client_type", clientType);
    fd.set("service_id", serviceId);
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
        } catch (error) {
          absorbUnconfirmedResponse(error);
          setUnconfirmed("We couldn’t confirm the email was sent. Check your inbox before trying again.");
        } finally {
          submitLockRef.current = false;
        }
      });
      return;
    }
    fd.set("sms_consent", smsConsentText && smsConsent ? "true" : "false");
    if (smsConsentText) fd.set(APPOINTMENT_SMS_CONSENT_VERSION_FIELD, smsConsentShown(smsConsentText));
    fd.set(MARKETING_CONSENT_FIELD, marketingConsent ? "true" : "false");
    fd.set("referral_source", referralSource);
    fd.set("notes", isNewClient ? combineAreasAndNotes(areasWanted, notes) : notes.trim());
    startSubmitting(async () => {
      let r: Awaited<ReturnType<typeof publicBookAppointmentAction>> | void;
      try {
        r = await publicBookAppointmentAction(fd).catch(absorbUnconfirmedResponse);
      } catch (error) {
        submitLockRef.current = false;
        throw error;
      }
      if (!r) {
        submitLockRef.current = false;
        bookingReplyLostRef.current = true;
        setUnconfirmed("We couldn’t confirm the booking. Check your appointment or contact the studio before trying again.");
        return;
      }
      if (!r.ok) {
        submitLockRef.current = false;
        if (r.code === "slot_taken") {
          setPicked(null);
          keepErrorOnRefetchRef.current = true;
          setSlotsRetry((n) => n + 1);
        }
        if (bookingReplyLostRef.current) setUnconfirmed(EARLIER_ATTEMPT_MAY_HAVE_BOOKED);
        setError(refusedBookingMessage(r.error, bookingReplyLostRef.current));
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
        smsConsentNotSaved: r.smsConsentNotSaved,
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
              className={cx("mt-auto", CLIENT_PRIMARY)}>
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
        <div className="flex items-center justify-between gap-3">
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
            className={TEXT_BUTTON}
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
        <div className="flex items-center justify-between gap-3">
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
            className={TEXT_BUTTON}
          >
            Change
          </button>
        </div>
        <div
          className="flex flex-col gap-4 rounded-2xl border border-[#dedfd8] bg-white p-6"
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
            className={cx("self-start", CLIENT_PRIMARY)}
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
          className={cx(TEXT_BUTTON, "self-start")}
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
          className={cx(TEXT_BUTTON, "self-start")}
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
        smsLines={waitlistSmsLines}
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
          className={cx(TEXT_BUTTON, "self-start")}
        >
          Change
        </button>
      </div>
    );
  }

  if (showFirstVisit) {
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

  const selectedDay = weekDays.find((day) => day.date === date);
  const slots = selectedDay?.slots ?? [];
  const dateLabel = selectedDay?.dateLabel ?? formatLocalDate(date, currentYear);

  return (
    <form onSubmit={submit} onChangeCapture={() => { recoverInPlace.current = true; }} className="flex flex-col gap-8">
      <fieldset disabled={submitting} className="contents">
      {progress && <BookingProgress progress={progress} />}
      <div className="flex items-center justify-between gap-3">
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
          className={TEXT_BUTTON}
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
            className={FIELD}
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
        <Field label="Date" required>
          <input
            type="date"
            disabled={findingNext || submitting}
            value={date}
            min={minDate}
            max={maxDate}
            onChange={(e) => onDate(e.target.value)}
            className={FIELD}
          />
        </Field>
      </div>

      {loadingSlots && <WeekLoading />}
      {!loadingSlots && !slotsFailed && weekDays.length > 0 && (
        <div role="group" aria-label="Week availability" className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 text-xs">
            <button type="button" disabled={findingNext || submitting || weekStart <= minDate}
              className={TEXT_BUTTON}
              onClick={() => onDate(addDays(weekStart, -7) < minDate ? minDate : addDays(weekStart, -7))}>
              Previous week
            </button>
            <span className="text-center text-[#62655b]">{timeZone?.replaceAll("_", " ") ?? "Studio time"}</span>
            <button type="button" disabled={findingNext || submitting || addDays(weekStart, 7) > maxDate}
              className={TEXT_BUTTON}
              onClick={() => onDate(addDays(weekStart, 7))}>
              Next week
            </button>
          </div>
          <div className="grid grid-cols-7 gap-1 sm:gap-2">
            {weekDays.map((day) => (
              <button type="button" key={day.date} aria-pressed={day.date === date}
                aria-label={`${day.dateLabel}, ${day.slots.length} times`}
                disabled={findingNext || submitting}
                className={cx("flex min-h-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-[#dedfd8] bg-white text-xs tabular-nums hover:border-[#8b8d84] aria-pressed:border-[#171914] aria-pressed:bg-[#171914] aria-pressed:text-white", !day.slots.length && "text-[#5F5F5A]", FOCUS_RING, UI_TRANSITION)}
                onClick={() => onDate(day.date)}>
                <span>{day.weekday}</span>
                <span className="text-lg font-medium">{Number(day.date.slice(-2))}</span>
                <span className={cx("text-[11px]", day.slots.length > 0 && "opacity-80")}>{day.slots.length || "None"}</span>
              </button>
            ))}
          </div>
          <span className="text-xs text-[#62655b]">The number under each day is how many times are open.</span>
        </div>
      )}
      <div className="flex flex-col gap-3">
        <span
          className="text-[13px] font-medium"
          style={{ color: "#6B6B6B" }}
        >
          {`Available times for ${dateLabel}`}
        </span>
        {loadingSlots ? (
          <div role="status" className={TIME_GRID}>
            <span className="sr-only">Loading slots…</span>
            {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-11 rounded-full" />)}
          </div>
        ) : slotsFailed ? (
          <div className="flex flex-col gap-3" role="alert" data-testid="slots-load-failed">
            <p className="text-sm text-[#6B6B6B]">
              {`Times for ${dateLabel} could not be loaded. This is not the same as no availability.`}
            </p>
            <button
              type="button"
              onClick={() => setSlotsRetry((n) => n + 1)}
              className={cx("self-start", CLIENT_SECONDARY)}
            >
              Try again
            </button>
          </div>
        ) : slots.length === 0 ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-[#6B6B6B]">
              {`No availability on ${dateLabel}.`}
            </p>
            {noneInHorizon ? (
              <p className="text-sm text-[#6B6B6B]">
                No availability within the current booking window. Please
                check back later or contact the studio.
              </p>
            ) : (
              <button
                type="button"
                onClick={onFindNext}
                disabled={findingNext}
                className={cx("self-start", CLIENT_SECONDARY)}
              >
                {findingNext ? "Finding…" : "Next available"}
              </button>
            )}
            {dateHistory.length > 0 && (
              <button
                type="button"
                onClick={onPrevious}
                disabled={findingNext}
                className={cx("self-start", CLIENT_SECONDARY)}
              >
                Back to previous result
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className={TIME_GRID}>
              {slots.map((s) => {
                const sel = picked?.start === s.start;
                return (
                  <button
                    key={s.start}
                    type="button"
                    onClick={() => setPicked(s)}
                    aria-pressed={sel}
                    className={cx("min-h-11 cursor-pointer rounded-full border border-[#cfd0c8] bg-white px-2 py-2 text-sm font-medium tabular-nums text-[#171914] hover:border-[#8b8d84] aria-pressed:border-[#171914] aria-pressed:bg-[#171914] aria-pressed:text-white", FOCUS_RING, UI_TRANSITION)}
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
                  className={cx("self-start", CLIENT_SECONDARY)}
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
                className={cx("self-start", CLIENT_SECONDARY)}
              >
                Back to previous result
              </button>
            )}
          </div>
        )}
        {nextError && <p role="alert" className="text-sm text-danger-fg">{nextError}</p>}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Your name" required>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className={FIELD}
          />
        </Field>
        <Field label="Email" required>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className={FIELD}
          />
        </Field>
      </div>

      <Field label="Phone" required>
        <input
          type="tel"
          value={phone}
          onChange={(e) => {
            setPhone(e.target.value);
            setSmsConsent(false);
          }}
          required
          className={FIELD}
        />
      </Field>

      {!verifyFirst && (
        <>
          {smsConsentText ? <AppointmentSmsConsent text={smsConsentText} checked={smsConsent} onChange={setSmsConsent} /> : null}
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
                className={cx(FIELD, "resize-none")}
              />
            </Field>
          )}
          <Field label="Anything else?">
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={cx(FIELD, "resize-none")}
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
            className={FIELD}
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
          aria-busy={submitting || undefined}
          className={CLIENT_PRIMARY}
        >
          {verifyFirst
            ? submitting ? "Sending…" : "Continue with email"
            : submitting ? "Booking…" : "Book appointment"}
        </button>
        <span role="alert" data-testid="booking-error" className="text-sm text-danger-fg">
          {error ?? ""}
        </span>
      </div>
      </fieldset>
    </form>
  );
}

function BookingProgress({ progress }: { progress: PublicBookingProgress }) {
  return (
    <p
      data-testid="booking-progress"
      className="flex flex-col gap-2 text-[13px] font-medium text-[#5F5F5A]"
    >
      <StepBar step={progress.step} total={progress.total} className="max-w-[320px]" />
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
          className={cx("flex flex-1 flex-col items-start gap-1 rounded-2xl border border-[#cfd0c8] bg-white px-5 py-4 text-left text-[#0A0A0A]", INTERACTIVE_CARD)}
        >
          <span className="text-[16px] font-medium">
            I&rsquo;m a new client
          </span>
          <span className="text-[13px] text-[#5F5F5A]">
            Start with a consultation.
          </span>
        </button>
        <button
          type="button"
          onClick={() => onChoose("existing")}
          className={cx("flex flex-1 flex-col items-start gap-1 rounded-2xl border border-[#cfd0c8] bg-white px-5 py-4 text-left text-[#0A0A0A]", INTERACTIVE_CARD)}
        >
          <span className="text-[16px] font-medium">
            I&rsquo;m an existing client
          </span>
          <span className="text-[13px] text-[#5F5F5A]">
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
        className="text-[13px] font-medium"
        style={{ color: "#6B6B6B" }}
      >
        {label}
        {required && (
          <span
            aria-hidden
            className="ml-1 text-red-600"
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
  const [sending, startSending] = useSubmissionTransition();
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
        <p className="flex items-center gap-3 text-[15px] font-medium text-success-fg">
          <DoneMark />
          Confirmed
        </p>
        <h2
          className="font-[var(--font-fraunces)] mt-4 text-[32px] font-bold leading-tight md:text-[40px]"
          style={{ letterSpacing: "-0.025em" }}
        >
          Your appointment is booked
        </h2>
      </div>

      <VisitFacts>
        {serviceName && (
          <VisitFact label="Service">
            {serviceName}
            {durationMinutes != null && <span className="text-[#5F5F5A]"> · {durationMinutes} min</span>}
          </VisitFact>
        )}
        <VisitFact label="When" lead>{formattedDate} · {confirmation.when}</VisitFact>
        <VisitFact label="Where">
          <span className="font-medium">{studioName}</span>
          {studioAddress && (
            <>
              <br />
              <span className="text-[#5F5F5A]">{studioAddress}</span>
            </>
          )}
        </VisitFact>
      </VisitFacts>

      <div className="flex flex-col gap-3">
        <h3
          className="text-[13px] font-medium"
          style={{ color: "#6B6B6B" }}
        >
          What happens next
        </h3>
        <ul className="flex flex-col gap-2 text-[16px] leading-relaxed text-[#0A0A0A]">
          {copy.steps.map((step) => (
            <li key={step}>{emphasiseEmail(step, confirmation.email)}</li>
          ))}
          {smsConsentConfirmationLine(confirmation.smsConsentNotSaved) && (
            <li data-testid="sms-consent-not-saved">{smsConsentConfirmationLine(confirmation.smsConsentNotSaved)}</li>
          )}
        </ul>
      </div>

      {confirmation.manageUrl ? (
      <div className="flex flex-col gap-3">
        <a
          href={confirmation.manageUrl}
          className={cx("self-start", CLIENT_PRIMARY)}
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
            <p role="status" className="text-sm">{linkStatus} Open it and confirm to continue.</p>
          ) : (
            <button type="button" disabled={sending} onClick={sendPortalLink}
              className={CLIENT_SECONDARY}>
              {sending ? "Sending…" : "Email me a secure portal link"}
            </button>
          )}
          {linkError && <p role="alert" className="text-sm text-danger-fg">{linkError}</p>}
          <a href={`/portal/login?studio=${encodeURIComponent(studioSlug)}`} className={TEXT_BUTTON}>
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
