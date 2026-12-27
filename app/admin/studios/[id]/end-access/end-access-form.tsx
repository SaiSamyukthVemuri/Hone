"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { longDate } from "@/lib/commercial/statement";
import { buildAccessEndingEmail } from "@/lib/email/templates/access-ending";
import { EmailPreview } from "../../email-preview";
import { startAccessEndingAction } from "../access-ending-actions";
import { ENDING_ANSWER } from "../ending-answers";

type Props = { studioId: string; studioName: string; ownerEmail: string; earliest: string; origin: string; noAgreement: boolean };
type Field = "lastDay" | "reason" | "name";

export function EndAccessForm({ studioId, studioName, ownerEmail, earliest, origin, noAgreement }: Props) {
  const router = useRouter();
  const [lastDay, setLastDay] = useState(earliest);
  const [reason, setReason] = useState("");
  const [name, setName] = useState("");
  const [asking, setAsking] = useState(false);
  const [wrong, setWrong] = useState<{ field: Field; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(lastDay) ? lastDay : earliest;

  const ask = () => {
    const next = lastDay < earliest ? { field: "lastDay" as const, message: `The owner gets at least 90 days. Choose ${longDate(earliest)} or later.` }
      : reason.trim() === "" ? { field: "reason" as const, message: "Write down why." } : null;
    setWrong(next);
    setError(null);
    if (next) document.getElementById(next.field)?.focus();
    else setAsking(true);
  };
  const send = () =>
    start(async () => {
      try {
        const result = await startAccessEndingAction({ studioId, ownerEmail, lastDay, reason, name });
        if (result.status === "queued") return router.push(`/admin/studios/${studioId}`);
        if (result.status === "invalid") {
          setWrong({ field: result.field, message: result.message });
          if (result.field !== "name") setAsking(false);
          return;
        }
        setError(ENDING_ANSWER[result.status]);
      } catch {
        setError("No answer from Hone. Open the studio again to see what happened.");
      }
    });
  const problem = (field: Field) => wrong?.field === field ? <span id={`${field}-problem`} role="alert" className="text-sm font-normal text-danger-fg">{wrong.message}</span> : null;
  const marked = (field: Field) => wrong?.field === field ? { "aria-invalid": true, "aria-describedby": `${field}-problem` } : {};

  return (
    <form noValidate onSubmit={(event) => { event.preventDefault(); ask(); }} className="flex flex-col gap-6">
      <div className="grid gap-4 sm:grid-cols-[14rem_minmax(0,1fr)]">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Last complimentary day
          <input id="lastDay" type="date" min={earliest} value={lastDay} onChange={(event) => setLastDay(event.target.value)} className={fieldControlClass()} {...marked("lastDay")} />
          {problem("lastDay")}
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Why, for Hone only
          <input id="reason" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} className={fieldControlClass()} {...marked("reason")} />
          {problem("reason")}
        </label>
      </div>
      <EmailPreview title="Notice to the owner" to={ownerEmail} email={buildAccessEndingEmail({ studioId, studioName, lastDay: day, origin })} />
      <div><Button type="submit" variant="primary">Send the notice</Button></div>
      <ConfirmDialog
        open={asking} tone="danger" title={`End complimentary access on ${longDate(day)}?`}
        description={`One email goes to ${ownerEmail}. You can take this back at any time.`}
        confirmLabel="Send the notice" busyLabel="Sending" pending={pending} error={error} onConfirm={send} onCancel={() => setAsking(false)}
      >
        {noAgreement ? <p className="mt-3 text-sm font-medium text-warning-fg">This studio has no agreement in Hone, so Hone cannot tell whether it is an internal studio. Never end an internal studio.</p> : null}
        <label className="mt-3 flex flex-col gap-1.5 text-sm font-medium">
          <span>Type <span className="font-semibold">{studioName}</span> to confirm</span>
          <input value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" className={fieldControlClass()} {...marked("name")} />
          {problem("name")}
        </label>
      </ConfirmDialog>
    </form>
  );
}
