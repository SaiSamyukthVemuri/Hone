"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { keepAccessAction, resendAccessEndingAction } from "./access-ending-actions";
import { ENDING_ANSWER } from "./ending-answers";

type Props = { studioId: string; endingId: string; messageId: string; lastDay: string; canSend: boolean; mayHaveArrived: boolean; ownerKnows: boolean };

export function EndingControls({ studioId, endingId, messageId, lastDay, canSend, mayHaveArrived, ownerKnows }: Props) {
  const router = useRouter();
  const [dialog, setDialog] = useState<"send" | "keep" | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const show = (next: "send" | "keep") => { setError(null); setDialog(next); };
  const close = () => setDialog(null);
  const run = (work: () => Promise<string | null>) =>
    start(async () => {
      const problem = await work().catch(() => "No answer from Hone. Reload the page to see what happened.");
      setError(problem);
      if (problem === null) { setDialog(null); setReason(""); router.refresh(); }
    });
  const send = () => run(async () => {
    const result = await resendAccessEndingAction({ studioId, endingId, messageId, lastDay });
    return result.status === "queued" ? null : result.status === "invalid" ? result.message : ENDING_ANSWER[result.status];
  });
  const keep = () => run(async () => {
    const result = await keepAccessAction({ studioId, endingId, reason });
    return result.status === "withdrawn" ? null : result.status === "invalid" ? result.message : ENDING_ANSWER[result.status];
  });
  return (
    <>
      {canSend ? <Button variant="primary" onClick={() => show("send")}>Send the notice again</Button> : null}
      <Button onClick={() => show("keep")}>Keep complimentary access</Button>
      <ConfirmDialog
        open={dialog === "send"} title="Send the notice again?" confirmLabel="Send" busyLabel="Sending" pending={pending} error={error} onConfirm={send} onCancel={close}
        description={mayHaveArrived ? "The last email may have arrived. Ask the owner first, or they get it twice." : "The owner gets one email at the address they sign in with. The last day stays the same."}
      />
      <ConfirmDialog
        open={dialog === "keep"} title="Keep complimentary access?" confirmLabel="Keep access" pending={pending} error={error} onConfirm={keep} onCancel={close}
        description={ownerKnows ? "The studio can go on as before, with no end date. The owner gets no email about this, so tell them yourself." : "The studio can go on as before, with no end date. The owner was not told anything."}
      >
        <label className="mt-3 flex flex-col gap-1.5 text-sm font-medium">
          Why, for Hone only
          <input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} className={fieldControlClass()} />
        </label>
      </ConfirmDialog>
    </>
  );
}
