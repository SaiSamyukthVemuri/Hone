"use client";

import { useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { Button, buttonClasses } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { BookingMarketingConsent } from "@/components/booking/BookingMarketingConsent";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { MARKETING_CONSENT_FIELD } from "@/lib/booking/marketing-consent";
import { REFERRAL_SOURCE_OPTIONS } from "@/lib/booking/referral-source";
import type { PortalRebookResult } from "@/app/portal/rebook-actions";
import { IntakeWizard } from "@/app/intake/[token]/IntakeWizard";
import type { IntakeLoadResult } from "@/lib/intake/load-for-token";
import { finishBookingAction } from "./actions";
import { StepCard } from "../VisitShell";
import { HoldSummary } from "./HoldSummary";

type Consent = { id: string; title: string; body: string; templateHash: string };
type IntakeReady = { expectedRevision: string | null; responses: Record<string, unknown> };
type HeldVisit = { slug: string; title: string; when: string; expiresAt: string };

function Tick({ name, label, checked, onChange }: { name: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-start gap-3 text-sm font-normal">
      <input type="checkbox" name={name} className="mt-0.5 h-[17px] w-[17px] accent-[var(--color-accent)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function FinishSign({
  holdId,
  hold = null,
  intake,
  consents,
  policy,
  clientName,
  reminders,
  dueLine,
  firstBooking = null,
  scopedFirstVisit = false,
}: {
  holdId: string;
  hold?: HeldVisit | null;
  intake: IntakeLoadResult | null;
  consents: Consent[];
  policy: string | null;
  clientName: string;
  reminders: ReactNode;
  dueLine: string;
  firstBooking?: { studioName: string; smsFingerprint: string | null } | null;
  scopedFirstVisit?: boolean;
}) {
  const [intakeReady, setIntakeReady] = useState<IntakeReady | null>(null);
  const [agreed, setAgreed] = useState<Record<string, boolean>>({});
  const [accuracy, setAccuracy] = useState(false);
  const [policyOk, setPolicyOk] = useState(policy == null);
  const [signature, setSignature] = useState("");
  const [notes, setNotes] = useState("");
  const [smsConsent, setSmsConsent] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [referralSource, setReferralSource] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [booked, setBooked] = useState<Extract<PortalRebookResult, { ok: true }> | null>(null);
  const [pending, startPending] = useTransition();

  const needsIntake = intake !== null;
  const intakeDone = !needsIntake || intakeReady !== null;

  function confirm() {
    setError(null);
    if (!intakeDone) {
      setError("Please finish your intake questions first.");
      return;
    }
    if (!accuracy || !policyOk || consents.some((c) => !agreed[c.id]) || signature.trim().length < 2) {
      setError("Please check each box and type your name to sign.");
      return;
    }
    const fd = new FormData();
    fd.set("holdId", holdId);
    fd.set("signature_name", signature.trim());
    fd.set("accuracy_confirmed", "true");
    fd.set("policy_accepted", "true");
    if (notes.trim()) fd.set("notes", notes.trim());
    if (firstBooking) {
      if (smsConsent && firstBooking.smsFingerprint) fd.set("sms_phone_fingerprint", firstBooking.smsFingerprint);
      fd.set(MARKETING_CONSENT_FIELD, String(marketingConsent));
      if (referralSource) fd.set("referral_source", referralSource);
    }
    if (intakeReady && intake?.ok) {
      fd.set("intake_responses", JSON.stringify(intakeReady.responses));
      if (intakeReady.expectedRevision) fd.set("intake_revision", intakeReady.expectedRevision);
      fd.set("intake_token", intake.token);
    }
    for (const c of consents) {
      fd.append("template", `${c.id}:${c.templateHash}`);
      fd.set(`agree_${c.id}`, "true");
    }
    startPending(async () => {
      const r = await finishBookingAction(fd);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setBooked(r);
    });
  }

  if (booked) {
    return (
      <StepCard title="You're booked." eyebrow="Confirmed">
        {hold ? (
          <div data-testid="booking-confirmed-visit">
            <p className="font-semibold">{hold.title}</p>
            <p className="text-sm text-fg-muted">{hold.when}</p>
          </div>
        ) : null}
        <p className="text-sm">
          {booked.serviceName} is confirmed. Nothing was charged today.
          {booked.confirmationEmailStatus === "sent" && booked.confirmationEmail ? ` We sent the details to ${booked.confirmationEmail}.` : ""}
          {booked.confirmationEmailQueued && booked.confirmationEmail ? ` We're emailing the details to ${booked.confirmationEmail}.` : ""}
        </p>
        <div className="flex flex-wrap gap-3">
          {scopedFirstVisit ? null : (
            <Link href="/portal" className={buttonClasses({ variant: "primary" })}>
              Go to my portal
            </Link>
          )}
          <Link href={booked.manageUrl} className={buttonClasses({ className: "inline-flex items-center" })}>
            Manage this visit
          </Link>
        </div>
      </StepCard>
    );
  }

  return (
    <>
      {hold ? (
        <HoldSummary slug={hold.slug} holdId={holdId} title={hold.title} when={hold.when} expiresAt={hold.expiresAt} scopedFirstVisit={scopedFirstVisit} />
      ) : null}
      {needsIntake ? (
        <StepCard title={scopedFirstVisit ? "Time reserved. Finish your intake to confirm." : "Your intake"}>
          <p className="text-sm text-fg-muted">Answer once for this studio. Your practitioner reviews it before your visit.</p>
          {intake.ok ? (
            <IntakeWizard
              questionnaireSnapshot={intake.questionnaireSnapshot}
              token={intake.token}
              studioName={intake.studioName}
              initialStep={intake.initialStep}
              initialResponses={intake.initialResponses}
              initialRevision={intake.initialRevision}
              alreadySubmitted={intake.alreadySubmitted}
              consentForms={intake.consentForms}
              onDeferredChange={(payload) => {
                setIntakeReady(payload);
                if (payload === null) setAccuracy(false);
              }}
            />
          ) : (
            <p className="text-sm">{intake.error}</p>
          )}
        </StepCard>
      ) : null}

      <StepCard title="Review & sign">
        <p className="text-sm text-fg-muted">Check each item, then sign once to confirm your visit.</p>
        <div className="border-t border-line pt-3">
          <Tick name="accuracy" label="My health information is accurate, and I will tell the studio about changes." checked={accuracy} onChange={setAccuracy} />
        </div>
        {consents.map((c) => (
          <div key={c.id} className="border-t border-line pt-3">
            <details>
              <summary className="cursor-pointer text-sm font-semibold">{c.title}</summary>
              <p className="mt-3 whitespace-pre-wrap text-sm">{c.body}</p>
            </details>
            <Tick name={`agree_${c.id}`} label={`I agree to “${c.title}”.`} checked={!!agreed[c.id]} onChange={(v) => setAgreed((a) => ({ ...a, [c.id]: v }))} />
          </div>
        ))}
        {policy ? (
          <div className="border-t border-line pt-3">
            <details>
              <summary className="cursor-pointer text-sm font-semibold">Booking policy</summary>
              <p className="mt-3 whitespace-pre-wrap text-sm">{policy}</p>
            </details>
            <Tick name="policy" label="I accept the studio's booking policy." checked={policyOk} onChange={setPolicyOk} />
          </div>
        ) : null}
        {reminders ? <div className="border-t border-line pt-3">{reminders}</div> : null}
        <label className="text-[13px] font-semibold">
          Note for your practitioner (optional)
          <textarea aria-describedby="booking-finish-note-help" className="mt-1.5 block min-h-20 w-full rounded-md border border-line-strong p-3 font-normal" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <p id="booking-finish-note-help" className="text-[13px] text-fg-muted">
          Include any areas you’d like treated or anything else you’d like the studio to know.
        </p>
        {firstBooking ? (
          <div className="flex flex-col gap-3 border-t border-line pt-3">
            {firstBooking.smsFingerprint ? <AppointmentSmsConsent studioName={firstBooking.studioName} checked={smsConsent} onChange={setSmsConsent} /> : null}
            <BookingMarketingConsent checked={marketingConsent} onChange={setMarketingConsent} />
            <label className="text-[13px] font-semibold">
              How did you hear about us? (optional)
              <select name="referral_source" className={fieldControlClass({ className: "mt-1.5 font-normal" })} value={referralSource} onChange={(event) => setReferralSource(event.target.value)}>
                <option value="">Select an option</option>
                {REFERRAL_SOURCE_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
        ) : null}
        <label className="text-[13px] font-semibold">
          Type your name to sign
          <input className="mt-1.5 block min-h-11 w-full rounded-md border border-line-strong px-3 font-normal" autoComplete="name" placeholder={clientName || "Your full name"} value={signature} onChange={(e) => setSignature(e.target.value)} />
        </label>
        <p className="text-sm font-semibold">{dueLine}</p>
        <Button variant="primary" pending={pending} disabled={!intakeDone} onClick={confirm}>
          {scopedFirstVisit ? "Confirm appointment" : <>Sign &amp; confirm booking</>}
        </Button>
        <span role="alert" className="text-sm text-danger-fg">{error ?? ""}</span>
      </StepCard>
    </>
  );
}
