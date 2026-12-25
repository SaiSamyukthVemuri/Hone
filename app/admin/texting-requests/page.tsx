import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingButton } from "@/components/pending-button";
import { Card } from "@/components/ui/card";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { listWaitingSharedNumberRequests, type WaitingSharedNumberRequest } from "@/lib/sms/shared-number-requests";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { decideTextingRequestAction } from "./actions";
import { decisionNotice } from "./notices";

export const dynamic = "force-dynamic";

export default async function TextingRequestsPage({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  await requirePlatformAdmin();
  const notice = decisionNotice((await searchParams).result);
  const list = await listWaitingSharedNumberRequests(createAdminClient());

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Texting requests</h1>
        <p className="mt-1 text-sm text-fg-muted">Canadian studios waiting to use Hone&apos;s shared number.</p>
      </div>
      {notice ? (
        <p role={notice.ok ? "status" : "alert"} data-testid="texting-request-notice" className={notice.ok ? "text-sm text-success-fg" : "text-sm text-danger-fg"}>{notice.text}</p>
      ) : null}
      {list.kind === "not_available" ? <p className="text-sm">Not available yet (migration pending).</p> : null}
      {list.kind === "failed" ? <p role="alert" className="text-sm text-danger-fg">The requests couldn&apos;t be read. Reload to try again.</p> : null}
      {list.kind === "ok" ? (
        <>
          {list.unreadable > 0 || list.truncated ? (
            <p role="alert" className="text-sm text-danger-fg">Some studios couldn&apos;t be checked, so this list may be missing a request. Reload to try again.</p>
          ) : null}
          {list.requests.length === 0 ? <p data-testid="texting-requests-empty" className="text-sm">No requests are waiting.</p> : null}
          {list.requests.map((request) => <Request key={request.requestId} request={request} />)}
        </>
      ) : null}
    </div>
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
      <h2 className="text-base font-semibold [overflow-wrap:anywhere]">{request.studioName}</h2>
      <dl className="flex flex-col divide-y divide-line text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
            <dt className="text-fg-muted">{label}</dt>
            <dd className="font-medium [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      <form action={decideTextingRequestAction}>
        {ids}
        <input type="hidden" name="decision" value="approved" />
        <p className="mb-2 text-sm">The studio can text from the shared number as soon as you approve.</p>
        <PendingButton variant="primary" busyLabel="Approving…">Approve</PendingButton>
      </form>
      <form action={decideTextingRequestAction} className="flex flex-col gap-2">
        {ids}
        <input type="hidden" name="decision" value="declined" />
        <FieldLabel label="Reason to decline" required hint="The owner sees this. Leave out client details.">
          <input name="reason" required minLength={3} maxLength={200} autoComplete="off" className={fieldControlClass()} />
        </FieldLabel>
        <div><PendingButton busyLabel="Declining…">Decline</PendingButton></div>
      </form>
    </Card>
  );
}
