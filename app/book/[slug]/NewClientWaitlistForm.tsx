"use client";

import { lostResponse } from "@/lib/actions/action-result";
import { useId, useRef, useState } from "react";
import { useSubmissionTransition } from "@/components/use-submission-transition";
import { CLIENT_PANEL, CLIENT_PRIMARY, DoneMark } from "@/components/booking/client-visit";
import { submitNewClientBookingWaitlistAction } from "./waitlist-actions";
import { WaitlistSmsConsentFieldset } from "@/components/sms/WaitlistSmsConsentFieldset";
import {
  SMS_CONSENT_ANSWER_FIELD,
  SMS_CONSENT_ANSWER_NO,
  SMS_CONSENT_ANSWER_YES,
} from "@/lib/waitlist/prospect-sms-consent";
import {
  NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED,
  validateWaitlistPhone,
  WAITLIST_PHONE_HELP,
  WAITLIST_PHONE_LABEL,
  WAITLIST_PHONE_MAX,
} from "@/lib/waitlist/signup-contact";

const INK = "#0A0A0A";
const MUTED = "#6B6B6B";

const NOT_A_RESERVATION = "Joining the waitlist does not reserve an appointment.";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A0A0A] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FAFAF7]";

const TEXT_INPUT_CLASS = `min-h-12 w-full max-w-full rounded-xl border border-[#cfd0c8] bg-white px-4 py-2.5 text-[16px] outline-none ${FOCUS_RING}`;

const collectionNotice = (asksAboutTexts: boolean) =>
  `use the name, email and phone number you enter here${asksAboutTexts ? ", and whether you agreed to text messages," : ""} to manage this waitlist and contact you about availability.`;

export function NewClientWaitlistJoinedPanel({ studioName }: { studioName: string }) {
  return (
    <div
      className={`flex w-full max-w-full flex-col gap-4 ${CLIENT_PANEL}`}
      role="status"
      aria-live="polite"
    >
      <DoneMark />
      <h2
        className="font-[var(--font-fraunces)] text-[24px] font-bold leading-tight md:text-[28px]"
        style={{ letterSpacing: "-0.02em" }}
      >
        You&rsquo;re on the waitlist.
      </h2>
      <p className="text-[15px] leading-[1.6]" style={{ color: INK }}>
        {studioName} will contact you when consultation and treatment
        availability can be offered.
      </p>
      <p className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
        {NOT_A_RESERVATION}
      </p>
    </div>
  );
}

