"use client";

import { useActionState, useState } from "react";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { APPOINTMENT_SMS_CONSENT_VERSION, APPOINTMENT_SMS_CONSENT_VERSION_FIELD } from "@/lib/sms/appointment-sms-copy";
import { confirmTextConsentFormAction } from "./actions";

// The real opt-in box (the same component as the booking form), never pre-ticked. Submitting without ticking records nothing.
export function TextConsentForm({ token, studioName }: { token: string; studioName: string }) {
  const [checked, setChecked] = useState(false);
  // A server action attached directly to the form, so it works before hydration and without JS
  // (tests/source-guards/form-actions-stay-server-actions.test.ts). The token and the rendered wording version ride as hidden fields.
  const [result, formAction, pending] = useActionState(confirmTextConsentFormAction, null);
  if (result?.ok) {
    return (
      <p data-testid="text-consent-done" className="text-[16px]">
        {/* Privacy addendum C.2 item 1: consent is recorded even while a STOP stands, and a STOP still wins, so promise nothing more. */}
        Thank you. {studioName} has your agreement. Texts start unless you have replied STOP to one of its texts; if you have, reply START to that studio&rsquo;s number. Reply STOP to any text to stop.
      </p>
    );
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
      <button type="submit" disabled={pending} className="self-start rounded-md bg-[#0A0A0A] px-5 py-3 text-[15px] font-medium text-white disabled:opacity-60">
        {pending ? "Saving…" : "Save my choice"}
      </button>
    </form>
  );
}
