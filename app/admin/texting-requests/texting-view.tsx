import type { ReactNode } from "react";
import { AdminHeader, Notice, SectionHead } from "@/components/admin/kit";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingButton } from "@/components/pending-button";
import { Card } from "@/components/ui/card";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { sharedNumberTakesStudios } from "@/lib/sms/shared-number-account";
import type { listWaitingSharedNumberRequests, WaitingSharedNumberRequest } from "@/lib/sms/shared-number-requests";
import { decideTextingRequestAction } from "./actions";
import type { decisionNotice } from "./notices";

type Waiting = Awaited<ReturnType<typeof listWaitingSharedNumberRequests>>;

export function TextingView({ list, notice, sample, records }: { list: Waiting; notice: ReturnType<typeof decisionNotice>; sample: boolean; records: ReactNode }) {
  return (
    <>
      <AdminHeader title="Texting" facts={["Which studios can text their clients", "Requests for Hone's shared number"]} />
      {sample ? <Notice tone="info" title="These are the test site's own records.">The sample data does not cover this page.</Notice> : null}
      {notice ? <div data-testid="texting-request-notice"><Notice tone={notice.ok ? "info" : "danger"} title={notice.text} /></div> : null}
      <section aria-label="Requests to answer" className="mt-6">
        <SectionHead title={list.kind === "ok" ? `Requests to answer (${list.requests.length})` : "Requests to answer"} />
        <p className="pt-2 text-sm text-fg-muted">Requests to use a shared number. US studios set up their own number and need no approval here.{sharedNumberTakesStudios() ? null : " There is no shared number for further Canadian studios yet, so a request can only be declined."}</p>
        {list.kind === "not_available" ? <p className="py-4 text-sm">Not available yet (migration pending).</p> : null}
        {list.kind === "failed" ? <Notice tone="danger" title="The requests couldn't be read. Reload to try again." /> : null}
        {list.kind === "ok" ? (
          <>
            {list.unreadable > 0 || list.truncated ? <Notice tone="danger" title="Some studios couldn't be checked, so this list may be missing a request. Reload to try again." /> : null}
            {list.requests.length === 0 ? <p data-testid="texting-requests-empty" className="py-4 text-sm">No requests are waiting.</p> : null}
            <div className="grid gap-4 pt-4 lg:grid-cols-2">{list.requests.map((request) => <Request key={request.requestId} request={request} />)}</div>
          </>
        ) : null}
      </section>
      {records}
    </>
  );
}

function Request({ request }: { request: WaitingSharedNumberRequest }) {
  const rows = [
    ["Name in texts", request.textName],
    ["Support contact", request.supportContact],
    ["Requested", <FormattedDateTime key="requested" iso={request.requestedAt} />],
  ] as const;
  const ids = (
    <>
      <input type="hidden" name="requestId" value={request.requestId} />
      <input type="hidden" name="studioId" value={request.studioId} />
    </>
  );
  return (
    <Card as="section" aria-label={request.studioName} data-testid="texting-request" className="flex flex-col gap-4">
      <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{request.studioName}</h3>
      <dl className="flex flex-col divide-y divide-line text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
            <dt className="text-fg-muted">{label}</dt>
            <dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      {sharedNumberTakesStudios() ? (
        <form action={decideTextingRequestAction}>
          {ids}
          <input type="hidden" name="decision" value="approved" />
          <p className="mb-2 text-sm">The studio can text from the shared number as soon as you approve.</p>
          <PendingButton variant="primary" busyLabel="Approving…">Approve</PendingButton>
        </form>
      ) : null}
      <form action={decideTextingRequestAction} className="flex flex-col gap-2">
        {ids}
        <input type="hidden" name="decision" value="declined" />
        <FieldLabel label="Reason to decline" required hint={sharedNumberTakesStudios() ? "The owner sees this. Leave out client details." : "Kept with the request. Leave out client details."}>
          <input name="reason" required minLength={3} maxLength={200} autoComplete="off" className={fieldControlClass()} />
        </FieldLabel>
        <div><PendingButton busyLabel="Declining…">Decline</PendingButton></div>
      </form>
    </Card>
  );
}
