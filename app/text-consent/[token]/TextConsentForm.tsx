"use client";

import { useState, useTransition } from "react";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { APPOINTMENT_SMS_CONSENT_VERSION, APPOINTMENT_SMS_CONSENT_VERSION_FIELD } from "@/lib/sms/appointment-sms-copy";
import { confirmTextConsentAction } from "./actions";

// The real opt-in box (the same component as the booking form), never pre-ticked. Submitting without ticking records nothing.
export function TextConsentForm({ token, studioName }: { token: string; studioName: string }) {
  const [checked, setChecked] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(null);
  const [pending, start] = useTransition();
  if (result?.ok) {
    return (
      <p data-testid="text-consent-done" className="text-[16px]">
        Thank you. {studioName} can now text you appointment confirmations and reminders. Reply STOP to any of their texts to stop.
      </p>
    );
  }
  return (
    <form
      className="flex flex-col gap-4"
      action={(fd) => {
        fd.set(APPOINTMENT_SMS_CONSENT_VERSION_FIELD, APPOINTMENT_SMS_CONSENT_VERSION);
        start(async () => setResult(await confirmTextConsentAction(token, fd)));
      }}
    >
      <AppointmentSmsConsent studioName={studioName} checked={checked} onChange={setChecked} />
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
