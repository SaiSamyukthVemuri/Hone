import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { buttonClasses } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { messageLabel, studioClass, type Agreement, type StudioMessage } from "@/lib/commercial/agreement";
import type { StudioCommercial } from "@/lib/commercial/server";
import { longDate } from "@/lib/commercial/statement";
import { PLANS } from "@/lib/subscriptions/plans";
import { AgreementRows } from "@/components/agreement-rows";
import { FrontDeskNote, type FrontDeskState } from "../front-desk-note";
import { AccessEndingPart } from "./access-ending-part";
import { AgreementControls } from "./agreement-controls";

const STATE: Record<Agreement["state"], string> = { draft: "Not sent", sent: "Sent", accepted: "In force", superseded: "Replaced", ended: "Ended" };

export function AgreementSection({ studioId, commercial, frontDesk }: { studioId: string; commercial: StudioCommercial | null; frontDesk: FrontDeskState }) {
  const kind = studioClass(commercial);
  const heading = (
    <div className="mb-3 flex flex-wrap items-center gap-3">
      <h2 className="text-lg font-semibold tracking-tight">Agreement</h2>
      <StatusPill tone={kind.tone}>{kind.label}</StatusPill>
    </div>
  );
  if (!commercial) {
    return <section>{heading}<p role="alert" className="text-sm text-warning-fg">The agreement could not be read. Reload the page before you decide anything.</p></section>;
  }
  const { inForce, open, history, unreadable, messages, invitedUntil } = commercial;
  const shown = inForce ?? open;
  const receptionists = commercial.paidPlan ? PLANS[commercial.paidPlan].receptionistLimit : commercial.canceled ? 0 : shown?.receptionists ?? 0;
  const frontDeskNote = <FrontDeskNote state={frontDesk} receptionists={receptionists} />;
  const canceled = commercial.canceled ? (
    <p className="max-w-prose text-sm">
      The owner&rsquo;s {PLANS[commercial.canceled.plan].label} subscription was canceled on <FormattedDateTime iso={commercial.canceled.at} />. New bookings and new charts are stopped. The owner can restart it in Settings, Subscription.
      {inForce?.freeThrough ? " More free time given here opens the studio again." : ""}
    </p>
  ) : null;
  if (!shown) {
    return (
      <section>
        {heading}
        {canceled ?? <p className="max-w-prose text-sm text-fg-muted">
          {commercial.paidPlan ? "This studio pays for its plan by card. It has no separate agreement." : "This studio was here before agreements. Its access is complimentary: nothing is charged and nothing is limited."}
        </p>}
        <div className="mt-3 empty:hidden">{frontDeskNote}</div>
        <AccessEndingPart studioId={studioId} commercial={commercial} />
      </section>
    );
  }
  const latest = messages[0] ?? null;
  const earlier = [...history.filter((row) => row.id !== shown.id).map((row) => ({ ...row, label: studioClass({ paidPlan: null, inForce: row, open: null }).label })), ...unreadable.map((row) => ({ ...row, label: "Could not read" }))].sort((a, b) => b.version - a.version);
  return (
    <section>
      {heading}
      <div className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4">
        {canceled}
        {inForce ? (
          <p className="text-sm">
            {inForce.basis === "improved_by_hone" ? "Improved by Hone" : "Accepted by the owner"}
            {inForce.acceptedAt ? <> on <FormattedDateTime iso={inForce.acceptedAt} /></> : null}
            {inForce.reason ? <span className="text-fg-muted"> ({inForce.reason})</span> : null}
          </p>
        ) : (
          <InvitationState agreement={shown} message={latest} invitedUntil={invitedUntil} />
        )}
        <AgreementRows rows={currentRows(shown, commercial)} />
        {frontDeskNote}
        <div className="flex flex-wrap gap-2">
          <AgreementControls
            studioId={studioId}
            agreementId={shown.id}
            newestMessage={latest?.id ?? null}
            open={!inForce}
            everSent={shown.state === "sent"}
            invited={invitedUntil !== null}
            mayHaveArrived={latest?.state === "uncertain"}
            freeThrough={commercial.paidPlan ? null : inForce?.freeThrough ?? null}
          />
          {inForce ? null : <Link href={`/admin/studios/${studioId}/offer`} className={buttonClasses()}>Change the offer</Link>}
          <Link href={`/admin/studios/new?like=${studioId}`} className={buttonClasses()}>Copy to a new studio</Link>
        </div>
        <AccessEndingPart studioId={studioId} commercial={commercial} />
        {messages.length > 0 ? <Messages messages={messages} /> : null}
        {earlier.length > 0 ? (
          <details className="text-sm">
            <summary className="flex min-h-[44px] cursor-pointer items-center text-fg-muted hover:text-fg pointer-fine:min-h-8">Earlier versions ({earlier.length})</summary>
            <ul className="mt-1 divide-y divide-line border-y border-line">
              {earlier.map((row) => (
                <li key={row.id} className="flex flex-wrap gap-x-4 gap-y-0.5 py-2">
                  <span className="tabular-nums">Version {row.version}</span>
                  <span>{row.label}</span>
                  <span className="text-fg-muted">{STATE[row.state]}, made <FormattedDateTime iso={row.createdAt} /> by {row.createdByEmail}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </section>
  );
}

// Constraint: the stored words stay as the owner accepted them. Only the row with the end follows the notice.
function currentRows(shown: Agreement, { ending, paidPlan, canceled }: StudioCommercial) {
  const ends = !paidPlan && !canceled && (ending?.state === "announced" || ending?.state === "ended") ? `Complimentary through ${longDate(ending.lastDay)}` : null;
  return shown.statement.rows.map((row) => (ends && row.label === "Arrangement" ? { ...row, value: ends } : row));
}

function InvitationState({ agreement, message, invitedUntil }: { agreement: Agreement; message: StudioMessage | null; invitedUntil: string | null }) {
  if (agreement.state === "draft") return <p className="text-sm">The studio exists. The owner has not been invited yet.</p>;
  if (!invitedUntil) return <p className="text-sm text-warning-fg">The owner can no longer accept this invitation. Send it again to start a new one.</p>;
  const mail = message ? messageLabel(message) : null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>The owner can accept until <FormattedDateTime iso={invitedUntil} />.</p>
      {mail ? <p className="flex flex-wrap items-center gap-2"><StatusPill tone={mail.tone}>{mail.label}</StatusPill>{mail.detail ? <span className="text-fg-muted">{mail.detail}</span> : null}</p> : null}
    </div>
  );
}

function Messages({ messages }: { messages: StudioMessage[] }) {
  return (
    <details className="text-sm">
      <summary className="flex min-h-[44px] cursor-pointer items-center text-fg-muted hover:text-fg pointer-fine:min-h-8">Invitation emails ({messages.length})</summary>
      <ul className="mt-1 divide-y divide-line border-y border-line">
        {messages.map((message) => {
          const { label, tone } = messageLabel(message);
          return (
            <li key={message.id} className="flex flex-wrap items-center gap-x-4 gap-y-0.5 py-2">
              <StatusPill tone={tone}>{label}</StatusPill>
              <span className="min-w-0 break-words">{message.recipient}</span>
              <span className="text-fg-muted">{message.lastAttemptAt ? <>Last tried <FormattedDateTime iso={message.lastAttemptAt} /></> : <>Queued <FormattedDateTime iso={message.createdAt} /></>}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
