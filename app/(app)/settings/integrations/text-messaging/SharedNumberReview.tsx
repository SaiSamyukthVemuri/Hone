"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { answerSharedNumberReviewAction } from "./simulator-actions";
import type { SimulatorResult } from "./simulator-copy";

export function SharedNumberReview() {
  const router = useRouter();
  const [result, setResult] = useState<SimulatorResult | null>(null);
  const [pending, start] = useTransition();
  const answer = (decision: "approved" | "declined") =>
    start(async () => {
      const out = await answerSharedNumberReviewAction(decision);
      setResult(out);
      if (out.ok) router.refresh();
    });
  return (
    <section data-testid="shared-number-review" className="flex flex-col gap-3 rounded-lg border border-line p-5">
      <h3 className="text-sm font-semibold">Hone&apos;s review simulation</h3>
      <p className="text-sm">Test studio only. Your answer here stands in for Hone&apos;s, and no real text can be sent.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={pending} onClick={() => answer("approved")}>Simulate Hone&apos;s approval</Button>
        <Button type="button" variant="secondary" disabled={pending} onClick={() => answer("declined")}>Simulate a decline</Button>
      </div>
      <p role="status" className="text-sm">{result?.message}</p>
    </section>
  );
}
