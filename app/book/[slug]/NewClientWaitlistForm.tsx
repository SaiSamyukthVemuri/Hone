"use client";

import { useId, useRef, useState, useTransition } from "react";
import { submitNewClientBookingWaitlistAction } from "./waitlist-actions";
import { WaitlistSmsConsentFieldset } from "@/components/sms/WaitlistSmsConsentFieldset";
import {
  SMS_CONSENT_ANSWER_FIELD,
  SMS_CONSENT_ANSWER_NO,
  SMS_CONSENT_ANSWER_YES,
  SMS_JOIN_CONSENT_QUESTION,
  SMS_OPERATIONAL_CONSENT_DECLINED_NOTE,
} from "@/lib/waitlist/prospect-sms-consent";
import {
  NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED,
  validateWaitlistPhone,
  WAITLIST_PHONE_HELP,
  WAITLIST_PHONE_LABEL,
  WAITLIST_PHONE_MAX,
} from "@/lib/waitlist/signup-contact";

const CARD_BG = "#FAFAF7";
const CARD_BORDER = "#E5E2D9";
const INK = "#0A0A0A";
const MUTED = "#6B6B6B";

const NOT_A_RESERVATION = "Joining the waitlist does not reserve an appointment.";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A0A0A] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FAFAF7]";

const TEXT_INPUT_CLASS = `w-full max-w-full bg-transparent py-2 text-[16px] outline-none ${FOCUS_RING}`;

const COLLECTION_NOTICE =
  "use the name, email and phone number you enter here, and whether you agreed to text messages, to manage this waitlist and contact you about availability.";

export function NewClientWaitlistJoinedPanel({ studioName }: { studioName: string }) {
  return (
    <div
      className="flex w-full max-w-full flex-col gap-4 p-6"
      style={{ backgroundColor: CARD_BG, border: `1px solid ${CARD_BORDER}` }}
      role="status"
      aria-live="polite"
    >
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
  onContinueAsExistingClient,
}: {
  slug: string;
  studioName: string;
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
  const [submitting, startSubmitting] = useTransition();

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
    if (!smsAnswer) {
      setError(NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED);
      return;
    }
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("name", name);
    fd.set("email", email);
    fd.set("phone", phone);
    if (smsAnswer) fd.set(SMS_CONSENT_ANSWER_FIELD, smsAnswer);
    startSubmitting(async () => {
      const result = await submitNewClientBookingWaitlistAction(fd);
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
          onClick={onContinueAsExistingClient}
          className={`text-[13px] underline ${FOCUS_RING}`}
          style={{ color: MUTED }}
        >
          Already a client? Continue booking.
        </button>
      </div>

      <form
        onSubmit={submit}
        noValidate
        className="flex w-full max-w-full flex-col gap-5 p-6"
        style={{ backgroundColor: CARD_BG, border: `1px solid ${CARD_BORDER}` }}
      >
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
          <label htmlFor={nameId} className="text-[12px] uppercase tracking-[0.1em]" style={{ color: MUTED }}>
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
            style={{ borderBottom: `1px solid ${INK}`, color: INK }}
          />
        </div>

        <div className="flex w-full flex-col gap-1">
          <label htmlFor={emailId} className="text-[12px] uppercase tracking-[0.1em]" style={{ color: MUTED }}>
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
            style={{ borderBottom: `1px solid ${INK}`, color: INK }}
          />
        </div>

        <div className="flex w-full flex-col gap-1">
          <label htmlFor={phoneId} className="text-[12px] uppercase tracking-[0.1em]" style={{ color: MUTED }}>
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
              if (phoneError) setPhoneError(null);
            }}
            aria-describedby={phoneError ? `${phoneNoteId} ${phoneErrorId}` : phoneNoteId}
            className={TEXT_INPUT_CLASS}
            style={{ borderBottom: `1px solid ${INK}`, color: INK }}
          />
          <p id={phoneNoteId} className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
            {WAITLIST_PHONE_HELP}
          </p>
          {phoneError && (
            <p
              id={phoneErrorId}
              role="alert"
              className="text-[13px] leading-[1.6] text-red-600"
              data-testid="waitlist-phone-error"
            >
              {phoneError}
            </p>
          )}
        </div>

        <WaitlistSmsConsentFieldset questionId={smsQuestionId} answer={smsAnswer} onChange={setSmsAnswer} />

        <div className="flex flex-col gap-3">
          <button
            type="submit"
            disabled={submitting}
            className={`flex min-h-[44px] w-full items-center justify-center px-6 py-3 text-[13px] font-medium uppercase disabled:opacity-60 sm:w-auto sm:self-start ${FOCUS_RING}`}
            style={{ backgroundColor: INK, color: CARD_BG, letterSpacing: "0.1em" }}
          >
            {submitting ? "Joining…" : "Join waitlist"}
          </button>
          <p className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
            {NOT_A_RESERVATION}
          </p>
          <p className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
            {studioName} and Hone {COLLECTION_NOTICE} See Hone&rsquo;s{" "}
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
            <span role="alert" className="text-[13px] text-red-600">
              {error}
            </span>
          )}
        </div>
      </form>
    </div>
  );
}
