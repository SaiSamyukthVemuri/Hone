"use client";

import dynamic from "next/dynamic";
import { useId, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { CustomerProfileStatus } from "@/lib/sms/provider/types";
import { refreshCustomerProfileAction, refreshTollFreeVerificationAction, startCustomerProfileAction, startTollFreeVerificationAction } from "./actions";
import { LearnMore } from "./LearnMore";
import { ChangesNeeded, RequestSubmitted } from "./SetupNotices";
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

const PATHWAYS = [
  { value: "sole_proprietor", label: "I work for myself" },
  { value: "business", label: "My studio is a registered business" },
] as const;

const FORM: Record<FormKind, { button: string; frame: string }> = {
  approval: { button: "Open the approval form", frame: "Number approval" },
  business: { button: "Open the business form", frame: "Business details" },
};

const APPROVAL_NOTES = [
  "Carriers check a sole proprietor and a registered business differently.",
  "Hone pays for the number and its approval. You don't need an account anywhere else.",
] as const;

function businessLine(status: CustomerProfileStatus | null): string {
  if (status === "rejected") return "Your business details need changes. Correct them, or go on without them.";
  if (status === "pending_review" || status === "in_review") return "We're checking your business details. The approval form opens after that.";
  return "Your business details are checked first, then the approval form opens.";
}

export function TollFreeVerification({ business, changes, simulated }: {
  business: BusinessDetails | null;
  changes?: { reason: string | null };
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
  // Constraint: the approval form opens for a registered business with no approved profile, so a refused one is never stuck.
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
    });

  if (submitted) return <RequestSubmitted path="toll_free" />;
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

  return (
    <Card as="section" aria-labelledby={titleId} data-testid="toll-free-verification" className="flex flex-col gap-4">
      <StepHeading id={titleId}>Request approval</StepHeading>
      {changes ? <ChangesNeeded reason={changes.reason} /> : null}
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
      {message ? <p role="status" className="text-sm">{message}</p> : null}
      <LearnMore items={APPROVAL_NOTES} />
    </Card>
  );
}
