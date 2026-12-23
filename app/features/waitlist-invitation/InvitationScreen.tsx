"use client";

import { useState } from "react";
import type {
  BookingRefusal,
  ProofNotice,
  InvitationClosedReason,
  InvitationViewState,
  OfferedDay,
  OfferedSlot,
  OfferPresentation,
  RecoverableProofFailure,
  UnprovenProofStage,
} from "@/lib/waitlist/invitation-offer";
import { CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import { useEarlyAnswer } from "@/lib/forms/early-answers";
import { DECLINE_CONFIRMATION, WITHDRAWAL_CONFIRMATION } from "@/lib/waitlist/decline-copy";
import type { NoTimesWorkAnswers } from "@/lib/waitlist/decline-responses";
import { NoTimesWorkForm } from "./NoTimesWorkForm";

type Props = {
  state: InvitationViewState;
  selectedSlotStart: string | null;
  onSelectSlot: (slot: OfferedSlot) => void;
  onBook: () => void;
  onDecline: () => void;
  onTimesDontWork?: (note: string) => void;
  onNoTimesWork?: (answers: NoTimesWorkAnswers) => void;
  onNoLongerNeed?: () => void;
  onRetry: () => void;
  onRequestCode: () => void;
  onSubmitCode: (code: string) => void;
  typedPhone?: string;
  onTypedPhoneChange?: (value: string) => void;
  pending?: boolean;
};

export function InvitationScreen({
  state,
  selectedSlotStart,
  onSelectSlot,
  onBook,
  onDecline,
  onTimesDontWork,
  onNoTimesWork,
  onNoLongerNeed,
  onRetry,
  onRequestCode,
  onSubmitCode,
  typedPhone = "",
  onTypedPhoneChange,
  pending = false,
}: Props) {
  return <main className="mx-auto w-full max-w-md px-4 py-8">{renderState()}</main>;

  function renderState() {
    switch (state.kind) {
      case "loading":
        return <LoadingView />;
      case "error":
        return <ErrorView retryable={state.retryable} onRetry={onRetry} />;
      case "declined":
        return <DeclinedView keptOnList={state.keptOnList === true} answered={state.answered} />;
      case "closed":
        return <ClosedView reason={state.reason} presentation={state.presentation} />;
      case "booked":
        return (
          <BookedView
            presentation={state.presentation}
            startLabel={state.startLabel}
            dateLabel={state.dateLabel}
          />
        );
      case "proof":
        return (
          <ProofView
            presentation={state.presentation}
            windowDescription={state.windowDescription}
            stage={state.stage}
            notice={state.notice}
            onRequestCode={onRequestCode}
            onSubmitCode={onSubmitCode}
            pending={pending}
          />
        );
      case "offer":
        return (
          <OfferView
            presentation={state.presentation}
            days={state.days}
            windowDescription={state.windowDescription}
            refusal={state.refusal}
            phoneRequired={state.phoneRequired === true}
            bookingNotice={state.bookingNotice}
            noTimeDays={state.noTimeDays}
            inviteOpenUntil={state.inviteOpenUntil}
            typedPhone={typedPhone}
            onTypedPhoneChange={onTypedPhoneChange}
            selectedSlotStart={selectedSlotStart}
            onSelectSlot={onSelectSlot}
            onBook={onBook}
            onDecline={onDecline}
            onTimesDontWork={onTimesDontWork}
            onNoTimesWork={onNoTimesWork}
            onNoLongerNeed={onNoLongerNeed}
            onRetry={onRetry}
            pending={pending}
          />
        );
      default:
        return assertNeverState(state);
    }
  }
}

const PROOF_NOTICE_COPY: Record<ProofNotice, string> = {
  proof_lapsed: "We couldn’t confirm it was you. Request a new code and try again.",
  decline_unavailable: "We couldn’t complete that just now. Please try again in a moment.",
  proof_not_retained:
    "Your code was correct, but we couldn’t keep you signed in. Please request a new code.",
};

const BOOKING_REFUSAL_COPY: Record<BookingRefusal, string> = {
  card_required: "Your invitation hasn’t been used. Save or replace your card in the client portal, then try again. If you don’t have portal access, contact the studio.",
  slot_taken: "That time was just taken. Please pick another time.",
  not_permitted: "Your invitation doesn't cover that time. Please choose one of the times shown.",
  unavailable: "We couldn't complete that booking. Please try again in a moment.",
  note_invalid: "Your message can’t be saved as written. Please use plain text and try again.",
  contact_invalid: "That phone number can’t be used. Please check it and try again.",
  feedback_unavailable: "We couldn't save that just now. Nothing has changed, so please try again.",
};

function assertNeverState(state: never): null {
  void state;
  return null;
}

function LoadingView() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-live="polite">
      <p className="text-sm text-[#6B6B6B]">Loading your invitation…</p>
      <div className="h-6 w-2/3 animate-pulse bg-[#F5F2EB]" />
      <div className="h-24 w-full animate-pulse bg-[#F5F2EB]" />
    </div>
  );
}

