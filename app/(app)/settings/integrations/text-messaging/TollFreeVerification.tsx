"use client";

import dynamic from "next/dynamic";
import { useId, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { CustomerProfileStatus } from "@/lib/sms/provider/types";
import type { Refusal } from "@/lib/sms/texting-setup-view";
import { refreshCustomerProfileAction, refreshTollFreeVerificationAction, startCustomerProfileAction, startTollFreeVerificationAction } from "./actions";
import { LearnMore } from "./LearnMore";
import { CarrierCorrection, DecidedByTwilio, RequestSubmitted, TwilioGuidance } from "./SetupNotices";
import { StepHeading } from "./StepHeading";
import { SyntheticVerification } from "./SyntheticVerification";
import { hasVerificationDocument, subscribeToNothing, verificationPath } from "./verification-document";

const TwilioComplianceEmbed = dynamic(
  () => import("@twilio/twilio-compliance-embed-react").then((m) => m.TwilioComplianceEmbed),
  { ssr: false },
);

type FormKind = "approval" | "business";
type OpenForm = { kind: FormKind; session: { sessionId: string; sessionToken: string } | "synthetic" };
export type BusinessDetails = { status: CustomerProfileStatus | null };
export type CorrectionToSend = { refusal: Refusal; sendBy: string | null };

const PATHWAYS = [
  { value: "sole_proprietor", label: "I work for myself" },
  { value: "business", label: "My studio is a registered business" },
] as const;

const FORM: Record<FormKind, { button: string; frame: string }> = {
  approval: { button: "Open the approval form", frame: "Number approval" },
  business: { button: "Open the business form", frame: "Business details" },
};

const CORRECT = "Review and resubmit";

const HONE_PAYS = "Hone pays for the number and its approval. You don't need an account anywhere else.";
const APPROVAL_NOTES = ["Carriers check a sole proprietor and a registered business differently.", HONE_PAYS] as const;

function businessLine(status: CustomerProfileStatus | null): string {
  if (status === "rejected") return "Your business details need changes. Correct them, or go on without them.";
  if (status === "pending_review" || status === "in_review") return "We're checking your business details. The approval form opens after that.";
  return "Your business details are checked first, then the approval form opens.";
}

export function TollFreeVerification({ business, changes, simulated }: {
  business: BusinessDetails | null;
  changes?: CorrectionToSend;
  simulated: boolean;
}) {
  const router = useRouter();
  const titleId = useId();
  const direct = useSyncExternalStore(subscribeToNothing, hasVerificationDocument, () => true);
  const [pathway, setPathway] = useState<string>(business?.status ? "business" : "");
  const [open, setOpen] = useState<OpenForm | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const businessFirst = pathway === "business" && business !== null && business.status !== "approved";
  const businessWaiting = businessFirst && (business.status === "pending_review" || business.status === "in_review");
  const form: FormKind = businessFirst ? "business" : "approval";
  // Constraint: the approval form opens for a business with no approved profile, so none is stuck.
  const skipsBusiness = businessFirst && business.status === "rejected";

  const refresh = (kind: FormKind) =>
    start(async () => {
      await (kind === "business" ? refreshCustomerProfileAction() : refreshTollFreeVerificationAction());
      router.refresh();
    });
  const openForm = (kind: FormKind) =>
    start(async () => {
      const out = await (kind === "business" ? startCustomerProfileAction() : startTollFreeVerificationAction(pathway));
      setMessage(out.ok ? null : out.message);
      if (out.ok) setOpen({ kind, session: "synthetic" in out ? "synthetic" : { sessionId: out.sessionId, sessionToken: out.sessionToken } });
      else if (out.changed) router.refresh();
    });

  if (submitted) return <RequestSubmitted path="toll_free" corrected={changes !== undefined} />;
  if (open?.session === "synthetic") {
    return <SyntheticVerification form={open.kind === "business" ? "business_profile" : "number"} close={() => setOpen(null)} />;
  }
  if (open) {
    const { kind, session } = open;
    return (
      <Card data-testid="toll-free-verification-form">
        <TwilioComplianceEmbed
          sessionId={session.sessionId}
          sessionToken={session.sessionToken}
          iframeTitle={FORM[kind].frame}
          frameWidth="100%"
          onComplete={() => {
            setOpen(null);
            if (kind === "business") setMessage("Business details sent.");
            else setSubmitted(true);
            refresh(kind);
          }}
          onCancel={() => setOpen(null)}
          onError={() => {
            setOpen(null);
            setMessage("The form closed with an error. Nothing was submitted. Try again in a few minutes.");
          }}
        />
      </Card>
    );
  }

  const said = message ? <p role="status" className="text-sm">{message}</p> : null;
  // Constraint: Twilio keeps the earlier answers, so a correction asks nothing here that its form already holds.
  if (changes) {
    const { guidance, codes } = changes.refusal.summary;
    return (
      <Card as="section" aria-labelledby={titleId} data-testid="toll-free-verification" className="flex flex-col gap-4">
        <StepHeading id={titleId}>Request approval</StepHeading>
        <CarrierCorrection {...changes} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {direct ? (
            <Button variant="primary" pending={pending} busyLabel="Opening…" onClick={() => openForm("approval")}>{CORRECT}</Button>
          ) : (
            <a className={buttonClasses({ variant: "primary", className: "inline-flex items-center" })} href={verificationPath}>{CORRECT}</a>
          )}
          <TwilioGuidance codes={guidance} />
        </div>
        {said}
        <DecidedByTwilio codes={codes} />
        <LearnMore items={[HONE_PAYS]} />
      </Card>
    );
  }

  return (
    <Card as="section" aria-labelledby={titleId} data-testid="toll-free-verification" className="flex flex-col gap-4">
      <StepHeading id={titleId}>Request approval</StepHeading>
      <fieldset className="flex flex-col">
        <legend className="text-sm font-medium">How does your studio operate?</legend>
        {PATHWAYS.map((p) => (
          <label key={p.value} className="flex min-h-[44px] items-center gap-3 text-sm">
            <input type="radio" className="size-4 shrink-0" name="pathway" value={p.value} checked={pathway === p.value} onChange={() => setPathway(p.value)} />
            {p.label}
          </label>
        ))}
      </fieldset>
      {businessFirst ? <p role="status" className="text-sm">{businessLine(business.status)}</p> : null}
      {businessWaiting && simulated ? <SyntheticVerification form="business_profile" recorded="Pending" /> : null}
      <div className="flex flex-wrap gap-2">
        {businessWaiting ? (
          <Button pending={pending} busyLabel="Checking…" onClick={() => refresh("business")}>Check for an answer</Button>
        ) : direct ? (
          <>
            <Button variant="primary" pending={pending} busyLabel="Opening…" disabled={pathway === ""} onClick={() => openForm(form)}>{FORM[form].button}</Button>
            {skipsBusiness ? <Button disabled={pending} onClick={() => openForm("approval")}>{FORM.approval.button}</Button> : null}
          </>
        ) : (
          <a className={buttonClasses({ variant: "primary", className: "inline-flex items-center" })} href={verificationPath}>Go to the secure form</a>
        )}
      </div>
      {said}
      <LearnMore items={APPROVAL_NOTES} />
    </Card>
  );
}
