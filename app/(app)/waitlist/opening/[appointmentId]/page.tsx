import type { ReactNode } from "react";

import { estimateWindowCapacityAction } from "@/app/(app)/settings/waitlist/window-capacity-actions";
import { PendingLink } from "@/components/pending-link";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { CancellationOpeningUnavailable, freedTimeText, openingHref } from "@/components/waitlist/cancellation-opening";
import { InviteOutcomeBoundary } from "@/components/waitlist/invite-outcome-boundary";
import { OpeningReview } from "@/components/waitlist/opening-review";
import { getNewClientAdmissionMode, invitedBookingRefusalKind } from "@/lib/booking/new-client-admission";
import { localWeekdayDate, resolveTimeFormat } from "@/lib/booking/tz";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { openingInviteDraft } from "@/lib/waitlist/cancellation-opening-draft";
import { loadCancellationOpening, readFreedTime } from "@/lib/waitlist/cancellation-opening-read";
import { admissionCommandAdapter } from "@/lib/waitlist/invite-to-book-adapter";
import { INVITE_ADMISSION_CLOSED_BANNER_COPY, INVITE_ADMISSION_UNREADABLE_COPY } from "@/lib/waitlist/invite-to-book-contract";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { inviteForOpeningAction } from "./actions";

export const dynamic = "force-dynamic";

function Shell({ appointmentId, entryNames = {}, description, back, children }: { appointmentId: string; entryNames?: Readonly<Record<string, string>>; description?: string; back: string | null; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Fill a cancelled time"
        description={description}
        action={back ? <PendingLink href={back} prefetch={false} className={buttonClasses({ size: "sm" })}>Back to appointment</PendingLink> : undefined}
      />
      <InviteOutcomeBoundary action={inviteForOpeningAction.bind(null, appointmentId)} entryNames={entryNames}>
        <div className="flex flex-col gap-4">{children}</div>
      </InviteOutcomeBoundary>
    </div>
  );
}

export default async function WaitlistOpeningPage({ params }: { params: Promise<{ appointmentId: string }> }) {
  const viewer = await requirePractitionerWithStudio();
  const { studio, practitioner } = viewer;
  if (practitioner.role !== "owner") return <OwnerOnlyNotice>Only studio owners can invite from the waitlist.</OwnerOnlyNotice>;

  const { appointmentId } = await params;
  const now = new Date();
  const db = await createClient();
  const time = await readFreedTime(db, viewer, appointmentId, now);
  if (time.kind !== "ok") {
    const failed = time.kind === "unavailable";
    return (
      <Shell appointmentId={appointmentId} back={null}>
        <EmptyState
          title={failed ? "This appointment could not be loaded." : "There is no freed time to fill here."}
          description={failed ? "Reload to try again." : "The appointment is not cancelled, or its time has passed."}
          action={<PendingLink href={WAITLIST_PATH} prefetch={false} className={buttonClasses()}>Open the waitlist</PendingLink>}
        />
      </Shell>
    );
  }

  const { freed } = time;
  const clock = { timeZone: studio.timezone, format: resolveTimeFormat(studio) };
  const back = `/calendar/${freed.appointmentId}`;
  const [read, admission] = await Promise.all([loadCancellationOpening(db, viewer, freed, now), getNewClientAdmissionMode(studio).then(invitedBookingRefusalKind)]);
  if (read.kind !== "ok") {
    return (
      <Shell appointmentId={appointmentId} back={back}>
        <CancellationOpeningUnavailable freed={freed} clock={clock} retryHref={openingHref(freed.appointmentId)} />
      </Shell>
    );
  }

  const { opening } = read;
  const blockedReason = admission === null ? null : admission === "closed" ? INVITE_ADMISSION_CLOSED_BANNER_COPY : INVITE_ADMISSION_UNREADABLE_COPY;
  return (
    <Shell
      appointmentId={appointmentId}
      entryNames={Object.fromEntries([...opening.fits, ...opening.invited].map((p) => [p.entryId, p.name]))}
      back={back}
      description={`${localWeekdayDate(new Date(freed.startsAt), clock.timeZone)} · ${freedTimeText(freed, clock)}`}
    >
      <OpeningReview
        opening={opening}
        clock={clock}
        draft={openingInviteDraft(opening, studio.timezone, now)}
        blocked={
          blockedReason ? (
            <section role="status" data-testid="invites-blocked-admission" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg">
              <p className="min-w-0 flex-[1_1_20rem]">{blockedReason}</p>
              <PendingLink href="/settings/booking#new-client-admission" prefetch={false} className={buttonClasses({ size: "sm" })}>Open booking settings</PendingLink>
            </section>
          ) : null
        }
        blockedReason={blockedReason}
        capabilities={admissionCommandAdapter.capabilities}
        estimateCapacity={estimateWindowCapacityAction}
      />
    </Shell>
  );
}