function ErrorView({ retryable, onRetry }: { retryable: boolean; onRetry: () => void }) {
  return (
    <div className="flex flex-col gap-4" role="alert">
      <h1 className="text-xl text-[#0A0A0A]">This link isn’t working</h1>
      <p className="text-sm text-[#6B6B6B]">
        {retryable
          ? "We couldn’t load your invitation just now."
          : "This invitation link is no longer valid. If you think it should be, please contact the studio."}
      </p>
      {retryable ? (
        <button
          type="button"
          onClick={onRetry}
          className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full bg-[#0A0A0A] px-4 text-sm text-[#FAFAF7]`}
        >
          Try again
        </button>
      ) : null}
    </div>
  );
}

function DeclinedView({ keptOnList, answered }: { keptOnList: boolean; answered?: "answers" | "withdrawal" }) {
  if (answered === "answers") {
    return (
      <div className="flex flex-col gap-4" data-testid="declined-answers">
        <h1 className="text-xl text-[#0A0A0A]">Thanks. Your reply is saved for the studio</h1>
        <p className="text-sm text-[#6B6B6B]">{DECLINE_CONFIRMATION}</p>
      </div>
    );
  }
  if (answered === "withdrawal") {
    return (
      <div className="flex flex-col gap-4" data-testid="declined-withdrawal">
        <h1 className="text-xl text-[#0A0A0A]">Thanks</h1>
        <p className="text-sm text-[#6B6B6B]">{WITHDRAWAL_CONFIRMATION}</p>
      </div>
    );
  }
  if (keptOnList) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl text-[#0A0A0A]">Thanks. Your reply is saved for the studio</h1>
        <p className="text-sm text-[#6B6B6B]">
          You keep your original join date. This invitation is closed, so these times can’t be
          booked from this link. The studio decides who is invited next and may send you a new
          invitation; nothing is booked or held in the meantime.
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl text-[#0A0A0A]">This invitation is closed</h1>
      <p className="text-sm text-[#6B6B6B]">
        You’ve declined these times. Nothing is booked. If you’d still like to be seen, please
        contact the studio; they can put you back on the waiting list in your original place.
      </p>
    </div>
  );
}

const CLOSED_COPY: Record<InvitationClosedReason, { title: string; body: string }> = {
  expired: {
    title: "This invitation has expired",
    body: "This offer was only held for a short time and has now lapsed. Please contact the studio if you’d still like an appointment.",
  },
  revoked: {
    title: "This invitation is no longer available",
    body: "The studio has withdrawn this offer. Please contact them directly if you’d still like an appointment.",
  },
  already_redeemed: {
    title: "This appointment is already booked",
    body: "This invitation has already been used. Check your email for the confirmation, or contact the studio.",
  },
  already_used: {
    title: "This invitation has already been used",
    body: "This invitation has already been used. Check your confirmation email or contact the studio.",
  },
  used_contact_studio: {
    title: "This invitation has already been used",
    body: "This invitation has already been used. Please contact the studio about this invitation.",
  },
  consumed_without_booking: {
    title: "We couldn’t finish booking your appointment",
    body: "Your invitation was used, but the appointment didn’t go through, so nothing is booked. Please contact the studio and they can book the time for you.",
  },
  booking_outcome_unknown: {
    title: "We couldn’t confirm your booking",
    body: "Your invitation was used, but we couldn’t confirm whether the appointment went through. Please don’t try to book again. Contact the studio and they can check whether your appointment exists.",
  },
  studio_managed: {
    title: "Contact the studio to book",
    body: "Appointments are managed directly by the studio. Please contact the studio to arrange an appointment or change an existing booking. Your invitation and waitlist entry have not been changed.",
  },
  unsupported_offer: {
    title: "This invitation can’t be booked online",
    body: "This offer is for a service we can’t book through this link. Please contact the studio and they can arrange your appointment.",
  },
  admission_closed: {
    title: "The studio isn’t taking new-client bookings right now",
    body: "The studio isn’t taking new-client bookings right now, so you can’t book through this link yet. Your invitation hasn’t been used. Please contact the studio.",
  },
  admission_unreadable: {
    title: "This link can’t be used to book right now",
    body: "This link can’t be used to book right now. Your invitation hasn’t been used. Please contact the studio.",
  },
  declined: {
    title: "You’ve already declined this offer",
    body: "If you’d still like an appointment, please contact the studio directly.",
  },
  no_longer_active: {
    title: "This invitation is no longer active",
    body: "This invitation is no longer active. If you’d still like an appointment, please contact the studio.",
  },
};

function ClosedView({
  reason,
  presentation,
}: {
  reason: InvitationClosedReason;
  presentation: OfferPresentation | null;
}) {
  const copy = CLOSED_COPY[reason];
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl text-[#0A0A0A]">{copy.title}</h1>
      {presentation ? (
        <p className="text-sm text-[#6B6B6B]">
          {presentation.serviceName} at {presentation.studioName}
        </p>
      ) : null}
      <p className="text-sm text-[#6B6B6B]">{copy.body}</p>
    </div>
  );
}

function BookedView({
  presentation,
  startLabel,
  dateLabel,
}: {
  presentation: OfferPresentation;
  startLabel: string;
  dateLabel: string;
}) {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-xl text-[#0A0A0A]">You’re booked</h1>
      <p className="text-sm text-[#0A0A0A]">
        {presentation.serviceName} · {dateLabel} at {startLabel}
      </p>
      <p className="text-sm text-[#6B6B6B]">
        {presentation.studioName} will send a confirmation. Add it to your calendar from that email.
      </p>
    </div>
  );
}

function OfferView({
  presentation,
  days,
  windowDescription,
  refusal,
  phoneRequired,
  bookingNotice,
  noTimeDays,
  inviteOpenUntil,
  typedPhone,
  onTypedPhoneChange,
  selectedSlotStart,
  onSelectSlot,
  onBook,
  onDecline,
  onTimesDontWork,
  onNoTimesWork,
  onNoLongerNeed,
  onRetry,
  pending,
}: {
  presentation: OfferPresentation;
  days: readonly OfferedDay[];
  windowDescription: string;
  refusal?: BookingRefusal;
  phoneRequired: boolean;
  bookingNotice?: string;
  noTimeDays?: string[];
  inviteOpenUntil?: string;
  typedPhone: string;
  onTypedPhoneChange?: (value: string) => void;
  selectedSlotStart: string | null;
  onSelectSlot: (slot: OfferedSlot) => void;
  onBook: () => void;
  onDecline: () => void;
  onTimesDontWork?: (note: string) => void;
  onNoTimesWork?: (answers: NoTimesWorkAnswers) => void;
  onNoLongerNeed?: () => void;
  onRetry: () => void;
  pending: boolean;
}) {
  const [note, setNote] = useState("");
  const earlyNote = useEarlyAnswer<HTMLTextAreaElement>((box) => setNote(box.value));
  const earlyPhone = useEarlyAnswer<HTMLInputElement>((box) => onTypedPhoneChange?.(box.value));
  const empty = days.length === 0;
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <p className="text-sm text-[#6B6B6B]">{presentation.studioName}</p>
        <h1 className="text-xl text-[#0A0A0A]">{presentation.serviceName}</h1>
        <p className="text-sm text-[#6B6B6B]">{presentation.serviceDurationMinutes} minutes</p>
      </header>

      {refusal ? (
        <p
          role="alert"
          className="rounded-md bg-[#FDF2F2] px-3 py-2 text-sm text-[#8A2A2A]"
        >
          {BOOKING_REFUSAL_COPY[refusal]}
        </p>
      ) : null}

      {inviteOpenUntil ? (
        <p className="text-sm text-[#0A0A0A]" data-testid="invite-open-until">
          Book by {inviteOpenUntil}: after that this invitation closes. The days below are the
          days you can choose from.
        </p>
      ) : null}

      <section className="flex flex-col gap-1 bg-[#F5F2EB] p-4">
        <h2 className="text-sm text-[#0A0A0A]">Available consultation times</h2>
        <p className="text-sm text-[#6B6B6B]">{windowDescription}</p>
      </section>

      {empty ? (
        <section className="flex flex-col gap-3" aria-live="polite">
          <p className="text-sm text-[#6B6B6B]">
            Nothing is open in these times right now. Try again, or
            let the studio know these times don’t work.
          </p>
          <button
            type="button"
            onClick={onRetry}
            className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full border border-[#0A0A0A] px-4 text-sm text-[#0A0A0A]`}
          >
            Check again
          </button>
        </section>
      ) : (
        <section className="flex flex-col gap-5">
          <h2 className="text-sm text-[#0A0A0A]">Choose a time</h2>
          <p className="text-sm text-[#6B6B6B]" data-testid="availability-note">
            Times can change, and nothing is held for you until you book.{" "}
            <button
              type="button"
              onClick={onRetry}
              disabled={pending}
              className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} inline-flex items-center underline disabled:opacity-60`}
            >
              Check again
            </button>
          </p>
          {days.map((day) => (
            <div key={day.date} className="flex flex-col gap-2">
              <h3 className="text-sm text-[#6B6B6B]">{day.dateLabel}</h3>
              <ul className="flex flex-col gap-2">
                {day.slots.map((slot) => {
                  const selected = selectedSlotStart === slot.start;
                  return (
                    <li key={slot.start}>
                      <button
                        type="button"
                        onClick={() => onSelectSlot(slot)}
                        aria-pressed={selected}
                        aria-label={`${day.dateLabel} at ${slot.startLabel}`}
                        disabled={pending}
                        className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full border border-[#0A0A0A] px-4 text-sm disabled:opacity-60 ${
                          selected ? "bg-[#0A0A0A] text-[#FAFAF7]" : "bg-white text-[#0A0A0A]"
                        }`}
                      >
                        {slot.startLabel}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </section>
      )}

      {!empty && noTimeDays && noTimeDays.length > 0 ? (
        <p className="text-sm text-[#6B6B6B]" data-testid="no-time-days">
          Nothing is open on: {noTimeDays.join(", ")}.
        </p>
      ) : null}

      {!empty && phoneRequired ? (
        <div className="flex flex-col gap-1">
          <label htmlFor="invitation-phone" className="text-sm text-[#0A0A0A]">
            Your phone number
          </label>
          <p className="text-sm text-[#6B6B6B]">
            The studio needs a number to confirm this appointment.
          </p>
          <input
            ref={earlyPhone}
            id="invitation-phone"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            maxLength={40}
            value={typedPhone}
            onChange={(e) => onTypedPhoneChange?.(e.target.value)}
            disabled={pending}
            className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full border border-[#0A0A0A] px-4 text-sm disabled:opacity-60`}
          />
        </div>
      ) : null}

      {!empty && bookingNotice ? (
        <p className="rounded-md bg-[#F5F2EB] px-3 py-2 text-sm text-[#0A0A0A]" data-testid="booking-notice">
          {bookingNotice}
        </p>
      ) : null}

      {!empty ? (
        <button
          type="button"
          onClick={onBook}
          disabled={
            pending ||
            selectedSlotStart === null ||
            (phoneRequired && typedPhone.trim().length === 0)
          }
          className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full bg-[#0A0A0A] px-4 text-sm text-[#FAFAF7] disabled:opacity-60`}
        >
          {pending ? "Booking…" : "Book this time"}
        </button>
      ) : null}

      <footer className="mt-4 flex flex-col gap-3 border-t border-[#E7E2D8] pt-4">
        {onNoTimesWork && onNoLongerNeed ? (
          <NoTimesWorkForm pending={pending} onSubmit={onNoTimesWork} onNoLongerNeed={onNoLongerNeed} />
        ) : onTimesDontWork ? (
          <div className="flex flex-col gap-2">
            <label htmlFor="times-dont-work-note" className="text-sm text-[#0A0A0A]">
              These times don’t work for me
            </label>
            <p className="text-sm text-[#6B6B6B]">
              Optional: tell the studio what would suit you better. Please don’t include health
              or personal details. You keep your original join date.
            </p>
            <textarea
              ref={earlyNote}
              id="times-dont-work-note"
              name="note"
              maxLength={500}
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={pending}
              className={`${FOCUS_RING} w-full border border-[#0A0A0A] px-3 py-2 text-sm disabled:opacity-60`}
            />
            <button
              type="button"
              onClick={() => onTimesDontWork(note)}
              disabled={pending}
              className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full border border-[#0A0A0A] px-4 text-sm text-[#0A0A0A] disabled:opacity-60`}
            >
              {pending ? "Working…" : "These times don’t work"}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onDecline}
            disabled={pending}
            className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full px-4 text-sm text-[#6B6B6B] underline disabled:opacity-60`}
          >
            {pending ? "Working…" : "I can’t make any of these"}
          </button>
        )}
      </footer>
    </div>
  );
}

const PROOF_FAILURE_COPY: Record<RecoverableProofFailure, string> = {
  wrong_challenge: "That code didn’t match. Check the email and try again.",
  challenge_expired: "That code has expired. Request a new one.",
  too_many_attempts: "Too many attempts. Request a new code to continue.",
  no_challenge: "Request a code to continue.",
  recipient_changed: "This invitation’s contact details changed. Please contact the studio.",
  invalid_input: "That code doesn’t look right.",
};

function ProofView({
  presentation,
  windowDescription,
  stage,
  notice,
  onRequestCode,
  onSubmitCode,
  pending,
}: {
  presentation: OfferPresentation;
  windowDescription: string;
  stage: UnprovenProofStage;
  notice?: ProofNotice;
  onRequestCode: () => void;
  onSubmitCode: (code: string) => void;
  pending: boolean;
}) {
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <p className="text-sm text-[#6B6B6B]">{presentation.studioName}</p>
        <h1 className="text-xl text-[#0A0A0A]">{presentation.serviceName}</h1>
        <p className="text-sm text-[#6B6B6B]">{presentation.serviceDurationMinutes} minutes</p>
      </header>

      <section className="flex flex-col gap-1 bg-[#F5F2EB] p-4">
        <h2 className="text-sm text-[#0A0A0A]">Available consultation times</h2>
        <p className="text-sm text-[#6B6B6B]">{windowDescription}</p>
      </section>

      {notice ? (
        <p
          role="alert"
          className="rounded-md bg-[#FDF2F2] px-3 py-2 text-sm text-[#8A2A2A]"
        >
          {PROOF_NOTICE_COPY[notice]}
        </p>
      ) : null}

      {renderProofStage(stage, onRequestCode, onSubmitCode, pending)}
    </div>
  );
}

function renderProofStage(
  stage: UnprovenProofStage,
  onRequestCode: () => void,
  onSubmitCode: (code: string) => void,
  pending: boolean,
) {
  switch (stage.kind) {
    case "unavailable":
      return (
        <div className="flex flex-col gap-3" role="alert">
          <p className="text-sm text-[#6B6B6B]">
            {stage.retryable
              ? "We couldn’t send your code just now."
              : "This invitation is no longer available."}
          </p>
          {stage.retryable ? (
            <button
              type="button"
              onClick={onRequestCode}
              className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full bg-[#0A0A0A] px-4 text-sm text-[#FAFAF7]`}
            >
              Try again
            </button>
          ) : null}
        </div>
      );

    case "verifying":
      return (
        <section className="flex flex-col gap-3" aria-busy="true" aria-live="polite">
          <p className="text-sm text-[#0A0A0A]">Checking your code…</p>
          <p className="text-sm text-[#6B6B6B]">Sent to {stage.maskedContact}</p>
          <output
            className={`${CONTROL_MIN_TOUCH} w-full break-all border border-[#E7E2D8] bg-[#F5F2EB] px-4 py-2 text-base text-[#6B6B6B] [overflow-wrap:anywhere]`}
          >
            {stage.submittedCode}
          </output>
        </section>
      );

    case "sent":
    case "failed": {
      const failure = stage.kind === "failed" ? PROOF_FAILURE_COPY[stage.reason] : null;
      return (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            onSubmitCode(String(data.get("code") ?? ""));
          }}
        >
          <label className="flex flex-col gap-1 text-sm text-[#0A0A0A]" htmlFor="proof-code">
            Enter the code we sent to {stage.maskedContact}
          </label>
          <input
            id="proof-code"
            name="code"
            type="text"
            inputMode="text"
            autoComplete="one-time-code"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full border border-[#0A0A0A] px-4 text-base`}
          />
          {failure ? (
            <p className="text-sm text-[#8A1C1C]" role="alert">
              {failure}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={pending}
            className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full bg-[#0A0A0A] px-4 text-sm text-[#FAFAF7] disabled:opacity-60`}
          >
            {pending ? "Checking…" : "Confirm it’s you"}
          </button>
          <button
            type="button"
            onClick={onRequestCode}
            disabled={pending}
            className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full px-4 text-sm text-[#6B6B6B] underline disabled:opacity-60`}
          >
            Send a new code
          </button>
        </form>
      );
    }

    case "required":
    case "requesting":
      return (
        <section className="flex flex-col gap-3">
          <p className="text-sm text-[#6B6B6B]">
            To see the available times, confirm it’s you. We’ll email a code to the address the
            studio has for you.
          </p>
          <button
            type="button"
            onClick={onRequestCode}
            disabled={pending || stage.kind === "requesting"}
            className={`${CONTROL_MIN_TOUCH} ${FOCUS_RING} w-full bg-[#0A0A0A] px-4 text-sm text-[#FAFAF7] disabled:opacity-60`}
          >
            {stage.kind === "requesting" || pending ? "Sending…" : "Email me a code"}
          </button>
        </section>
      );

    default:
      return assertNeverStage(stage);
  }
}

function assertNeverStage(stage: never): null {
  void stage;
  return null;
}
