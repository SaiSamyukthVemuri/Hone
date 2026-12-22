"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { SimulatedRegistration, SimulatedReview, SimulatedReviewForm } from "@/lib/sms/kappa-carrier-review";
import { answerSimulatedReviewAction } from "./simulator-actions";

const TITLE: Record<SimulatedReviewForm, string> = { number: "Carrier review simulation", business_profile: "Business details simulation" };

// Security: the status shown is the server's recorded answer, and no provider iframe is ever opened.
export function SyntheticVerification({ form, recorded = "Draft", close }: { form: SimulatedReviewForm; recorded?: SimulatedRegistration; close?: () => void }) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const answer = (review: SimulatedReview) =>
    start(async () => {
      const out = await answerSimulatedReviewAction(form, review);
      setMessage(out.message);
      if (!out.ok) return;
      close?.();
      router.refresh();
    });
  return (
    <section data-testid="carrier-simulation" className="flex flex-col gap-3 rounded-lg border border-line p-5">
      <h3 className="text-sm font-semibold">{TITLE[form]}</h3>
      <p className="text-sm">Test site only. Nothing goes to a carrier.</p>
      <div className="flex flex-wrap gap-2">
        {recorded === "Draft" ? <Button disabled={pending} onClick={() => answer("Pending")}>Simulate submission</Button> : null}
        {recorded === "Pending" ? (
          <>
            <Button disabled={pending} onClick={() => answer("Approved")}>Simulate approval</Button>
            <Button disabled={pending} onClick={() => answer("Needs changes")}>Simulate rejection</Button>
          </>
        ) : null}
        {recorded === "Needs changes" ? <Button disabled={pending} onClick={() => answer("Pending")}>Simulate resubmission</Button> : null}
        {close ? <Button variant="quiet" disabled={pending} onClick={close}>Close simulation</Button> : null}
      </div>
      <p role="status" className="text-sm">{message}</p>
    </section>
  );
}
