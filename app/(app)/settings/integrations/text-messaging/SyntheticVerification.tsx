"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { SimulatedRegistration, SimulatedReview, SimulatedReviewForm } from "@/lib/sms/kappa-carrier-review";
import { answerSimulatedReviewAction } from "./simulator-actions";

// Security: the status shown is the server's recorded answer, and no provider iframe is ever opened.
export function SyntheticVerification({
  title,
  form,
  recorded = "Draft",
  close,
}: {
  title: string;
  form: SimulatedReviewForm;
  recorded?: SimulatedRegistration;
  close?: () => void;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<SimulatedRegistration>(recorded);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const answer = (review: SimulatedReview) =>
    start(async () => {
      const out = await answerSimulatedReviewAction(form, review);
      setMessage(out.message);
      if (!out.ok) return;
      setStatus(review);
      router.refresh();
    });
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-line p-5">
      <h3 className="text-sm font-semibold">{title} simulation</h3>
      <p className="text-sm">Test studio only. Nothing goes to a carrier, and no real text can be sent.</p>
      <p role="status" className="text-sm">{status}</p>
      {status === "Draft" && <Button type="button" disabled={pending} onClick={() => answer("Pending")}>Simulate submission</Button>}
      {status === "Pending" && <>
        <Button type="button" disabled={pending} onClick={() => answer("Approved")}>Simulate approval</Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => answer("Needs changes")}>Simulate rejection</Button>
      </>}
      {status === "Needs changes" && <>
        <p className="text-sm">Check that the studio name matches its registration before resubmitting.</p>
        <Button type="button" disabled={pending} onClick={() => answer("Pending")}>Simulate resubmission</Button>
      </>}
      {message ? <p className="text-sm">{message}</p> : null}
      {close ? <Button type="button" variant="secondary" disabled={pending} onClick={close}>Close simulation</Button> : null}
    </section>
  );
}
