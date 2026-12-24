"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { setPlatformFeeExemptionAction } from "./platform-fee-exemption-actions";

const TEXT = {
  record: {
    button: "Record exemption", title: "Exempt this studio from the transaction fee?",
    description: "It takes card payments without Hone's fee and is not shown it. If the fee is on, it stops at once. Payments already made keep their fee.",
    done: "The exemption is recorded.",
  },
  end: {
    button: "End exemption", title: "End the exemption?",
    description: "No fee starts. It has to be set up and accepted first, and a studio that already took card payments through Hone is told 30 days before. Until then Hone refuses treatment payments by card for a US studio, and for a Canadian studio that never took one.",
    done: "The exemption is ended. No fee has started.",
  },
} as const;

export function PlatformFeeExemptionControl({ studioId, exempt }: { studioId: string; exempt: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const text = exempt ? TEXT.end : TEXT.record;

  const save = () => start(async () => {
    const result = await setPlatformFeeExemptionAction({ studioId, exempt: !exempt, reason })
      .catch(() => ({ ok: false as const, error: "No answer from Hone. Reload the page to see what happened." }));
    if (!result.ok) return setError(result.error);
    setDone(text.done);
    setOpen(false);
    setReason("");
    router.refresh();
  });

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button onClick={() => { setError(null); setDone(null); setOpen(true); }}>{text.button}</Button>
      {done ? <p role="status" className="text-sm text-success-fg">{done}</p> : null}
      <ConfirmDialog
        open={open} title={text.title} description={text.description} confirmLabel={text.button} busyLabel="Saving"
        pending={pending} error={error} onConfirm={save} onCancel={() => setOpen(false)}
      >
        <label className="mt-3 flex flex-col gap-1.5 text-sm font-medium">
          Reason
          <input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} className={fieldControlClass()} />
          <span className="text-xs font-normal text-fg-muted">Only Hone sees this. Name the written agreement.</span>
        </label>
      </ConfirmDialog>
    </div>
  );
}
