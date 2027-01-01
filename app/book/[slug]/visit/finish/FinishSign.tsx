"use client";

import { absorbUnconfirmedResponse } from "@/lib/reliability/server-action-transport";
import { refusedBookingMessage } from "@/lib/booking/lost-booking-reply";
import { useRef, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { BookingMarketingConsent } from "@/components/booking/BookingMarketingConsent";
import { BookingConfirmed, type ConfirmedPortalAccess } from "@/components/booking/BookingConfirmed";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { MARKETING_CONSENT_FIELD } from "@/lib/booking/marketing-consent";
import { REFERRAL_SOURCE_OPTIONS } from "@/lib/booking/referral-source";
import { revealField, revealFirstInvalid } from "@/lib/forms/reveal-first-invalid";
import type { PortalRebookResult } from "@/app/portal/rebook-actions";
import { IntakeWizard } from "@/app/intake/[token]/IntakeWizard";
import type { IntakeLoadResult } from "@/lib/intake/load-for-token";
import { finishBookingAction } from "./actions";
import { StepCard } from "../VisitShell";
import { HoldSummary } from "./HoldSummary";

type Consent = { id: string; title: string; body: string; templateHash: string };
type IntakeReady = { expectedRevision: string | null; responses: Record<string, unknown> };
type HeldVisit = { slug: string; title: string; when: string; expiresAt: string };

const fieldId = (key: string) => `finish-${key}`;
const NO_KEYS: readonly string[] = [];

function Tick({ id, name, label, checked, onChange, error }: {
  id: string;
  name: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  error?: string;
}) {
  return (
    <div>
      <label className="flex min-h-11 items-start gap-3 text-sm font-normal">
        <input
          id={id}
          type="checkbox"
          name={name}
          className="mt-0.5 h-[17px] w-[17px] accent-[var(--color-accent)]"
          checked={checked}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>{label}</span>
      </label>
      {error ? <p id={`${id}-error`} className="mt-1 text-[13px] text-danger-fg">{error}</p> : null}
    </div>
  );
}

export function FinishSign({
  holdId,
  hold = null,
  intake,
  consents,
  policy,
  policyHash = null,
  displayedPolicyHash = null,
  clientName,
  reminders,
  dueLine,
  firstBooking = null,
  scopedFirstVisit = false,
  hiddenIntakeKeys = NO_KEYS,
  askReferral = firstBooking !== null,
  portal = scopedFirstVisit || !hold ? null : { kind: "session", studioSlug: hold.slug },
}: {
  holdId: string;
  hold?: HeldVisit | null;
  intake: IntakeLoadResult | null;
  consents: Consent[];
  policy: string | null;
  policyHash?: string | null;
  displayedPolicyHash?: string | null;
  clientName: string;
  reminders: ReactNode;
  dueLine: string;
  firstBooking?: { studioName: string; smsFingerprint: string | null } | null;
  scopedFirstVisit?: boolean;
  hiddenIntakeKeys?: readonly string[];
  askReferral?: boolean;
  portal?: ConfirmedPortalAccess;
}) {
  const needsIntake = intake !== null;
  const [phase, setPhase] = useState<"intake" | "review">(needsIntake ? "intake" : "review");
  const [intakeReady, setIntakeReady] = useState<IntakeReady | null>(null);
  const [agreed, setAgreed] = useState<Record<string, string | undefined>>({});
  const [accuracy, setAccuracy] = useState(false);
  // Constraint: A refresh can change the terms while the component stays mounted.
  const [acceptedTerms, setAcceptedTerms] = useState<string | null>(null);
  const terms = displayedPolicyHash ?? policy;
  const policyOk = policy == null || acceptedTerms === terms;
  const signingFor = JSON.stringify(consents.map(({ id, templateHash }) => [id, templateHash]));
  const [signedName, setSignedName] = useState({ signingFor, value: "" });
  const signature = signedName.signingFor === signingFor ? signedName.value : "";
  const [notes, setNotes] = useState("");
  const [smsConsent, setSmsConsent] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [referralSource, setReferralSource] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  // Constraint: a saved intake is not sent again, so its answers can no longer be edited here.
  const [intakeSaved, setIntakeSaved] = useState(false);
  const [alreadyBooked, setAlreadyBooked] = useState<string | null>(null);
  const [booked, setBooked] = useState<Extract<PortalRebookResult, { ok: true }> | null>(null);
  const deciding = useRef(false);
  const replyLost = useRef(false);
  const [releasing, startReleasing] = useTransition();
  const [pending, startPending] = useTransition();

  const accuracyFromIntake = intakeReady?.responses.ack_accurate === true;
  const signing = consents.length > 0;
  const showReview = phase === "review" && (!needsIntake || intakeReady !== null);

  function clearError(key: string) {
    setFieldErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function reviewErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!accuracyFromIntake && !accuracy) errors.accuracy = "Check the box to confirm your health information is accurate.";
    for (const c of consents) if (!c.templateHash || agreed[c.id] !== c.templateHash) errors[`agree-${c.id}`] = `Check the box to agree to “${c.title}”.`;
    if (!policyOk) errors.policy = "Check the box to accept the booking policy.";
    if (signing && signature.trim().length < 2) errors.signature = "Type your full name to sign.";
    return errors;
  }

  function openReview(payload: IntakeReady) {
    setIntakeReady(payload);
    setPhase("review");
    setError(null);
    requestAnimationFrame(() => revealField("finish-review"));
  }

  function editIntake() {
    setIntakeReady(null);
    setAccuracy(false);
    setPhase("intake");
    requestAnimationFrame(() => revealField("finish-intake"));
  }

  function confirm() {
    if (pending || releasing || deciding.current) return;
    setError(null);
    if (needsIntake && !intakeReady) return editIntake();
    const problems = reviewErrors();
    setFieldErrors(problems);
    if (revealFirstInvalid(Object.keys(problems), problems, fieldId)) return;
    const fd = new FormData();
    fd.set("holdId", holdId);
    fd.set("signature_name", signing ? signature.trim() : "");
    fd.set("accuracy_confirmed", "true");
    fd.set("policy_accepted", "true");
    const acceptedHash = policy ? displayedPolicyHash ?? policyHash : policyHash;
    if (acceptedHash) fd.set("policy_hash", acceptedHash);
    if (notes.trim()) fd.set("notes", notes.trim());
    if (firstBooking) {
      if (smsConsent && firstBooking.smsFingerprint) fd.set("sms_phone_fingerprint", firstBooking.smsFingerprint);
      fd.set(MARKETING_CONSENT_FIELD, String(marketingConsent));
      if (askReferral && referralSource) fd.set("referral_source", referralSource);
    }
    if (intakeReady && intake?.ok) {
      const responses = { ...intakeReady.responses };
      const referralLabel = REFERRAL_SOURCE_OPTIONS.find((o) => o.value === referralSource)?.label;
      if (askReferral && referralLabel && hiddenIntakeKeys.includes("referral_source")) responses.referral_source = referralLabel;
      fd.set("intake_responses", JSON.stringify(responses));
      if (intakeReady.expectedRevision) fd.set("intake_revision", intakeReady.expectedRevision);
      fd.set("intake_token", intake.token);
    }
    for (const c of consents) {
      fd.append("template", `${c.id}:${c.templateHash}`);
      fd.set(`agree_${c.id}`, "true");
    }
    deciding.current = true;
    startPending(async () => {
      const r = await finishBookingAction(fd).catch(absorbUnconfirmedResponse);
      if (!r) {
        deciding.current = false;
        replyLost.current = true;
        setIntakeSaved(true);
        setError("We didn't get an answer, so your visit may already be booked. Check your connection, then press the same button again to see. It won't be booked twice.");
        return;
      }
      if (!r.ok) {
        deciding.current = false;
        if ("alreadyBooked" in r && r.alreadyBooked) return setAlreadyBooked(r.error);
        if ("intakeSaved" in r && r.intakeSaved !== undefined) setIntakeSaved(r.intakeSaved);
        setError(refusedBookingMessage(r.error, replyLost.current));
        return;
      }
      setBooked(r);
    });
  }

  if (alreadyBooked) {
    return <StepCard title="Your visit is booked"><p role="status" className="text-sm">{alreadyBooked}</p></StepCard>;
  }

  if (booked) {
    const emailLine = booked.confirmationEmail && (booked.confirmationEmailStatus === "sent" || booked.confirmationEmailQueued)
      ? `We're emailing the details to ${booked.confirmationEmail}.`
      : null;
    return (
      <BookingConfirmed
        serviceName={hold?.title ?? booked.serviceName}
        when={hold?.when ?? null}
        detail={["Nothing was charged today.", emailLine].filter(Boolean).join(" ")}
        manageUrl={booked.manageUrl}
        portal={portal}
      />
    );
  }

  return (
    <fieldset className="contents" disabled={pending || releasing}>
      {hold ? (
        <HoldSummary
          {...hold}
          holdId={holdId}
          scopedFirstVisit={scopedFirstVisit}
          releasing={releasing}
          startReleasing={(release) => {
            if (deciding.current || pending || releasing) return;
            deciding.current = true;
            startReleasing(async () => {
              if (!await release()) deciding.current = false;
            });
          }}
        />
      ) : null}
      {needsIntake ? (
        <div id="finish-intake" tabIndex={-1} hidden={phase !== "intake"}>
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
                hiddenKeys={hiddenIntakeKeys}
                onDeferredChange={openReview}
              />
            ) : (
              <p className="text-sm">{intake.error}</p>
            )}
          </StepCard>
        </div>
      ) : null}

      {showReview ? (
        <div id="finish-review" tabIndex={-1}>
          <StepCard title="Review & sign">
            <p className="text-sm text-fg-muted">{signing ? "Check each item, then sign once to confirm your visit." : "Check each item, then confirm your visit."}</p>
            {needsIntake ? (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3 text-sm">
                <p>{intakeSaved ? "Your intake answers may already be sent. To change one, contact the studio." : accuracyFromIntake ? "Your intake answers and acknowledgements are ready." : "Your intake answers are ready."}</p>
                {intakeSaved ? null : <button type="button" onClick={editIntake} className="min-h-11 text-sm font-semibold underline underline-offset-4">
                  Edit intake answers
                </button>}
              </div>
            ) : null}
            {accuracyFromIntake ? null : (
              <div className="border-t border-line pt-3">
                <Tick id={fieldId("accuracy")} name="accuracy" label="My health information is accurate, and I will tell the studio about changes."
                  checked={accuracy} error={fieldErrors.accuracy} onChange={(v) => { setAccuracy(v); clearError("accuracy"); }} />
              </div>
            )}
            {consents.map((c) => (
              <div key={c.id} className="border-t border-line pt-3">
                <details>
                  <summary className="cursor-pointer text-sm font-semibold">{c.title}</summary>
                  <p className="mt-3 whitespace-pre-wrap text-sm">{c.body}</p>
                </details>
                <Tick id={fieldId(`agree-${c.id}`)} name={`agree_${c.id}`} label={`I agree to “${c.title}”.`} checked={!!c.templateHash && agreed[c.id] === c.templateHash}
                  error={fieldErrors[`agree-${c.id}`]} onChange={(v) => { setAgreed((a) => ({ ...a, [c.id]: v ? c.templateHash : undefined })); clearError(`agree-${c.id}`); }} />
              </div>
            ))}
            {policy ? (
              <div className="border-t border-line pt-3">
                {scopedFirstVisit && <p>Please review the current booking policy before confirming.</p>}
                <details open={scopedFirstVisit}>
                  <summary className="cursor-pointer text-sm font-semibold">Booking policy</summary>
                  <p className="mt-3 whitespace-pre-wrap text-sm">{policy}</p>
                </details>
                <Tick id={fieldId("policy")} name="policy" label="I accept the studio's booking policy." checked={policyOk}
                  error={fieldErrors.policy} onChange={(v) => { setAcceptedTerms(v ? terms : null); clearError("policy"); }} />
              </div>
            ) : null}
            {reminders || firstBooking ? (
              <fieldset className="flex flex-col gap-3 border-t border-line pt-3" data-testid="communication-preferences">
                <legend className="pt-3 text-sm font-semibold">Communication preferences</legend>
                {reminders}
                {firstBooking?.smsFingerprint ? <AppointmentSmsConsent studioName={firstBooking.studioName} checked={smsConsent} onChange={setSmsConsent} /> : null}
                {firstBooking ? <BookingMarketingConsent checked={marketingConsent} onChange={setMarketingConsent} /> : null}
              </fieldset>
            ) : null}
            {firstBooking && askReferral ? (
              <label className="border-t border-line pt-3 text-[13px] font-semibold">
                How did you hear about us? (optional)
                <select name="referral_source" className={fieldControlClass({ className: "mt-1.5 font-normal" })} value={referralSource} onChange={(event) => setReferralSource(event.target.value)}>
                  <option value="">Select an option</option>
                  {REFERRAL_SOURCE_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            ) : null}
            <label className="text-[13px] font-semibold">
              Note for your practitioner (optional)
              <textarea aria-describedby="booking-finish-note-help" className="mt-1.5 block min-h-20 w-full rounded-md border border-line-strong p-3 font-normal" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            <p id="booking-finish-note-help" className="text-[13px] text-fg-muted">
              Include any areas you’d like treated or anything else you’d like the studio to know.
            </p>
            {signing ? (
              <div>
                <label className="text-[13px] font-semibold">
                  Type your name to sign
                  <input
                    id={fieldId("signature")}
                    className="mt-1.5 block min-h-11 w-full rounded-md border border-line-strong px-3 font-normal"
                    autoComplete="name"
                    placeholder={clientName || "Your full name"}
                    value={signature}
                    aria-invalid={fieldErrors.signature ? true : undefined}
                    aria-describedby={`finish-signature-hint${fieldErrors.signature ? " finish-signature-error" : ""}`}
                    onChange={(e) => { setSignedName({ signingFor, value: e.target.value }); clearError("signature"); }}
                  />
                </label>
                <p id="finish-signature-hint" className="mt-1 text-[13px] text-fg-muted">
                  One signature covers every form you ticked above. Forms that rely on your health answers are signed here, after your intake.
                </p>
                {fieldErrors.signature ? <p id="finish-signature-error" className="mt-1 text-[13px] text-danger-fg">{fieldErrors.signature}</p> : null}
              </div>
            ) : null}
            <p className="text-sm font-semibold">{dueLine}</p>
            <Button variant="primary" pending={pending} onClick={confirm}>
              {scopedFirstVisit ? "Confirm appointment" : signing ? <>Sign &amp; confirm booking</> : "Confirm booking"}
            </Button>
            <span role="alert" className="text-sm text-danger-fg">{error ?? ""}</span>
          </StepCard>
        </div>
      ) : null}
    </fieldset>
  );
}
