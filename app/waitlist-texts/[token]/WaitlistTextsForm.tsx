"use client";

import { useState, useTransition } from "react";
import { APPOINTMENT_SMS_PRIVACY_PATH, APPOINTMENT_SMS_TERMS_PATH } from "@/lib/sms/appointment-sms-copy";
import {
  WAITLIST_SMS_RECONSENT_SENDER_FIELD,
  WAITLIST_SMS_RECONSENT_VERSION,
  WAITLIST_SMS_RECONSENT_VERSION_FIELD,
  waitlistEmailOnlyWording,
  waitlistSmsCodeRequestedMessage,
  waitlistSmsReconsentDisclosure,
  waitlistSmsReconsentLabel,
  waitlistTextsStartStep,
} from "@/lib/waitlist/sms-reconsent-copy";
import type { EmailOnlyStepResult, ReconsentStepResult } from "@/lib/waitlist/sms-reconsent";
import { chooseWaitlistEmailOnlyAction, confirmWaitlistTextsAction, requestWaitlistTextsCodeAction } from "./actions";

function message(r: ReconsentStepResult, studioName: string): string | null {
  if (r.ok) return null;
  if (r.reason === "not_ticked") return "Tick the box to get waitlist texts, or close this page to leave things as they are.";
  if (r.reason === "stale_page") return "This page is out of date. Reload it and try again.";
  if (r.reason === "rate_limited") return "Too many tries. Please wait a few minutes and try again.";
  return `We couldn't confirm that number. Nothing was changed. Contact ${studioName} if you need help.`;
}

export function WaitlistTextsForm({
  token,
  studioName,
  senderNumber,
  lastFour,
}: {
  token: string;
  studioName: string;
  senderNumber: string;
  lastFour: string;
}) {
  const [checked, setChecked] = useState(false);
  const [step, setStep] = useState<"agree" | "code" | "done" | "email_only">("agree");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const requestAction = requestWaitlistTextsCodeAction.bind(null, token);
  const confirmAction = confirmWaitlistTextsAction.bind(null, token);
  const emailOnlyAction = chooseWaitlistEmailOnlyAction.bind(null, token);
  const asFormAction = (a: (fd: FormData) => Promise<ReconsentStepResult>) => a as unknown as (fd: FormData) => Promise<void>;

  if (step === "done") {
    return (
      <p data-testid="waitlist-texts-done" className="text-[16px]">
        Thank you. {studioName} can text you about its waitlist from {senderNumber}. Reply STOP to any of its texts to stop.
      </p>
    );
  }
  if (step === "email_only") {
    return (
      <p data-testid="waitlist-texts-email-only" className="text-[16px]">
        Done. {studioName} will reach you about its waitlist by email only. Your place on the waitlist is the same.
      </p>
    );
  }

  const chooseEmailOnly = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    fd.set(WAITLIST_SMS_RECONSENT_VERSION_FIELD, WAITLIST_SMS_RECONSENT_VERSION);
    start(async () => {
      const r: EmailOnlyStepResult = await emailOnlyAction(fd);
      if (r.ok) setStep("email_only");
      else setError(r.reason === "stale_page" ? "This page is out of date. Reload it and try again." : `We couldn't save that. Nothing was changed. Contact ${studioName} if you need help.`);
    });
  };

  const submit = (run: (fd: FormData) => Promise<ReconsentStepResult>, next: "code" | "done") => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    fd.set(WAITLIST_SMS_RECONSENT_VERSION_FIELD, WAITLIST_SMS_RECONSENT_VERSION);
    fd.set(WAITLIST_SMS_RECONSENT_SENDER_FIELD, senderNumber);
    if (checked) fd.set("waitlist_sms_reconsent_checkbox", "on");
    start(async () => {
      const r = await run(fd);
      setError(message(r, studioName));
      if (r.ok) setStep(next);
      setNotice(r.ok && next === "code" ? waitlistSmsCodeRequestedMessage(senderNumber) : null);
    });
  };

  return (
    <div className="flex flex-col gap-10">
    <section data-testid="waitlist-texts-choice-texts" className="flex flex-col gap-4">
      <h2 className="text-[18px] font-semibold">Get texts</h2>
      <p className="text-[15px] leading-relaxed">{waitlistTextsStartStep(studioName, senderNumber)}</p>
      <p className="text-[15px] leading-relaxed">The code goes to the number ending in {lastFour}. It is only for this check.</p>
      <label className="flex items-start gap-3 text-[14px] leading-[1.5]">
        <input
          type="checkbox"
          name="waitlist_sms_reconsent_checkbox"
          form="waitlist-texts-agree"
          checked={checked}
          disabled={step !== "agree"}
          onChange={(e) => setChecked(e.target.checked)}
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

      {step === "agree" ? (
        <form id="waitlist-texts-agree" action={asFormAction(requestAction)} onSubmit={submit(requestAction, "code")}>
          <input type="hidden" name={WAITLIST_SMS_RECONSENT_VERSION_FIELD} value={WAITLIST_SMS_RECONSENT_VERSION} />
          <button type="submit" disabled={pending} className="rounded-md bg-[#0A0A0A] px-5 py-3 text-[15px] font-medium text-white disabled:opacity-60">
            {pending ? "Sending…" : "Text me a code"}
          </button>
        </form>
      ) : (
        <form className="flex flex-col gap-3" action={asFormAction(confirmAction)} onSubmit={submit(confirmAction, "done")}>
          <p className="text-[15px]">Enter the code to finish. Nothing has changed yet.</p>
          <input type="hidden" name={WAITLIST_SMS_RECONSENT_VERSION_FIELD} value={WAITLIST_SMS_RECONSENT_VERSION} />
          <input type="hidden" name="waitlist_sms_reconsent_checkbox" value="on" />
          <input type="hidden" name={WAITLIST_SMS_RECONSENT_SENDER_FIELD} value={senderNumber} />
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={10}
            aria-label="Code"
            className="w-40 rounded-md border border-[#D4D4D0] px-3 py-2 text-[16px]"
          />
          <button type="submit" disabled={pending} className="self-start rounded-md bg-[#0A0A0A] px-5 py-3 text-[15px] font-medium text-white disabled:opacity-60">
            {pending ? "Checking…" : "Turn waitlist texts back on"}
          </button>
        </form>
      )}
      {notice && (
        <p role="status" className="text-[14px]">
          {notice}
        </p>
      )}
    </section>
    <section data-testid="waitlist-texts-choice-email" className="flex flex-col gap-4">
      <h2 className="text-[18px] font-semibold">Email only</h2>
      <p className="text-[15px] leading-relaxed">{waitlistEmailOnlyWording(studioName)}</p>
      <form onSubmit={chooseEmailOnly}>
        <input type="hidden" name={WAITLIST_SMS_RECONSENT_VERSION_FIELD} value={WAITLIST_SMS_RECONSENT_VERSION} />
        <button type="submit" disabled={pending} className="rounded-md border border-[#0A0A0A] px-5 py-3 text-[15px] font-medium disabled:opacity-60">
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
