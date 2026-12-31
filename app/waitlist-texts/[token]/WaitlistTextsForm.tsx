"use client";

import { useActionState, useSyncExternalStore } from "react";
import { APPOINTMENT_SMS_PRIVACY_PATH, APPOINTMENT_SMS_TERMS_PATH } from "@/lib/sms/appointment-sms-copy";
import {
  WAITLIST_SMS_RECONSENT_SENDER_FIELD,
  WAITLIST_SMS_RECONSENT_SENDER_PROOF_FIELD,
  WAITLIST_SMS_RECONSENT_VERSION,
  WAITLIST_SMS_RECONSENT_VERSION_FIELD,
  waitlistEmailOnlyWording,
  waitlistSmsCodeRequestedMessage,
  waitlistSmsReconsentDisclosure,
  waitlistSmsReconsentLabel,
  waitlistTextsStartStep,
} from "@/lib/waitlist/sms-reconsent-copy";
import { submitWaitlistTextsAction, type WaitlistTextsFormState } from "./actions";

type TextFormError = Extract<WaitlistTextsFormState, { step: "agree" }>["error"];

function message(error: TextFormError, studioName: string): string | null {
  if (!error) return null;
  if (error === "not_ticked") return "Tick the box to get waitlist texts, or close this page to leave things as they are.";
  if (error === "stale_page") return "This page is out of date. Reload it and try again.";
  if (error === "rate_limited") return "Too many tries. Please wait a few minutes and try again.";
  if (error === "email_failed") return `We couldn't save that. Nothing was changed. Contact ${studioName} if you need help.`;
  return `We couldn't confirm that number. Nothing was changed. Contact ${studioName} if you need help.`;
}

const initialState: WaitlistTextsFormState = { step: "agree" };

// Constraint: A native POST from this no-referrer page has a null origin and is rejected.
const subscribeToNothing = () => () => {};

