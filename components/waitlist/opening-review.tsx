import type { ReactNode } from "react";

import { DISCLOSURE_CHEVRON, DISCLOSURE_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import { EmptyState } from "@/components/ui/empty-state";
import { Panel } from "@/components/ui/panel";
import { PendingLink } from "@/components/pending-link";
import { CalendarDayLink, NO_TIME_COPY, OpeningCounts, invitedPersonHref, names, people, reasonRows, type StudioClock } from "@/components/waitlist/cancellation-opening";
import { InviteComposer, type InviteComposerProps } from "@/components/waitlist/invite-composer";
import { LazyDetails } from "@/components/waitlist/lazy-details";
import { formatLocalDateLabel, formatTimeForStudio, localDateString } from "@/lib/booking/tz";
import { formatMinutes } from "@/lib/sessions/treatment-time-summary";
import type { InviteDraft } from "@/lib/waitlist/b4-invitation-draft";
import type { CancellationOpening, FreedTime, OfferedStart } from "@/lib/waitlist/cancellation-opening";
import { AVAILABILITY_PREFERENCE_LABEL } from "@/lib/waitlist/join-profile";

export const FITS_SHOWN = 25;
const NAMES_SHOWN = 10;

export type OpeningReviewProps = {
  opening: CancellationOpening;
  clock: StudioClock;
  draft: InviteDraft | null;
  blocked: ReactNode | null;
  blockedReason: string | null;
  capabilities: InviteComposerProps["capabilities"];
  estimateCapacity?: InviteComposerProps["estimateCapacity"];
};

function overrun(freed: FreedTime, start: OfferedStart): string {
  const notes = [
    Date.parse(start.start) < Date.parse(freed.startsAt) ? "starts earlier" : null,
    Date.parse(start.end) > Date.parse(freed.endsAt) ? "ends later" : null,
  ].filter(Boolean);
  return notes.length > 0 ? ` (${notes.join(", ")})` : "";
}

export function OpeningReview({ opening, clock, draft, blocked, blockedReason, capabilities, estimateCapacity }: OpeningReviewProps) {
  const { service, services, fits, noTime } = opening;
  const rows = reasonRows(opening, clock);
  const composerServices = services.filter((s) => s.starts.length > 0).map(({ id, name, modality }) => ({ id, name, modality }));
  const time = (iso: string) => formatTimeForStudio(new Date(iso), clock.timeZone, clock.format);
  return (
    <>
      <OpeningCounts opening={opening} />

      <Panel title="New consultations">
        {services.length > 0 && (
          <ul data-testid="opening-services" className="flex flex-col divide-y divide-line">
            {services.map((s) => (
              <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm first:pt-0 last:pb-0">
                <span className="min-w-0 break-words font-medium">{s.name} <span className="font-normal text-fg-muted">{formatMinutes(s.minutes)}</span></span>
                <span className={s.starts.length > 0 ? "tabular-nums" : "text-fg-muted"}>
                  {s.starts.length > 0 ? `Fits at ${s.starts.map((x) => time(x.start) + overrun(opening.freed, x)).join(", ")}` : "No time offered"}
                </span>
              </li>
            ))}
          </ul>
        )}
        {noTime && <p data-testid="opening-no-time" className="text-sm">{NO_TIME_COPY[noTime]}</p>}
        {service && <p className="text-xs text-fg-muted">This time is not held. The first person to book gets it.</p>}
      </Panel>

      {blocked}

      <Panel title="Who fits" aside={fits.length > FITS_SHOWN ? `First ${FITS_SHOWN} of ${fits.length}, longest wait first` : fits.length > 1 ? "Longest wait first" : undefined}>
        {fits.length === 0 ? (
          <EmptyState inset title="No one fits this time." description={rows.length > 0 ? "The reasons are listed below." : "No one is on the new-client waitlist."} />
        ) : (
          <ul data-testid="opening-fits" className="-mx-4 -mb-4 flex flex-col divide-y divide-line overflow-hidden rounded-b-xl border-t border-line">
            {fits.slice(0, FITS_SHOWN).map((p) => (
              <li key={p.entryId} data-entry-id={p.entryId}>
                <LazyDetails
                  className="group"
                  summary={
                    <summary className={cx("flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 px-4 py-2 [&::-webkit-details-marker]:hidden", DISCLOSURE_ROW_FEEDBACK)}>
                      <span className="flex min-w-0 flex-col">
                        <span className="break-words text-sm font-medium [overflow-wrap:anywhere]">{p.name}</span>
                        <span className="text-xs text-fg-muted">
                          {p.joinedAt ? `Joined ${formatLocalDateLabel(localDateString(new Date(p.joinedAt), clock.timeZone))}` : "Join date unknown"}
                          {" · "}
                          {p.dayPreference ? AVAILABILITY_PREFERENCE_LABEL[p.dayPreference] : "Days not stated"}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-sm font-medium">
                        Invite<span className="sr-only"> {p.name}</span>
                        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={cx("size-4", DISCLOSURE_CHEVRON)}><path d="m4 6 4 4 4-4" /></svg>
                      </span>
                    </summary>
                  }
                >
                  <div className="border-t border-line bg-surface-sunken">
                    {draft && (
                      <InviteComposer
                        entryId={p.entryId}
                        entryName={p.name}
                        draft={draft}
                        services={composerServices}
                        capabilities={blockedReason ? null : capabilities}
                        unavailableReason={blockedReason}
                        estimateCapacity={estimateCapacity}
                      />
                    )}
                  </div>
                </LazyDetails>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {rows.length > 0 && (
        <Panel title="Why others are not listed">
          <ul data-testid="opening-reasons" className="flex flex-col divide-y divide-line">
            {rows.map((r) => (
              <li key={r.key} className="flex items-baseline gap-2 py-2 text-sm first:pt-0 last:pb-0">
                <DataDot tone={r.tone} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">{r.label}: {people(r.people.length)}</span>
                  {r.help && <span className="text-fg-muted">{r.help}</span>}
                  {r.onWaitlist ? (
                    <span className="flex flex-wrap items-center gap-x-4">
                      {r.people.slice(0, NAMES_SHOWN).map((p) => (
                        <PendingLink key={p.entryId} href={invitedPersonHref(p.entryId)} prefetch={false} className="inline-flex min-h-11 min-w-0 items-center break-words underline [overflow-wrap:anywhere]">{p.name}</PendingLink>
                      ))}
                      {r.people.length > NAMES_SHOWN && (
                        <PendingLink href={invitedPersonHref()} prefetch={false} className="inline-flex min-h-11 items-center underline">{r.people.length - NAMES_SHOWN} more</PendingLink>
                      )}
                    </span>
                  ) : (
                    <span className="break-words text-fg-muted">{names(r.people, NAMES_SHOWN)}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="Returning clients">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="text-sm text-fg-muted">The waitlist is for new clients. Book a returning client from the calendar.</p>
          <CalendarDayLink opening={opening} />
        </div>
      </Panel>
    </>
  );
}
