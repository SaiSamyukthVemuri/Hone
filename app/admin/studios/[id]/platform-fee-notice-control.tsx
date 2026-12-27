"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { recordPlatformFeeNoticeAction, sendPlatformFeeNoticeAction, type FeeNoticeRecordResult, type FeeNoticeSendResult } from "./platform-fee-notice-actions";

const REFUSED: Record<Exclude<FeeNoticeSendResult["status"], "done">, string> = {
  stopped: "Sending is not possible now. Nothing was sent. Reload the page to see why.",
  name: "Type the name exactly as it is written. Nothing was sent.",
  changed: "The owners or the day changed since you opened this page. Nothing was sent. Reload the page and check it.",
  not_needed: "This studio does not need the email any more. Nothing was sent. Reload the page.",
  nothing_new: "Every owner already has this email, or it is not known. Nothing was sent.",
  failed: "It could not be saved. Nothing was sent. Reload the page before you try again.",
};
const RECORDED: Record<FeeNoticeRecordResult["status"], string> = {
  recorded: "The day is recorded. No fee has started.",
  already_told: "The day was recorded before. Nothing was changed.",
  not_all: "Not every owner has the email yet. No day was recorded.",
  bounced: "An email bounced, so no day was recorded. Correct the owner's address if it is wrong, then send it again.",
  waiting: "An email is still on its way, so no day was recorded. Check again later.",
  unread: "Hone could not read whether the emails arrived, so no day was recorded. Look at the email provider first.",
  wrong_place: "This is not the live site, so nothing was recorded.",
  failed: "The day was not recorded. Reload the page before you try again.",
};
const NO_ANSWER = "No answer from Hone. Reload the page to see what happened.";

type Props = { studioId: string; studioName: string; owners: string; toSend: string; again: boolean; earliestDay: string; canRecord: boolean };

export function PlatformFeeNoticeControl({ studioId, studioName, owners, toSend, again, earliestDay, canRecord }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);
  const [lookedUp, setLookedUp] = useState(false);
  const [pending, start] = useTransition();

  const send = () => start(async () => {
    const result = await sendPlatformFeeNoticeAction({ studioId, owners, earliestDay, name }).catch(() => null);
    if (result?.status !== "done") return setError(result ? REFUSED[result.status] : NO_ANSWER);
    const { sent, ...rest } = result.tally;
    const open = Object.values(rest).reduce((sum, count) => sum + count, 0);
    setSaid(`Sent: ${sent}.${open ? ` Not sent or not known: ${open}. See the list.` : " Check the delivery in a few minutes, then record the day."}`);
    setOpen(false);
    setName("");
    router.refresh();
  });
  const record = () => start(async () => {
    const result = await recordPlatformFeeNoticeAction({ studioId, lookedUp }).catch(() => null);
    setUnread(result?.status === "unread");
    setLookedUp(false);
    setSaid(result ? RECORDED[result.status] : NO_ANSWER);
    router.refresh();
  });

  return (
    <div className="flex flex-wrap items-center gap-3">
      {toSend ? <Button disabled={pending} onClick={() => { setError(null); setSaid(null); setOpen(true); }}>{again ? "Send it again" : "Email the owners"}</Button> : null}
      {canRecord ? <Button disabled={pending} onClick={record}>{pending && !open ? "Checking" : "Check delivery and record the day"}</Button> : null}
      {unread ? (
        <label className="flex min-h-[44px] w-full items-center gap-2 text-sm">
          <input type="checkbox" checked={lookedUp} disabled={pending} onChange={(event) => setLookedUp(event.target.checked)} />
          I looked at the email provider, and every email was delivered
        </label>
      ) : null}
      {said ? <p role="status" className="text-sm">{said}</p> : null}
      <ConfirmDialog
        open={open} title="Tell the owners about the platform fee?" confirmLabel="Send the email" busyLabel="Sending" pending={pending} error={error}
        description={`It goes to ${toSend}. It says that the fee does not start before ${earliestDay}.`}
        onConfirm={send} onCancel={() => setOpen(false)}
      >
        <label className="mt-3 flex flex-col gap-1.5 text-sm font-medium">
          Type {studioName} to confirm
          <input value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" className={fieldControlClass()} />
        </label>
      </ConfirmDialog>
    </div>
  );
}
