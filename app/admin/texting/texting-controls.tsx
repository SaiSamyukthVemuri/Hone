"use client";

import { useActionState } from "react";
import { buttonClasses } from "@/components/ui/button";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { pauseStudioTextsAction, switchCanadaAction, type TextingAnswer } from "./actions";

const Said = ({ answer }: { answer: TextingAnswer }) => <p role={answer && !answer.ok ? "alert" : "status"} className={cx("text-sm empty:hidden", answer && !answer.ok ? "text-danger-fg" : "text-success-fg")}>{answer?.message}</p>;

export function CanadaSwitch({ open, studios }: { open: boolean; studios: number }) {
  const [answer, run, pending] = useActionState<TextingAnswer, FormData>(switchCanadaAction, null);
  return (
    <form action={run} className="flex flex-col gap-2">
      <input type="hidden" name="open" value={open ? "no" : "yes"} />
      <input type="hidden" name="studios" value={studios} />
      <div>
        <button type="submit" disabled={pending} className={buttonClasses({ variant: open ? "secondary" : "primary" })}>
          {pending ? (open ? "Stopping…" : "Opening…") : open ? "Stop texts in Canada" : "Open texting for Canada"}
        </button>
      </div>
      <Said answer={answer} />
    </form>
  );
}

export function PauseStudio({ studioId, studio, paused }: { studioId: string; studio: string; paused: boolean }) {
  const [answer, run, pending] = useActionState<TextingAnswer, FormData>(pauseStudioTextsAction, null);
  const verb = paused ? "Resume" : "Pause";
  return (
    <details>
      <summary aria-label={`${verb} texts of ${studio}`} className="flex min-h-[44px] cursor-pointer items-center text-sm font-bold sm:min-h-0">{verb}</summary>
      <form action={run} className="flex min-w-48 flex-col gap-2 py-2">
        <input type="hidden" name="studio" value={studioId} />
        <input type="hidden" name="pause" value={paused ? "no" : "yes"} />
        <label className="text-sm font-bold">Reason
          <input name="reason" required minLength={3} maxLength={500} autoComplete="off" className={cx("mt-1 block h-11 w-full rounded-md border border-line-strong bg-surface px-3 font-normal", FOCUS_RING)} />
        </label>
        <button type="submit" disabled={pending} className={buttonClasses({ size: "sm", variant: paused ? "primary" : "secondary" })}>{pending ? "Saving…" : `${verb} texts`}</button>
        <Said answer={answer} />
      </form>
    </details>
  );
}
