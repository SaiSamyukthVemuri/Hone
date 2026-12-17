"use client";

import { useState, useTransition } from "react";
import { askClientToSignAction } from "@/app/(app)/clients/[id]/consent-request-actions";
import { buttonClasses } from "@/components/ui/button";

export function AskToSignButton({ clientId }: { clientId: string }) {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  function ask() {
    const fd = new FormData();
    fd.set("client_id", clientId);
    setResult(null);
    startTransition(async () => {
      try {
        const res = await askClientToSignAction(fd);
        setResult(res.ok ? { ok: true, text: res.message } : { ok: false, text: res.error });
      } catch {
        setResult({ ok: false, text: "Could not send the email. Please try again." });
      }
    });
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="ask-to-sign">
      <button
        type="button"
        onClick={ask}
        disabled={isPending}
        className={buttonClasses({ variant: "secondary", size: "sm", className: "w-fit" })}
      >
        {isPending ? "Sending…" : "Ask to sign"}
      </button>
      {result && (
        <p
          role="status"
          className={result.ok ? "text-xs text-success-fg" : "text-xs text-warning-fg"}
        >
          {result.text}
        </p>
      )}
    </div>
  );
}
