"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { actionFailureMessage, type ActionResult } from "@/lib/actions/action-result";
import { answerSupportRequestAction, stopSupportAccessAction } from "./actions";

export function SupportAnswer({ studioId, sessionId, state }: { studioId: string; sessionId: string; state: "waiting" | "open" }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (name: string, work: () => Promise<ActionResult>) => {
    setError(null);
    setBusy(name);
    start(async () => {
      const result = await work().catch((err) => ({ ok: false as const, error: actionFailureMessage(err) }));
      if (!result.ok) setError(result.error);
      router.refresh();
    });
  };
  const button = (name: string, variant: "primary" | "secondary" | "danger", work: () => Promise<ActionResult>) => (
    <Button variant={variant} disabled={pending} pending={pending && busy === name} onClick={() => run(name, work)}>{name}</Button>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {state === "waiting" ? (
        <>
          {button("Allow", "primary", () => answerSupportRequestAction({ studioId, sessionId, allow: true }))}
          {button("Refuse", "secondary", () => answerSupportRequestAction({ studioId, sessionId, allow: false }))}
        </>
      ) : button("Stop now", "danger", () => stopSupportAccessAction({ studioId, sessionId }))}
      {error ? <p role="alert" className="basis-full text-danger-fg">{error}</p> : null}
    </div>
  );
}
