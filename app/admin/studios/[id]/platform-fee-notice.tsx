import { EmailPreview } from "@/app/admin/studios/email-preview";
import { StatusPill } from "@/components/ui/status-pill";
import { earliestFeeDay, feeDayText, type FeeNotice, type FeeNoticeStop } from "@/lib/admin/platform-fee-notice";
import { noticeLabel } from "@/lib/legal/terms-notice";
import { PlatformFeeNoticeControl } from "./platform-fee-notice-control";

const STOP: Record<FeeNoticeStop, string> = {
  draft: "The words of the fee are still a draft, so this email cannot be sent.",
  fee_off: "Hone's own switch for the fee is off, so an owner could not accept the fee yet. Switch it on first.",
  preview: "This is a preview of the site, so nothing can be sent from here.",
  not_live: "This is not the live site, so nothing can be sent from here.",
  no_mail: "Email is not set up on this site.",
  no_owner: "This studio has no active owner with a confirmed address.",
  no_country: "The studio's country and currency are not recorded yet.",
};

export function PlatformFeeNotice({ studioId, notice }: { studioId: string; notice: FeeNotice }) {
  const { toldOn, stop, email, owners, messages, otherBps, stoppedBefore } = notice;
  const has = new Set(messages.filter((m) => !["pending", "failed", "bounced"].includes(m.state)).map((m) => m.recipient.toLowerCase()));
  if (toldOn) return <p>The owners were told on {feeDayText(toldOn)}. The fee can start on {earliestFeeDay(toldOn)} at the earliest, after an owner accepts it.</p>;
  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-semibold">30 days&apos; notice</h3>
      <p className="max-w-[65ch] text-fg-muted">
        This studio already took a card payment, so its owners get an email at least 30 days before the fee starts. The email starts no fee and changes no payment.
      </p>
      {otherBps ? <p>The fee is prepared at {otherBps / 100}% now. Sending this email changes that to 0.5%.</p> : null}
      {stoppedBefore ? <p>Hone stopped the fee for this studio before. Check why before you send this email.</p> : null}
      {messages.length > 0 ? (
        <ul className="divide-y divide-line border-y border-line">
          {messages.map((message) => {
            const { label, tone, detail } = noticeLabel(message);
            return (
              <li key={message.id} className="flex flex-col gap-0.5 py-2">
                <span className="flex flex-wrap items-center gap-2"><span className="min-w-0 break-words">{message.recipient}</span><StatusPill tone={tone}>{label}</StatusPill></span>
                {detail ? <span className="text-fg-muted">{detail}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {stop ? <p>{STOP[stop]}</p> : null}
      {email ? (
        <details>
          <summary className="flex min-h-[44px] cursor-pointer items-center text-fg-muted hover:text-fg pointer-fine:min-h-8">Read the email</summary>
          <EmailPreview title="Notice of the platform fee" to={owners.join(", ") || "Nobody"} email={email} />
        </details>
      ) : null}
      {stop ? null : (
        <PlatformFeeNoticeControl
          studioId={studioId} studioName={notice.studioName} owners={owners.join(", ")}
          toSend={owners.filter((owner) => !has.has(owner)).join(", ")} again={messages.length > 0} earliestDay={notice.earliestDay}
          canRecord={messages.some((message) => message.state === "sent" || message.state === "delivered")}
        />
      )}
    </div>
  );
}
