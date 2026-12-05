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
import { DECLINE_CONFIRMATION, WITHDRAWAL_CONFIRMATION } from "@/lib/waitlist/decline-copy";
import type { NoTimesWorkAnswers } from "@/lib/waitlist/decline-responses";
import { NoTimesWorkForm } from "./NoTimesWorkForm";

// WAIT-03 B3 — the recipient's invitation screen. PRESENTATION ONLY.
//
// NO SERVER ACTION IS IMPORTED OR DEFINED HERE, and that is a requirement
// rather than an omission: possession of the invitation URL must never perform
// a mutation, so this component cannot reach one. Booking and declining are
// CALLBACKS the eventual B2-owned container supplies, once its authority
// interface is frozen. A source guard pins that.
//
// MOBILE FIRST, LITERALLY
// The recipient is on a phone, opening a link from an email, probably
// one-handed. So: a single column at every width, full-width primary controls,
// 44px minimum touch targets from the shared primitive, no horizontal scroll,
// and the decline action deliberately NOT adjacent to book -- a mis-tap that
// declines an offer is unrecoverable for the recipient.
//
// WHAT THE RECIPIENT IS NEVER SHOWN
// Their position in any queue, that a queue exists, anything about any other
// prospect, and any availability outside the offered window. The first three
// are absences; the fourth is enforced twice, here and in the state module.

type Props = {
  state: InvitationViewState;
  /** Currently selected slot start, if any. Owned by the container. */
  selectedSlotStart: string | null;
  onSelectSlot: (slot: OfferedSlot) => void;
  /** Supplied by B2's container. Never defined in this file. */
  onBook: () => void;
  onDecline: () => void;
  /** 0319: when present, the footer offers "These times don't work" with optional text. */
  onTimesDontWork?: (note: string) => void;
  /** 0325: both answers required. When present with onNoLongerNeed, replaces the footer below. */
  onNoTimesWork?: (answers: NoTimesWorkAnswers) => void;
  onNoLongerNeed?: () => void;
  onRetry: () => void;
  /** B1.5c proof exchange, both supplied by the container. */
  onRequestCode: () => void;
  onSubmitCode: (code: string) => void;
  /** Owned by the container, and read ONLY where the offer says the entry has
   *  no stored phone. This component holds no state of its own. */
  typedPhone?: string;
  onTypedPhoneChange?: (value: string) => void;
  /** True while a book/decline the container initiated is in flight. */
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

  // EXHAUSTIVE AT THE TOP LEVEL TOO.
  //
  // This was seven independent `state.kind === "x" ? … : null` renders. A new
  // `InvitationViewState` member would have made every one of them evaluate to
  // null and handed the recipient an empty page, with `tsc` perfectly happy --
  // the same union-growth failure that put `verifying` on the "start over"
  // screen one level down. Hardening the inner switch and leaving the outer one
  // as a ternary chain fixed the instance and not the class.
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

/**
 * One line per refusal, and a Record so adding a `BookingRefusal` without copy
 * is a compile error rather than a blank alert.
 */
const PROOF_NOTICE_COPY: Record<ProofNotice, string> = {
  proof_lapsed: "We couldn’t confirm it was you. Request a new code and try again.",
  decline_unavailable: "We couldn’t complete that just now. Please try again in a moment.",
  proof_not_retained:
    "Your code was correct, but we couldn’t keep you signed in. Please request a new code.",
};

const BOOKING_REFUSAL_COPY: Record<BookingRefusal, string> = {
  slot_taken: "That time was just taken. Please pick another time.",
  not_permitted: "Your invitation doesn't cover that time. Please choose one of the times shown.",
  unavailable: "We couldn't complete that booking. Please try again in a moment.",
  note_invalid: "Your message can’t be saved as written. Please use plain text and try again.",
  contact_invalid: "That phone number can’t be used. Please check it and try again.",
  feedback_unavailable: "We couldn't save that just now. Nothing has changed, so please try again.",
};

/** Compile-time exhaustiveness for the screen's own union. */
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
      {/* NO PROMISE THE SYSTEM DOES NOT KEEP. Declining releases the entry;
          only a practitioner-authorised requeue returns it to the waiting list,
          so "you're still on the list and they'll be in touch" claimed an
          automatic future contact that does not happen.
          Nor does declining notify the studio (no message, owner card or
          dashboard item is written), so the copy claims no notification. */}
      <p className="text-sm text-[#6B6B6B]">
        You’ve declined these times. Nothing is booked. If you’d still like to be seen, please
        contact the studio; they can put you back on the waiting list in your original place.
      </p>
    </div>
  );
}

