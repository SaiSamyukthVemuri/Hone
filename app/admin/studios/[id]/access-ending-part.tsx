import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { buttonClasses } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { messageLabel } from "@/lib/commercial/agreement";
import { canEndAccess, type StudioCommercial } from "@/lib/commercial/server";
import { longDate } from "@/lib/commercial/statement";
import { EndingControls } from "./ending-controls";

export function AccessEndingPart({ studioId, commercial }: { studioId: string; commercial: StudioCommercial }) {
  const { ending } = commercial;
  if (!ending || commercial.paidPlan || commercial.canceled) {
    return canEndAccess(commercial) ? <div className="mt-4"><Link href={`/admin/studios/${studioId}/end-access`} className={buttonClasses()}>End complimentary access</Link></div> : null;
  }
  const { state, message, lastDay } = ending;
  const mail = messageLabel(message);
  return (
    <div className="mt-4 flex flex-col gap-3 text-sm">
      <p className={state === "not_sent" || state === "too_late" ? "text-warning-fg" : undefined}>
        {state === "announced" ? `Complimentary access ends on ${longDate(lastDay)}.`
          : state === "ended" ? `Complimentary access ended on ${longDate(lastDay)}. New bookings and new charts are stopped.`
          : state === "sending" ? `Complimentary access ends on ${longDate(lastDay)} once the notice is sent.`
          : state === "not_sent" ? "The owner has not been told, so nothing ends."
          : `The owner did not get 90 days before ${longDate(lastDay)}, so nothing ends. Keep the access, then set a later day.`}
        <span className="text-fg-muted"> ({ending.reason})</span>
      </p>
      <p className="flex flex-wrap items-center gap-2">
        <StatusPill tone={mail.tone}>{mail.label}</StatusPill>
        <span className="min-w-0 break-words">{message.recipient}</span>
        {message.settledAt ? <span className="text-fg-muted"><FormattedDateTime iso={message.settledAt} /></span> : null}
        {mail.detail ? <span className="text-fg-muted">{mail.detail}</span> : null}
      </p>
      <div className="flex flex-wrap gap-2">
        <EndingControls studioId={studioId} endingId={ending.id} messageId={message.id} lastDay={lastDay} canSend={state === "not_sent"} mayHaveArrived={message.state === "uncertain"} ownerKnows={message.state !== "pending" && message.state !== "failed"} />
      </div>
    </div>
  );
}
