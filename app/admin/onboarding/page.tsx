import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { buttonClasses } from "@/components/ui/button";
import { INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatusPill } from "@/components/ui/status-pill";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { messageLabel, studioClass } from "@/lib/commercial/agreement";
import { BOARD_LIMIT, loadOnboardingBoard, type OnboardingRow } from "@/lib/commercial/server";
import { PLANS, parsePlanKey } from "@/lib/subscriptions/plans";
import { DiscardDraftButton } from "./discard-draft-button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Onboarding · Admin", robots: { index: false, follow: false } };

const ROW = cx("relative flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm", INTERACTIVE_ROW);
const LIST = "divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface";

export default async function OnboardingPage() {
  await requirePlatformAdmin();
  const { drafts, waiting, accepted, total } = await loadOnboardingBoard();
  const empty = drafts.length + waiting.length + accepted.length === 0;
  return (
    <div className="flex flex-col gap-8">
      <PageHeader title="Onboarding" description="Drafts, invitations and studios that accepted an agreement." />
      {empty ? (
        <EmptyState title="No agreements yet" description="Create a studio, agree on the terms and send the owner one invitation." action={<Link href="/admin/studios/new" className={buttonClasses({ variant: "primary" })}>New studio</Link>} />
      ) : null}

      {drafts.length > 0 ? (
        <Section title="Drafts" count={drafts.length}>
          {drafts.map((draft) => {
            const plan = parsePlanKey(draft.form.plan);
            return (
              <li key={draft.id} className={ROW}>
                <Link href={`/admin/studios/new?draft=${draft.id}`} className="min-w-0 flex-1 basis-48 truncate font-medium after:absolute after:inset-0">{draft.form.name.trim() || "Unnamed studio"}</Link>
                <span className="text-fg-muted">{plan ? PLANS[plan].label : "No plan yet"}</span>
                <span className="text-fg-muted">Saved <FormattedDateTime iso={draft.updatedAt} /></span>
                <DiscardDraftButton draftId={draft.id} name={draft.form.name.trim() || "Unnamed studio"} />
              </li>
            );
          })}
        </Section>
      ) : null}
      {waiting.length > 0 ? <Section title="Waiting for the owner" count={waiting.length}>{waiting.map((row) => <StudioRow key={row.id} row={row} />)}</Section> : null}
      {accepted.length > 0 ? <Section title="Accepted" count={accepted.length}>{accepted.map((row) => <StudioRow key={row.id} row={row} />)}</Section> : null}
      {total > BOARD_LIMIT ? <p className="text-xs text-fg-muted">The newest {BOARD_LIMIT} of {total} are shown. Open an older studio from Overview.</p> : null}
    </div>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 flex items-baseline gap-2 text-lg font-semibold tracking-tight">{title}<span className="text-sm font-normal tabular-nums text-fg-muted">{count}</span></h2>
      <ul className={LIST}>{children}</ul>
    </section>
  );
}

function StudioRow({ row }: { row: OnboardingRow }) {
  const { agreement, message } = row;
  const kind = studioClass(agreement && { paidPlan: null, inForce: agreement, open: null });
  const mail = message ? messageLabel(message) : { label: "Not sent yet", tone: "neutral" as const };
  const stopped = agreement?.state === "sent" && row.invitedUntil === null;
  return (
    <li className={ROW}>
      <span className="flex min-w-0 flex-1 basis-56 flex-col">
        <Link href={`/admin/studios/${row.studioId}`} className="truncate font-medium after:absolute after:inset-0">{row.name}</Link>
        <span className="truncate text-xs text-fg-muted">{row.ownerEmail}</span>
      </span>
      <span className="text-fg-muted">{kind.label}</span>
      {agreement === null ? null : row.accepted ? (
        <span className="text-fg-muted">{agreement.acceptedAt ? <>Accepted <FormattedDateTime iso={agreement.acceptedAt} format="date" /></> : null}</span>
      ) : (
        <>
          <StatusPill tone={mail.tone}>{mail.label}</StatusPill>
          {stopped ? <StatusPill tone="warning">Invitation ended</StatusPill> : null}
        </>
      )}
    </li>
  );
}
