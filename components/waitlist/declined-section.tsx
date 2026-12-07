import { WAITLIST_PATH, WAITLIST_RELEASED_PATH } from "@/lib/waitlist/paths";
import Link from "next/link";
import { ReplyContactDetails } from "@/components/waitlist/reply-contact";
import type { ReplyContact } from "@/lib/waitlist/reply-contact-pure";
import {
  answerStateText,
  answersFor,
  DECLINE_OUTCOME_NOTE,
  declinedAtLabel,
  declinedPageHref,
  DECLINED_SHOW_MAX,
  type DeclinedPageWindow,
  type DeclinedPerson,
} from "@/lib/waitlist/decline-visibility";
import type { FollowUpList } from "@/lib/waitlist/followups-owner";
import { OWNER_ANSWER_LABELS } from "@/components/waitlist/decline-follow-up-section";

export function DeclinedSection({
  people,
  total,
  timeZone,
  answersOn,
  followUps,
  scopedFollowUps,
  contacts,
  entryFactsUnreadable,
  linkableStatuses,
  entryPages,
  pageWindow,
  backHref,
}: {
  people: readonly DeclinedPerson[];
  /** Null when the decline records could not be read: the section says so, never "nobody declined". */
  total: number | null;
  timeZone: string;
  answersOn: boolean;
  followUps: FollowUpList | null;
  scopedFollowUps?: ReadonlyMap<string, FollowUpList>;
  contacts: ReadonlyMap<string, ReplyContact> | null;
  entryFactsUnreadable: boolean;
  linkableStatuses: ReadonlySet<string>;
  entryPages: ReadonlyMap<string, number> | null;
  pageWindow: DeclinedPageWindow;
  backHref: string;
}) {
  const shown = people.slice(0, DECLINED_SHOW_MAX);
  return (
    <section aria-labelledby="declined-people-heading" data-testid="declined-people" className="flex flex-col gap-3">
      <p className="text-sm">
        <Link href={backHref} className="underline" data-testid="declined-back">
          Back to the waitlist
        </Link>
      </p>
      <h2 id="declined-people-heading" tabIndex={-1} className="text-xl font-medium outline-none">
        People who declined {total === null ? null : <span className="tabular-nums">({total})</span>}
      </h2>
      <p className="text-sm text-neutral-500" data-testid="declined-outcome-note">
        {DECLINE_OUTCOME_NOTE}{" "}
        <Link href={WAITLIST_RELEASED_PATH} className="underline">
          Released and expired history
        </Link>
      </p>
      {total === null ? (
        <p role="status" className="text-sm" data-testid="declined-unknown">
          We couldn’t load the people who declined just now. Reload to try again.
        </p>
      ) : total === 0 ? (
        <p className="text-sm text-neutral-600" data-testid="declined-none">
          Nobody has declined the times offered.
        </p>
      ) : (
        <>
          {entryFactsUnreadable ? (
            <p role="status" className="text-sm" data-testid="declined-names-unreadable">
              We couldn’t load their names just now, so each row shows the decline only.
            </p>
          ) : null}
          {answersOn && followUps?.kind === "ok" && followUps.capped === true ? (
            <p className="text-xs text-neutral-600">Some answers may not be shown: the response list is capped.</p>
          ) : null}
          {total > DECLINED_SHOW_MAX ? (
            <p className="text-sm text-neutral-600" data-testid="declined-showing">
              Showing {pageWindow.from + 1}–{pageWindow.to} of {total}, newest first. Page {pageWindow.page} of {pageWindow.pageCount}.
            </p>
          ) : null}
          <ul className="flex flex-col gap-3" data-testid="declined-list">
            {shown.map((p) => {
              const a = answersFor(p.invitationId, answersOn, followUps, scopedFollowUps);
              const inQueue = p.entryStatus !== null && linkableStatuses.has(p.entryStatus);
              const entryPage = entryPages?.get(p.entryId);
              const canLink = inQueue && typeof entryPage === "number";
              return (
                <li key={p.invitationId} data-entry-id={p.entryId} data-testid="declined-row" className="rounded-lg border border-line bg-surface p-4 text-sm">
                  <p className="font-medium" data-testid="declined-name">{p.name || "A person on the waitlist"}</p>
                  <p className="text-neutral-600" data-testid="declined-at">Declined {declinedAtLabel(p.declinedAt, timeZone)}</p>
                  {a.kind === "answers" ? (
                    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1" data-testid="declined-answers">
                      <dt className="text-neutral-600">{OWNER_ANSWER_LABELS.why}</dt>
                      <dd className="whitespace-pre-wrap break-words">{a.why}</dd>
                      <dt className="text-neutral-600">{OWNER_ANSWER_LABELS.better}</dt>
                      <dd className="whitespace-pre-wrap break-words">{a.better}</dd>
                    </dl>
                  ) : (
                    <p className="mt-1 text-neutral-600" data-testid="declined-answers-state" data-state={a.kind}>
                      {answerStateText(a)}
                    </p>
                  )}
                  <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                    {canLink ? (
                      <>
                        <Link
                          href={`${WAITLIST_PATH}?section=${p.entryStatus}${entryPage > 1 ? `&page=${entryPage}` : ""}#entry-${p.entryId}`}
                          className="underline"
                          data-testid="declined-entry-link"
                        >
                          Open their waitlist entry
                        </Link>
                      </>
                    ) : (
                      <span className="text-neutral-600" data-testid="declined-entry-state">
                        {p.entryStatus === null
                          ? "Their entry could not be read."
                          : !inQueue
                            ? "Their entry is no longer on the waitlist."
                            : "Their entry is on the waitlist, but its page could not be worked out just now. Find them in the waitlist above."}
                      </span>
                    )}
                  </p>
                  <details className="mt-2" data-testid="declined-contact">
                    <summary className="cursor-pointer underline">Contact details</summary>
                    <ReplyContactDetails entryId={p.entryId} contact={contacts?.get(p.entryId) ?? null} showEntryLink={false} />
                  </details>
                </li>
              );
            })}
          </ul>
          {pageWindow.pageCount > 1 ? (
            <nav aria-label="Pages of people who declined" className="flex flex-wrap items-center gap-3 text-sm" data-testid="declined-pages">
              {pageWindow.page > 1 ? (
                <Link href={declinedPageHref(backHref, pageWindow.page - 1)} rel="prev" className="underline" data-testid="declined-prev">
                  Previous page
                </Link>
              ) : null}
              {pageWindow.page < pageWindow.pageCount ? (
                <Link href={declinedPageHref(backHref, pageWindow.page + 1)} rel="next" className="underline" data-testid="declined-next">
                  Next page
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </section>
  );
}
