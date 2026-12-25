"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { CANNOT_PAY, CHECKOUT_OPEN } from "@/lib/commercial/offer";
import { extendFreeAccessAction, sendOfferAction, withdrawInvitationAction } from "./agreement-actions";

type Props = {
  studioId: string;
  agreementId: string;
  newestMessage: string | null;
  open: boolean;
  everSent: boolean;
  invited: boolean;
  mayHaveArrived: boolean;
  freeThrough: string | null;
};
type Dialog = "send" | "second" | "withdraw" | "extend" | "free";

const CHANGED = "This changed in another tab or by another person. Reload the page.";
const FAILED = "That did not work. Nothing was changed. Try again.";
const MAIL = { sent: "The invitation was sent.", failed: "The invitation is open, but the email was not sent. See the reason below.", uncertain: "The email may have been sent. Hone got no answer from the email provider.", pending: "The invitation goes out within five minutes." } as const;

export function AgreementControls({ studioId, agreementId, newestMessage, open, everSent, invited, mayHaveArrived, freeThrough }: Props) {
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [until, setUntil] = useState("");
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();

  const show = (next: Dialog) => { setError(null); setDone(null); setDialog(next); };
  const close = () => setDialog(null);
  const finish = (text: string) => { setDialog(null); setDone(text); setReason(""); setUntil(""); router.refresh(); };
  const run = (work: () => Promise<void>) => start(() => work().catch(() => setError("No answer from Hone. Reload the page to see what happened.")));

  const send = (secondStudio: boolean) =>
    run(async () => {
      const result = await sendOfferAction({ studioId, agreementId, after: newestMessage, secondStudio });
      if (result.status === "queued") return finish(MAIL[result.mail as keyof typeof MAIL] ?? MAIL.pending);
      if (result.status === "needs_confirmation") return show("second");
      setError(result.status === "changed" ? CHANGED : result.status === "checkout_open" ? CHECKOUT_OPEN : result.status === "cannot_pay" ? CANNOT_PAY : result.status === "in_progress" ? "The last email is still being sent. Wait a minute." : FAILED);
    });
  const withdraw = () =>
    run(async () => {
      const result = await withdrawInvitationAction(studioId, agreementId);
      if (result.status === "withdrawn") return finish("The invitation was withdrawn. The owner can no longer accept it.");
      setError(result.status === "failed" ? FAILED : CHANGED);
    });
  const extend = (forGood: boolean) =>
    run(async () => {
      const result = await extendFreeAccessAction({ studioId, base: agreementId, until: forGood ? null : until, reason });
      if (result.status === "extended") return finish(forGood ? "This studio is now complimentary, with no end date." : "The free time is longer now.");
      setError(result.status === "invalid" ? result.message : result.status === "failed" ? FAILED : result.status === "not_better" ? "Choose a day after the current last free day." : CHANGED);
    });

  const resend = everSent && invited;
  const reasonField = (
    <label className="mt-3 flex flex-col gap-1.5 text-sm font-medium">
      Why
      <input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} className={fieldControlClass()} />
      <span className="text-xs font-normal text-fg-muted">Only Hone sees this.</span>
    </label>
  );
  return (
    <>
      {open ? <Button variant="primary" onClick={() => show("send")}>{resend ? "Send again" : everSent ? "Send a new invitation" : "Send invitation"}</Button> : null}
      {open && invited ? <Button onClick={() => show("withdraw")}>Withdraw invitation</Button> : null}
      {freeThrough ? <Button onClick={() => show("extend")}>Extend free time</Button> : null}
      {freeThrough ? <Button onClick={() => show("free")}>Make complimentary</Button> : null}
      {done ? <p role="status" className="basis-full text-sm text-success-fg">{done}</p> : null}

      <ConfirmDialog
        open={dialog === "send"} title={resend ? "Send the invitation again?" : "Send the invitation?"}
        description={mayHaveArrived ? "The last email may have arrived. Ask the owner first, or they get it twice." : resend ? "The owner gets the same email once more. The agreement stays the same." : "The owner gets one email with the agreement and a button to activate the studio."}
        confirmLabel="Send" busyLabel="Sending" pending={pending} error={error} onConfirm={() => send(false)} onCancel={close}
      />
      <ConfirmDialog open={dialog === "second"} title="This person already has a studio" description="Go on only when they want one more." confirmLabel="Send anyway" busyLabel="Sending" pending={pending} error={error} onConfirm={() => send(true)} onCancel={close} />
      <ConfirmDialog open={dialog === "withdraw"} title="Withdraw the invitation?" description="The link stops working at once. The studio stays, and you can invite the owner again later." confirmLabel="Withdraw" tone="danger" pending={pending} error={error} onConfirm={withdraw} onCancel={close} />
      <ConfirmDialog open={dialog === "extend"} title="Extend free time" description="The new day applies at once. Nothing is charged." confirmLabel="Extend" pending={pending} error={error} onConfirm={() => extend(false)} onCancel={close}>
        <label className="mt-3 flex flex-col gap-1.5 text-sm font-medium">
          New last free day
          <input type="date" value={until} min={freeThrough ?? undefined} onChange={(event) => setUntil(event.target.value)} className={fieldControlClass()} />
        </label>
        {reasonField}
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "free"} title="Make this studio complimentary?" description="It keeps its plan and team, with nothing to pay and no end date. This applies at once." confirmLabel="Make complimentary" pending={pending} error={error} onConfirm={() => extend(true)} onCancel={close}>{reasonField}</ConfirmDialog>
    </>
  );
}
