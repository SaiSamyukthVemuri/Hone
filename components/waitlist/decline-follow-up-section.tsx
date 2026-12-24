import Link from "next/link";
import type { FollowUpRow } from "@/lib/waitlist/followups-owner";
import type { LinkableList } from "@/lib/waitlist/followup-linkable";
import { bellStatusLine, DECLINE_CARD_SAVED, emailStatusLine, emptyOutboxCounts, type OutboxCounts } from "@/lib/waitlist/decline-status-lines";
import { NO_TIMES_WORK_LABELS } from "@/lib/waitlist/decline-responses";
import { buttonClasses } from "@/components/ui/button";
import {
  eraseAnswersAction,
  keepWithdrawalAction,
  linkAppointmentAction,
  markHandledAction,
} from "@/app/(app)/settings/waitlist/follow-up-actions";
import { FOLLOW_UP_ANCHOR_PREFIX } from "@/lib/waitlist/follow-up-anchor";
import type { FollowUpNotice } from "@/lib/waitlist/follow-up-notice";
import type { ReplyContact } from "@/lib/waitlist/reply-contact-pure";
import { ReplyContactDetails } from "@/components/waitlist/reply-contact";
import { PendingButton } from "@/components/pending-button";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";

export const LINKABLE_MORE_COPY = "Showing the 10 most recently booked appointments";

export const FOLLOWUP_CAPPED_COPY = "Showing the first 500 responses. More are waiting; contact support to see the rest.";

const NOTICE_COPY: Record<FollowUpNotice, string> = {
  done: "Done.",
  already: "Already done.",
  refused: "That could not be done. Check the response and try again.",
  failed: "That did not go through. Nothing was changed, so please try again.",
};

function eraseDate(iso: string | null, timeZone: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric" }).format(d);
  } catch {
    return null;
  }
}

export const OWNER_ANSWER_LABELS = { why: "Why these times don't work", better: "Preferred availability" } as const;

const PRIMARY = buttonClasses({ variant: "primary", size: "md" });

const BUTTON = buttonClasses();

const STATE: Record<FollowUpRow["status"], { tone: StatusTone; label: string }> = {
  open: { tone: "warning", label: "Open" },
  handled: { tone: "neutral", label: "Handled" },
  kept: { tone: "neutral", label: "Kept" },
  booked: { tone: "success", label: "Booked" },
  removed: { tone: "neutral", label: "Removed" },
};

export const ERASE_CONFIRM_COPY =
  "Erase all of this person's answers now, including those on their other responses, earlier or later? This cannot be undone. The responses themselves stay, so you can still follow up. Copies you have already downloaded are not affected.";

function EraseControl({ id }: { id: string }) {
  return (
    <details data-testid="erase-control">
      <summary className={`${BUTTON} cursor-pointer list-none select-none`}>Erase all of this person&apos;s answers…</summary>
      <form action={eraseAnswersAction} className="mt-2 flex flex-col gap-2">
        <Hidden id={id} />
        <p className="break-words text-fg-muted">{ERASE_CONFIRM_COPY}</p>
        <PendingButton variant="danger" busyLabel="Erasing…">
          Yes, erase all of this person&apos;s answers
        </PendingButton>
      </form>
    </details>
  );
}

function MoreActions({ id, name }: { id: string; name: string }) {
  return (
    <details data-testid="more-actions" className="relative shrink-0">
      <summary aria-label={`More actions for ${name}: erase answers`} className={`${BUTTON} cursor-pointer list-none select-none`}>
        More actions
      </summary>
      <div className="absolute right-0 z-10 mt-1 w-72 max-w-[calc(100vw-4rem)] rounded-xl border border-line bg-surface p-2 shadow-lg">
        <EraseControl id={id} />
      </div>
    </details>
  );
}

function Hidden({ id }: { id: string }) {
  return <input type="hidden" name="followupId" value={id} />;
}

