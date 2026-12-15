"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { APPOINTMENT_SMS_CONSENT_VERSION, APPOINTMENT_SMS_CONSENT_VERSION_FIELD } from "@/lib/sms/appointment-sms-copy";
import { confirmTextConsentFormAction } from "./actions";

// Constraint: A native POST from this no-referrer page has a null origin and is rejected.
const subscribeToNothing = () => () => {};

export function TextConsentForm({ token, studioName, startNumber }: { token: string; studioName: string; startNumber: string | null }) {
  const hydrated = useSyncExternalStore(subscribeToNothing, () => true, () => false);
  const [checked, setChecked] = useState(false);
  const [result, formAction, pending] = useActionState(confirmTextConsentFormAction, null);
  if (result?.ok) {
    return <TextConsentDone studioName={studioName} startNumber={startNumber} />;
  }
  return (
    <form className="flex flex-col gap-4" action={formAction}>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name={APPOINTMENT_SMS_CONSENT_VERSION_FIELD} value={APPOINTMENT_SMS_CONSENT_VERSION} />
      <AppointmentSmsConsent studioName={studioName} checked={checked} onChange={setChecked} />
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

export function TextConsentDone({ studioName, startNumber }: { studioName: string; startNumber: string | null }) {
  return (
    <p data-testid="text-consent-done" className="text-[16px]">
      Thank you. {studioName} has your agreement. Texts start unless you have replied STOP to one of its texts; if you have, reply START to{" "}
      {startNumber ?? <>that studio&rsquo;s number</>}. Reply STOP to any text to stop.
    </p>
  );
}