export function WaitlistTextsForm({
  token,
  ready,
}: {
  token: string;
  ready: { studioName: string; senderNumber: string; senderProof: string; lastFour: string; emailOnly?: false }
    | { studioName: string; emailOnly: true } | null;
}) {
  const [state, action, pending] = useActionState(submitWaitlistTextsAction.bind(null, token), initialState);
  const hydrated = useSyncExternalStore(subscribeToNothing, () => true, () => false);
  const blocked = !hydrated || pending;

  if (state.step === "done") {
    return (
      <p data-testid="waitlist-texts-done" className="text-[16px]">
        We saved your waitlist text preference for {ready?.studioName ?? "the studio"}. The sending number is {state.senderNumber}. To resume after opting out, text START to this number. Reply STOP to stop messages.
      </p>
    );
  }
  if (state.step === "email_only") {
    return (
      <p data-testid="waitlist-texts-email-only" className="text-[16px]">
        Done. {ready?.studioName ?? "The studio"} will reach you about its waitlist by email only. Your place on the waitlist is the same.
      </p>
    );
  }
  if (!ready) {
    return (
      <>
        <h1 className="text-[28px] font-bold">This link can&rsquo;t be used.</h1>
        <p className="text-[16px]">It may have expired or already been used. Waitlist messages still reach you by email.</p>
      </>
    );
  }

  const { studioName } = ready;
  const submittingCode = state.step === "code";
  const senderNumber = submittingCode ? state.senderNumber : ready.emailOnly ? "" : ready.senderNumber;
  const senderProof = submittingCode ? state.senderProof : ready.emailOnly ? "" : ready.senderProof;
  const error = message(state.error, studioName);

  return (
    <div className="flex flex-col gap-10">
    {!ready.emailOnly && <section data-testid="waitlist-texts-choice-texts" className="flex flex-col gap-4">
      <h2 className="text-[18px] font-semibold">Get texts</h2>
      <p className="text-[15px] leading-relaxed">{waitlistTextsStartStep(studioName, senderNumber)}</p>
      <p className="text-[15px] leading-relaxed">If we can send a code, it will go to the number ending in {ready.lastFour}. It is only for this check.</p>
      <label className="flex items-start gap-3 text-[14px] leading-[1.5]">
        <input
          key={state.step}
          type="checkbox"
          name="waitlist_sms_reconsent_checkbox"
          form="waitlist-texts-agree"
          defaultChecked={submittingCode}
          disabled={submittingCode}
          className="mt-1 h-4 w-4 flex-none"
        />
        <span>
          <span className="block">{waitlistSmsReconsentLabel(studioName, senderNumber)}</span>
          <span className="mt-1 block text-[12px]" style={{ color: "#6B6B6B" }}>
            {waitlistSmsReconsentDisclosure(studioName, senderNumber).map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
            <span className="block">
              <a className="underline" href={APPOINTMENT_SMS_PRIVACY_PATH} target="_blank" rel="noopener noreferrer">
                Privacy Policy
              </a>
              {" · "}
              <a className="underline" href={APPOINTMENT_SMS_TERMS_PATH} target="_blank" rel="noopener noreferrer">
                SMS Terms
              </a>
            </span>
          </span>
        </span>
      </label>

      {!submittingCode ? (
        <form id="waitlist-texts-agree" action={action}>
          <input type="hidden" name="intent" value="request" />
          <input type="hidden" name={WAITLIST_SMS_RECONSENT_SENDER_FIELD} value={senderNumber} />
          <input type="hidden" name={WAITLIST_SMS_RECONSENT_SENDER_PROOF_FIELD} value={senderProof} />
          <input type="hidden" name={WAITLIST_SMS_RECONSENT_VERSION_FIELD} value={WAITLIST_SMS_RECONSENT_VERSION} />
          <button type="submit" disabled={blocked} className="rounded-md bg-[#0A0A0A] px-5 py-3 text-[15px] font-medium text-white disabled:opacity-60">
            {pending ? "Sending…" : "Text me a code"}
          </button>
        </form>
      ) : (
        <form className="flex flex-col gap-3" action={action}>
          <p className="text-[15px]">Enter the code to finish. Nothing has changed yet.</p>
          <input type="hidden" name="intent" value="confirm" />
          <input type="hidden" name={WAITLIST_SMS_RECONSENT_VERSION_FIELD} value={WAITLIST_SMS_RECONSENT_VERSION} />
          <input type="hidden" name="waitlist_sms_reconsent_checkbox" value="on" />
          <input type="hidden" name={WAITLIST_SMS_RECONSENT_SENDER_FIELD} value={senderNumber} />
          <input type="hidden" name={WAITLIST_SMS_RECONSENT_SENDER_PROOF_FIELD} value={senderProof} />
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={10}
            aria-label="Code"
            className="w-40 rounded-md border border-[#D4D4D0] px-3 py-2 text-[16px]"
          />
          <button type="submit" disabled={blocked} className="self-start rounded-md bg-[#0A0A0A] px-5 py-3 text-[15px] font-medium text-white disabled:opacity-60">
            {pending ? "Checking…" : "Turn waitlist texts back on"}
          </button>
        </form>
      )}
      {submittingCode && !state.error && (
        <p role="status" className="text-[14px]">
          {waitlistSmsCodeRequestedMessage(senderNumber)}
        </p>
      )}
    </section>}
    <section data-testid="waitlist-texts-choice-email" className="flex flex-col gap-4">
      <h2 className="text-[18px] font-semibold">Email only</h2>
      <p className="text-[15px] leading-relaxed">{waitlistEmailOnlyWording(studioName)}</p>
      <form action={action}>
        <input type="hidden" name="intent" value="email_only" />
        <input type="hidden" name={WAITLIST_SMS_RECONSENT_VERSION_FIELD} value={WAITLIST_SMS_RECONSENT_VERSION} />
        <button type="submit" disabled={blocked} className="rounded-md border border-[#0A0A0A] px-5 py-3 text-[15px] font-medium disabled:opacity-60">
          Email me only
        </button>
      </form>
    </section>
      {error && (
        <p role="alert" className="text-[14px] text-[#9A3412]">
          {error}
        </p>
      )}
    </div>
  );
}