export function DeclineFollowUpSection({
  rows,
  timeZone,
  emailEnabled,
  outbox,
  linkable,
  notice,
  justSaved = false,
  capped = false,
  contacts = null,
  renderedEntryIds = null,
}: {
  rows: FollowUpRow[];
  timeZone: string;
  emailEnabled: boolean;
  outbox: Map<string, OutboxCounts> | null;
  linkable: Map<string, LinkableList>;
  notice: FollowUpNotice | null;
  justSaved?: boolean;
  capped?: boolean;
  contacts?: ReadonlyMap<string, ReplyContact> | null;
  renderedEntryIds?: ReadonlySet<string> | null;
}) {
  const open = rows.filter((r) => r.status === "open");
  return (
    <section
      id="follow-up"
      aria-labelledby="follow-up-heading"
      data-testid="decline-follow-up"
      className="scroll-mt-[calc(var(--settings-top,4.5rem)+4rem)] rounded-xl border border-line bg-surface p-4 text-sm min-[700px]:scroll-mt-[calc(var(--settings-top,4.5rem)+1rem)]"
    >
      <h2 id="follow-up-heading" className="font-semibold">
        {`Waitlist responses (${open.length}${capped ? "+" : ""})`}
      </h2>
      {capped ? (
        <p className="mt-1" role="status" data-testid="follow-up-capped">
          {FOLLOWUP_CAPPED_COPY}
        </p>
      ) : null}
      {justSaved ? (
        <p className="mt-1" role="status">
          {DECLINE_CARD_SAVED}
        </p>
      ) : null}
      {notice ? (
        <p className={`mt-1 font-medium ${notice === "done" || notice === "already" ? "text-success-fg" : "text-danger-fg"}`} role="status" data-testid="follow-up-notice">
          {notice === "done" ? <SuccessCheck className="mr-1 align-text-bottom" /> : null}
          {NOTICE_COPY[notice]}
        </p>
      ) : null}
      {rows.length === 0 ? <p className="mt-1">No responses need follow-up.</p> : null}
      {(() => {
        const openRows = rows.filter((r) => r.status === "open");
        const closedRows = rows.filter((r) => r.status !== "open");
        const renderRow = (r: FollowUpRow) => {
          const erased = r.answersErasedAt !== null;
          const hasAnswers = r.whyNotWork !== null || r.betterTimes !== null;
          const when = eraseDate(r.eraseBy, timeZone);
          const counts = outbox ? ((r.invitationId ? outbox.get(r.invitationId) : undefined) ?? emptyOutboxCounts()) : null;
          const emailLine = r.kind === "decline" ? emailStatusLine(emailEnabled, counts) : null;
          return (
            <li key={r.followupId} id={`${FOLLOW_UP_ANCHOR_PREFIX}${r.followupId}`} className="scroll-mt-20 border-t border-line pt-4 first:border-t-0 first:pt-0" data-status={r.status} data-kind={r.kind}>
              <div className="flex items-start justify-between gap-2" data-testid="response-header">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
                  <p className={`min-w-0 break-words font-medium ${!erased && hasAnswers ? "flex min-h-[44px] items-center" : ""}`}>{r.clientName || "A person on the waitlist"}</p>
                  <StatusPill tone={STATE[r.status].tone}>{STATE[r.status].label}</StatusPill>
                </div>
                {!erased && hasAnswers ? <MoreActions id={r.followupId} name={r.clientName || "this person"} /> : null}
              </div>
              <ReplyContactDetails entryId={r.entryId} contact={contacts?.get(r.entryId) ?? null} showEntryLink={r.status !== "removed" && renderedEntryIds?.has(r.entryId) === true} />
              {r.kind === "withdrawal" ? <p className="mt-2">{NO_TIMES_WORK_LABELS.noLongerNeed}.</p> : null}
              {erased ? (
                <p className="mt-1 text-fg-muted" data-testid="answers-erased">
                  {eraseDate(r.answersErasedAt, timeZone) ? `Answers removed from view on ${eraseDate(r.answersErasedAt, timeZone)}.` : "Their answers have been removed from view."}
                </p>
              ) : hasAnswers ? (
                <dl className="mt-1" data-testid="response-answers">
                  <dt className="text-fg-muted">{OWNER_ANSWER_LABELS.why}</dt>
                  <dd className="whitespace-pre-wrap break-words">{r.whyNotWork}</dd>
                  <dt className="mt-1 text-fg-muted">{OWNER_ANSWER_LABELS.better}</dt>
                  <dd className="whitespace-pre-wrap break-words">{r.betterTimes}</dd>
                </dl>
              ) : null}
              <details data-testid="response-details" className="mt-2">
                <summary className={`${BUTTON} cursor-pointer list-none select-none`}>Details</summary>
                <div className="mt-2 flex flex-col gap-1 text-fg-muted">
                  {!erased && hasAnswers ? (
                    <p data-testid="erase-by">
                      {when ? `Answers will be removed from view on ${when}.` : "Erase date unavailable. You can erase these answers now, or contact support."}
                    </p>
                  ) : null}
                  <p>{bellStatusLine()}</p>
                  {r.kind === "decline" ? <p>{emailLine}</p> : null}
                </div>
              </details>
              {r.status === "open" ? (
                <div className="mt-3 flex flex-col gap-2" data-testid="response-actions">
                  {linkable.get(r.followupId)?.more ? (
                    <p className="text-fg-muted" data-testid="linkable-more">
                      {LINKABLE_MORE_COPY}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Link href="/calendar" className={PRIMARY}>
                      Book now
                    </Link>
                    {r.kind === "decline" ? (
                      <form action={markHandledAction}>
                        <Hidden id={r.followupId} />
                        <PendingButton variant="secondary">Mark handled</PendingButton>
                      </form>
                    ) : (
                      <form action={keepWithdrawalAction}>
                        <Hidden id={r.followupId} />
                        <PendingButton variant="secondary">Keep on the waitlist</PendingButton>
                      </form>
                    )}
                  </div>
                  {(linkable.get(r.followupId)?.items ?? []).map((a) => (
                    <form key={a.id} action={linkAppointmentAction}>
                      <Hidden id={r.followupId} />
                      <input type="hidden" name="appointmentId" value={a.id} />
                      <PendingButton variant="secondary" className="max-w-full text-left">
                        Link booking: {a.label}
                      </PendingButton>
                    </form>
                  ))}
                  <p className="text-fg-muted">
                    Book now opens the calendar. After you book, the appointment appears here to link, which also covers someone who booked elsewhere.
                  </p>
                  {r.kind === "decline" ? (
                    <p className="text-fg-muted" data-testid="handled-meaning">
                      {HANDLED_MEANING}
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="mt-2 text-fg-muted">{STATUS_COPY[r.status]}</p>
              )}
            </li>
          );
        };
        return (
          <>
            {openRows.length > 0 ? <ul className="mt-2 flex flex-col gap-4">{openRows.map(renderRow)}</ul> : rows.length > 0 ? <p className="mt-1">No open responses.</p> : null}
            {closedRows.length > 0 ? (
              <details data-testid="closed-responses" className="mt-3">
                <summary className={`${BUTTON} cursor-pointer list-none select-none`}>{`Closed (${closedRows.length})`}</summary>
                <ul className="mt-2 flex flex-col gap-4">{closedRows.map(renderRow)}</ul>
              </details>
            ) : null}
          </>
        );
      })()}
    </section>
  );
}

export const HANDLED_MEANING =
  "Mark handled closes this response only. It does not record a booking or remove them from the waiting list. If you booked them yourself, link that booking first.";

const STATUS_COPY: Record<Exclude<FollowUpRow["status"], "open">, string> = {
  handled: "Handled. This closed the response only; it did not change their place on the waiting list.",
  kept: "Kept on the waitlist.",
  booked: "Booked and linked.",
  removed: "Removed from the waitlist.",
};