/**
 * Keyed by the REASON UNION, so a new terminal reason fails the build here.
 *
 * It was `Record<string, …>` with an `?? CLOSED_COPY.expired` fallback, which
 * meant a future reason would quietly tell a recipient their invitation had
 * expired when it had not -- a factual claim about their own invitation,
 * invented by a default.
 */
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
    // Deliberately does NOT say an appointment exists, and does NOT send anyone
    // looking for a confirmation email: in this case none was created and none
    // will arrive. The studio can see the invitation was used and can book the
    // time directly, which is the only route that still works.
    body: "Your invitation was used, but the appointment didn’t go through, so nothing is booked. Please contact the studio and they can book the time for you.",
  },
  booking_outcome_unknown: {
    title: "We couldn’t confirm your booking",
    // ASSERTS NEITHER OUTCOME, because neither is known. It must not say
    // "nothing is booked" (the appointment may exist), must not say one exists
    // (it may not), and must not send anyone to rebook — a second booking for
    // someone who already holds one is the expensive mistake here. The only
    // honest next step is for the studio to look.
    body: "Your invitation was used, but we couldn’t confirm whether the appointment went through. Please don’t try to book again. Contact the studio and they can check whether your appointment exists.",
  },
  studio_unavailable: {
    title: "This invitation can’t be used online right now",
    // HON-83. Says nothing about why. Nothing was used or changed, so it says so.
    body: "You can’t book or reply through this link right now. Your invitation hasn’t been used and your waitlist place hasn’t changed. Please contact the studio.",
  },
  studio_managed: {
    title: "Contact the studio to book",
    body: "Appointments are managed directly by the studio. Please contact the studio to arrange an appointment or change an existing booking. Your invitation and waitlist entry have not been changed.",
  },
  unsupported_offer: {
    title: "This invitation can’t be booked online",
    // Says what is true and nothing more. It does NOT claim the studio
    // withdrew the offer -- the invitation is still live -- and it does not ask
    // the recipient to try again, because nothing about a repeat attempt would
    // differ. Contacting the studio is the only route that still works, and it
    // is the only one offered.
    body: "This offer is for a service we can’t book through this link. Please contact the studio and they can arrange your appointment.",
  },
  admission_closed: {
    title: "The studio isn’t taking new-client bookings right now",
    // Shown INSTEAD of times: a time listed here could not be booked. Nothing was
    // used up, and nothing is promised beyond contacting the studio.
    body: "The studio isn’t taking new-client bookings right now, so you can’t book through this link yet. Your invitation hasn’t been used. Please contact the studio.",
  },
  admission_unreadable: {
    title: "This link can’t be used to book right now",
    // Refused, but the studio state is UNKNOWN, so nothing is asserted about it.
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
  // No fallback: the map is exhaustive over the union by type.
  const copy = CLOSED_COPY[reason];
  return (
    // A DEAD END, and it renders no booking control at all -- not a disabled
    // one. A greyed button invites tapping and explains nothing.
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
  /** 0325: both answers required. When present with onNoLongerNeed, replaces the footer below. */
  onNoTimesWork?: (answers: NoTimesWorkAnswers) => void;
  onNoLongerNeed?: () => void;
  onRetry: () => void;
  pending: boolean;
}) {
  // The only local state in this file: an unsent draft of the optional note.
  const [note, setNote] = useState("");
  // DERIVED, never carried. A separate `empty` flag could contradict the
  // collection it described; this cannot.
  const empty = days.length === 0;
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <p className="text-sm text-[#6B6B6B]">{presentation.studioName}</p>
        <h1 className="text-xl text-[#0A0A0A]">{presentation.serviceName}</h1>
        <p className="text-sm text-[#6B6B6B]">{presentation.serviceDurationMinutes} minutes</p>
      </header>

      {/* A refused Book, said out loud. Before this the screen re-rendered
          unchanged and the recipient's tap appeared to do nothing. `role=alert`
          so a screen reader announces it without the focus moving. */}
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

      {/* THE OFFERED HORIZON, STATED. The recipient should never have to infer
          what they were offered from which buttons happen to exist. */}
      <section className="flex flex-col gap-1 bg-[#F5F2EB] p-4">
        <h2 className="text-sm text-[#0A0A0A]">Available consultation times</h2>
        {/* Already resolved through B2's weekday contract. This layer holds no
            weekday semantics of its own and must not acquire any. */}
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
          {/* GROUPED BY DAY, because an offer spanning Mondays AND Wednesdays
              renders "9:00 AM" twice otherwise and the recipient cannot tell
              which day they are booking. The heading names the day visually and
              `aria-label` repeats it on the control itself, so the distinction
              survives for a screen reader reading buttons out of context. */}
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
                        // FROZEN WHILE A BOOKING IS IN FLIGHT. Book and Decline
                        // were disabled but the times were not, so a recipient
                        // could pick a different slot after submitting and the
                        // screen would show B while the running request booked
                        // A. `onBook` takes no slot argument -- selection is the
                        // container's -- so the two could not be reconciled
                        // afterwards.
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

      {/* ASKED FOR ONLY WHERE THE STUDIO HAS NONE. Joining a waitlist makes a
          phone optional, but booking requires one, so an entry that joined
          without a number would otherwise reach a Book button that can never
          succeed. The field appears above the action rather than after a
          failure, because a requirement discovered by being refused is not a
          requirement the person was ever told about. */}
      {!empty && phoneRequired ? (
        <div className="flex flex-col gap-1">
          <label htmlFor="invitation-phone" className="text-sm text-[#0A0A0A]">
            Your phone number
          </label>
          <p className="text-sm text-[#6B6B6B]">
            The studio needs a number to confirm this appointment.
          </p>
          <input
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
          // A REQUIRED PHONE GATES THE ACTION rather than being validated after
          // it. The server re-decides regardless — it is the authority on which
          // number reaches the booking — but offering an enabled button that
          // cannot succeed is the defect this whole change exists to remove.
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

      {/* Deliberately separated from the primary action, and never styled as a
          peer of it: declining is unrecoverable for the recipient, so a
          mis-tap must be hard rather than merely undone. */}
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

/**
 * Keyed by the RECOVERABLE subset, so a new one fails the build here.
 *
 * `invalid_token` and `not_live` are gone: they are terminal, and their entries
 * only existed because the reason type was wide enough to reach them. Copy for
 * a state this view can no longer be handed is copy that hides a type hole.
 */
const PROOF_FAILURE_COPY: Record<RecoverableProofFailure, string> = {
  wrong_challenge: "That code didn’t match. Check the email and try again.",
  challenge_expired: "That code has expired. Request a new one.",
  too_many_attempts: "Too many attempts. Request a new code to continue.",
  no_challenge: "Request a code to continue.",
  recipient_changed: "This invitation’s contact details changed. Please contact the studio.",
  invalid_input: "That code doesn’t look right.",
};

/**
 * THE GATE THE WHOLE SLICE EXISTS FOR.
 *
 * Possession of the URL shows WHAT was offered -- service, studio, horizon --
 * and nothing bookable. Times appear only after B1.5c has verified a code sent
 * to the address the studio already holds. A forwarded link therefore leaks the
 * offer's shape and no ability to act on it.
 *
 * The address is shown MASKED, from B2's own `maskedContact`. This screen never
 * receives the raw contact and must never be given it.
 */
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

      {/* Why they are back here. A failed decline used to return them to
          "request a code" silently, so their tap looked like it did nothing. */}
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

/**
 * EXHAUSTIVE OVER `ProofStage`, and that is the point.
 *
 * The previous shape was `unavailable ? … : awaitingCode ? … : <start over>`,
 * so `verifying` -- added to the union without a home here -- fell through to
 * the initial branch. A recipient who had just submitted a code saw "Email me a
 * code" again, enabled, and pressing it minted a fresh challenge that destroyed
 * the verification in flight, because `begin_` overwrites the challenge hash in
 * place.
 *
 * The bug was not the missing branch. It was that a catch-all `else` let the
 * union grow while the view stood still. A switch with a `never` exhaustiveness
 * check cannot do that: the next stage added to `ProofStage` fails `tsc` here
 * rather than silently rendering "start over".
 */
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
      // BUSY AND NON-INTERACTIVE FOR THE WHOLE PERIOD. The submitted code stays
      // on screen, read-only, so the recipient keeps their place; and there is
      // no way to request a new one, because doing so would invalidate the
      // check currently running.
      return (
        <section className="flex flex-col gap-3" aria-busy="true" aria-live="polite">
          <p className="text-sm text-[#0A0A0A]">Checking your code…</p>
          <p className="text-sm text-[#6B6B6B]">Sent to {stage.maskedContact}</p>
          {/* A 64-character hex token has no natural break opportunity, so
              without this it runs past `max-w-md` and gives the phone a
              horizontal scrollbar -- breaking the single-column rule this
              surface is built on. */}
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
          {/* B1.5c mints `^[a-f0-9]{64}$`, so nearly every code contains a-f.
              A numeric keypad made the credential literally unenterable on the
              surface this slice exists to serve. */}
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

/** Compile-time exhaustiveness. A new ProofStage breaks the build here. */
function assertNeverStage(stage: never): null {
  void stage;
  return null;
}