export function NewClientWaitlistForm({
  slug,
  studioName,
  smsLines,
  onContinueAsExistingClient,
}: {
  slug: string;
  studioName: string;
  smsLines?: ReadonlyArray<string> | null;
  onContinueAsExistingClient: () => void;
}) {
  const nameId = useId();
  const emailId = useId();
  const phoneId = useId();
  const phoneNoteId = useId();
  const phoneErrorId = useId();
  const smsQuestionId = useId();
  const phoneInput = useRef<HTMLInputElement>(null);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [smsAnswer, setSmsAnswer] = useState<
    typeof SMS_CONSENT_ANSWER_YES | typeof SMS_CONSENT_ANSWER_NO | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);
  const [submitting, startSubmitting] = useSubmissionTransition();

  // Constraint: null means the studio can't text, so nobody is asked and no consent is recorded.
  const asksAboutTexts = smsLines !== null;
  const smsOffer = asksAboutTexts ? JSON.stringify([slug, studioName, smsLines]) : null;
  const [previousSmsOffer, setPreviousSmsOffer] = useState(smsOffer);
  if (smsOffer !== previousSmsOffer) {
    setPreviousSmsOffer(smsOffer);
    setSmsAnswer(null);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setPhoneError(null);
    const phoneCheck = validateWaitlistPhone(phone);
    if (!phoneCheck.ok) {
      setPhoneError(phoneCheck.error);
      phoneInput.current?.focus();
      return;
    }
    if (asksAboutTexts && !smsAnswer) {
      setError(NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED);
      return;
    }
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("name", name);
    fd.set("email", email);
    fd.set("phone", phone);
    fd.set(SMS_CONSENT_ANSWER_FIELD, asksAboutTexts && smsAnswer ? smsAnswer : SMS_CONSENT_ANSWER_NO);
    startSubmitting(async () => {
      const result = await submitNewClientBookingWaitlistAction(fd).catch(
        lostResponse("We couldn’t confirm your waitlist request. Check your connection before trying again."),
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setJoined(true);
    });
  }

  if (joined) return <NewClientWaitlistJoinedPanel studioName={studioName} />;

  return (
    <div className="flex w-full max-w-full flex-col gap-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <p className="text-[13px]" style={{ color: MUTED }}>
          Booking as a{" "}
          <strong className="font-medium" style={{ color: INK }}>
            new client
          </strong>
          .
        </p>
        <button
          type="button"
          disabled={submitting}
          onClick={onContinueAsExistingClient}
          className={`inline-flex min-h-11 items-center text-[13px] underline underline-offset-4 ${FOCUS_RING}`}
          style={{ color: MUTED }}
        >
          Already a client? Continue booking.
        </button>
      </div>

      <form
        onSubmit={submit}
        noValidate
        className={`flex w-full max-w-full flex-col gap-5 ${CLIENT_PANEL}`}
      >
        <fieldset disabled={submitting} className="contents">
        <div className="flex flex-col gap-3">
          <h2
            className="font-[var(--font-fraunces)] text-[24px] font-bold leading-tight md:text-[28px]"
            style={{ letterSpacing: "-0.02em" }}
          >
            Join the new-client waitlist
          </h2>
          <p className="text-[15px] leading-[1.6]" style={{ color: INK }}>
            {studioName} is currently booking new clients from a waitlist so we
            can make sure treatment can begin soon after your consultation.
          </p>
        </div>

        <div className="flex w-full flex-col gap-1">
          <label htmlFor={nameId} className="text-[13px] font-medium" style={{ color: MUTED }}>
            Name <span aria-hidden="true">*</span>
          </label>
          <input
            id={nameId}
            name="name"
            type="text"
            required
            autoComplete="name"
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={TEXT_INPUT_CLASS}
            style={{ color: INK }}
          />
        </div>

        <div className="flex w-full flex-col gap-1">
          <label htmlFor={emailId} className="text-[13px] font-medium" style={{ color: MUTED }}>
            Email <span aria-hidden="true">*</span>
          </label>
          <input
            id={emailId}
            name="email"
            type="email"
            required
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={TEXT_INPUT_CLASS}
            style={{ color: INK }}
          />
        </div>

        <div className="flex w-full flex-col gap-1">
          <label htmlFor={phoneId} className="text-[13px] font-medium" style={{ color: MUTED }}>
            {WAITLIST_PHONE_LABEL} <span aria-hidden="true">*</span>
          </label>
          <input
            ref={phoneInput}
            id={phoneId}
            name="phone"
            type="tel"
            required
            aria-required="true"
            aria-invalid={phoneError ? true : undefined}
            inputMode="tel"
            autoComplete="tel"
            maxLength={WAITLIST_PHONE_MAX}
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value);
              setSmsAnswer(null);
              if (phoneError) setPhoneError(null);
            }}
            aria-describedby={phoneError ? `${phoneNoteId} ${phoneErrorId}` : phoneNoteId}
            className={TEXT_INPUT_CLASS}
            style={{ color: INK }}
          />
          <p id={phoneNoteId} className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
            {WAITLIST_PHONE_HELP}
          </p>
          {phoneError && (
            <p
              id={phoneErrorId}
              role="alert"
              className="text-[13px] leading-[1.6] text-danger-fg"
              data-testid="waitlist-phone-error"
            >
              {phoneError}
            </p>
          )}
        </div>

        {smsLines !== null ? <WaitlistSmsConsentFieldset questionId={smsQuestionId} answer={smsAnswer} onChange={setSmsAnswer} lines={smsLines} /> : null}

        <div className="flex flex-col gap-3">
          <button
            type="submit"
            disabled={submitting}
            aria-busy={submitting || undefined}
            className={`w-full sm:w-auto sm:self-start ${CLIENT_PRIMARY} ${FOCUS_RING}`}
          >
            {submitting ? "Joining…" : "Join waitlist"}
          </button>
          <p className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
            {NOT_A_RESERVATION}
          </p>
          <p className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
            {studioName} and Hone {collectionNotice(asksAboutTexts)} See Hone&rsquo;s{" "}
            <a
              href="/privacy"
              target="_blank"
              rel="noreferrer"
              className={`underline ${FOCUS_RING}`}
              style={{ color: INK }}
            >
              Privacy Policy
            </a>
            .
          </p>
          {error && (
            <span role="alert" className="text-[13px] text-danger-fg">
              {error}
            </span>
          )}
        </div>
        </fieldset>
      </form>
    </div>
  );
}
