"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { SimulatedRegistration, SimulatedReviewForm, SimulatedSubmission } from "@/lib/sms/kappa-carrier-review";
import { checkSimulatedAnswerAction, submitSimulatedReviewAction } from "./simulator-actions";

const TITLE: Record<SimulatedReviewForm, string> = { number: "Carrier review simulation", business_profile: "Business details simulation" };
const CHECK_EVERY_MS = 10_000;

// Security: the status shown is the server's recorded answer, and no provider iframe is ever opened.
export function SyntheticVerification({ form, recorded = "Draft", close }: { form: SimulatedReviewForm; recorded?: SimulatedRegistration; close?: () => void }) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const waiting = recorded === "Pending";
  useEffect(() => {
    if (!waiting) return;
    const check = async () => {
      const out = await checkSimulatedAnswerAction().catch(() => null);
      if (out?.answered) router.refresh();
    };
    void check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [waiting, router]);
  const submit = (submission: SimulatedSubmission) =>
    start(async () => {
      const out = await submitSimulatedReviewAction(form, submission);
      setMessage(out.message);
      if (!out.ok) return;
      close?.();
      router.refresh();
    });
  return (
    <section data-testid="carrier-simulation" className="flex flex-col gap-3 rounded-lg border border-line p-5">
      <h3 className="text-sm font-semibold">{TITLE[form]}</h3>
      <p className="text-sm">Test site only. Nothing goes to a carrier.</p>
      {waiting ? (
        <p className="text-sm">The made-up carrier answers about a minute after you send the request. This page updates by itself.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button disabled={pending} onClick={() => submit("complete")}>Send request</Button>
          {form === "number" ? <Button disabled={pending} onClick={() => submit("missing_detail")}>Send with a missing detail</Button> : null}
          {close ? <Button variant="quiet" disabled={pending} onClick={close}>Close simulation</Button> : null}
        </div>
      )}
      <p role="status" className="text-sm">{message}</p>
    </section>
  );
}
