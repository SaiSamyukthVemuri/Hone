"use client";

import { useActionState } from "react";
import { actionClass, FIELD } from "@/components/admin/kit";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { reopenIssueAction, resolveIssueAction, sendReceiptAgainAction, type IssueState } from "./issue-actions";

const Said = ({ state }: { state: IssueState }) => <p role="alert" className="text-sm leading-6 text-danger-fg empty:hidden">{state?.message}</p>;
const Note = ({ label }: { label: string }) => (
  <label className="block text-[0.9375rem] font-bold leading-6">{label}
    <textarea name="note" required maxLength={500} rows={2} className={cx(FIELD, "mt-1 block w-full py-2 font-normal")} />
  </label>
);

export function ResolveForm({ cause, seen }: { cause: string; seen: string }) {
  const [state, act, pending] = useActionState(resolveIssueAction, null);
  return (
    <form action={act} className="grid gap-3">
      <input type="hidden" name="cause" value={cause} /><input type="hidden" name="seen" value={seen} />
      <Note label="What did you do?" />
      <label className="flex min-h-[44px] items-center gap-3 text-sm"><input type="checkbox" name="checked" value="yes" required className={cx("size-5 shrink-0", FOCUS_RING)} />I checked that this is solved.</label>
      <Said state={state} />
      <button type="submit" disabled={pending} className={cx(actionClass("light", "px-5"), "w-fit")}>{pending ? "Closing" : "Mark as resolved"}</button>
    </form>
  );
}

export function ReopenForm({ action }: { action: string }) {
  const [state, act, pending] = useActionState(reopenIssueAction, null);
  return (
    <form action={act} className="grid max-w-xl gap-3 pb-3">
      <input type="hidden" name="action" value={action} />
      <Note label="Why open it again?" />
      <Said state={state} />
      <button type="submit" disabled={pending} className={cx(actionClass("light", "px-5"), "w-fit")}>{pending ? "Opening" : "Open again"}</button>
    </form>
  );
}

export function SendAgain({ record, studio }: { record: string; studio: string }) {
  const [state, act, pending] = useActionState(sendReceiptAgainAction, null);
  return (
    <form action={act} className="grid justify-items-end">
      <input type="hidden" name="record" value={record} />
      <button type="submit" disabled={pending} aria-label={"Send the receipt again, " + studio} className={cx("inline-flex min-h-[44px] cursor-pointer items-center rounded-sm text-sm font-bold text-success-fg hover:underline sm:min-h-8", FOCUS_RING)}>{pending ? "Sending" : "Send again"}</button>
      <Said state={state} />
    </form>
  );
}
