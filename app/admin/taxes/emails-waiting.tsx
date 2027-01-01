"use client";

import { useState, useTransition } from "react";
import { ErrorState } from "@/components/ui/feedback-state";
import { BILLING_IS_OFF } from "@/lib/subscriptions/tax-places";
import { emailOwnersAction } from "./actions";

const NOT_YET = "Still not ready. Try again in a few minutes.";

export function EmailsWaiting({ request, place, name, on }: { request: string; place: string; name: string; on: boolean }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const send = () =>
    start(async () => {
      const result = await emailOwnersAction({ request, place }).catch(() => null);
      setProblem(result?.status === "done" ? null
        : result?.status === "changed" ? "This changed since you opened the page. Load it again."
        : result?.status === "off" ? BILLING_IS_OFF
        : result?.status === "refused" ? result.said : NOT_YET);
    });
  return (
    <ErrorState
      title={`The emails for ${name} are not ready`}
      description={problem ?? "Owners there who renew soon must hear about the tax before they pay it. Nobody gets the same email twice."}
      retry={on ? { onRetry: send, pending } : undefined}
    />
  );
}
