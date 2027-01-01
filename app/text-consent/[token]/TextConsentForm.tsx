"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { APPOINTMENT_SMS_CONSENT_VERSION_FIELD, smsConsentShown, type SmsConsentText } from "@/lib/sms/appointment-sms-copy";
import { confirmTextConsentFormAction } from "./actions";

// Constraint: A native POST from this no-referrer page has a null origin and is rejected.
const subscribeToNothing = () => () => {};

type Agreed = { studioName: string; startHelps: boolean; startNumber: string | null };

export function TextConsentForm({ token, text, ...agreed }: Agreed & { token: string; text: SmsConsentText }) {
  const hydrated = useSyncExternalStore(subscribeToNothing, () => true, () => false);
  const [checked, setChecked] = useState(false);
  const [result, formAction, pending] = useActionState(confirmTextConsentFormAction, null);
  if (result?.ok) {
    return <TextConsentDone {...agreed} availability={text.availability} />;
  }
  return (
    <form className="flex flex-col gap-4" action={formAction}>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name={APPOINTMENT_SMS_CONSENT_VERSION_FIELD} value={smsConsentShown(text)} />
      <AppointmentSmsConsent text={text} checked={checked} onChange={setChecked} />
      <p className="text-[14px]">
        <a href="/sms-terms" className="underline">
          SMS terms
        </a>
      </p>
      {result && !result.ok && (
        <p role="alert" className="text-[14px] text-[#9A3412]">
          {result.error}
        </p>
      )}
      <button type="submit" disabled={!hydrated || pending} className="self-start rounded-md bg-[#0A0A0A] px-5 py-3 text-[15px] font-medium text-white disabled:opacity-60">
        {pending ? "Saving…" : "Save my choice"}
      </button>
    </form>
  );
}

export function TextConsentDone({ studioName, startHelps, startNumber, availability }: Agreed & { availability?: string }) {
  return (
    <p data-testid="text-consent-done" className="text-[16px]">
      Thank you. {studioName} has your agreement.{" "}
      {availability
        ? `${availability} You can receive these texts only if the studio can send to your number.`
        : "You may receive confirmations or reminders by text only if your studio has turned them on and can send texts to your number."}{" "}
      Saving your choice does not undo a STOP.{" "}
      {startHelps && (
        <>
          If you previously stopped texts from this number, reply START to{" "}
          {startNumber ?? <>that studio&rsquo;s number</>}. If you stopped texts on two numbers, each needs its own START.{" "}
        </>
      )}
      You can still get appointment messages by email. Reply STOP to any text to stop.
    </p>
  );
}
