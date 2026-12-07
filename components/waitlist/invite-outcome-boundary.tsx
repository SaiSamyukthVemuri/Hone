"use client";

import { createContext, useActionState, useContext } from "react";
import { InvitePendingContext } from "./invite-pending-context";
export { useInviteOutcomePending } from "./invite-pending-context";
import { cx } from "@/components/ui/control-base";
import { COMPOSER_FIELD_NAMES } from "@/lib/waitlist/b4-invitation-draft";
import {
  invitationNoticeFor,
  type InvitationNotice,
  type InvitationOutcome,
} from "@/lib/waitlist/invite-to-book-contract";

/**
 * WHO OWNS THE SUBMISSION RESULT — and why it cannot be the composer.
 *
 * `inviteToBookAction` calls `revalidatePath` on a COMMITTED admission, which is
 * correct: the queue must show the truth immediately. The entry's status then
 * moves `waiting`/`claimed` -> `invited`, and the page mounts a composer only for
 * `INVITE_TO_BOOK_STATUSES` (`["waiting", "claimed"]`). So on exactly the
 * outcomes that carry a delivery disposition, the composer UNMOUNTS and any
 * state it owned goes with it.
 *
 * The first attempt at this feature put `useActionState` inside the composer. It
 * rendered correctly for `refused` and `indeterminate` — which do not revalidate
 * — and showed NOTHING for all three committed cases. That is the exact
 * inversion of the requirement: the delivery disposition only exists when the
 * admission committed.
 *
 * This boundary is mounted ABOVE every section, so it survives the row changing
 * status, the composer disappearing, and the row leaving the visible list
 * entirely.
 *
 * NOTHING IS PERSISTED. No store, cookie, localStorage or URL payload, and no
 * read-back to reconstruct a disposition. A fresh page load shows no notice,
 * because a fresh page load has not observed a send — inventing one would be the
 * "infer delivery after reload" failure this feature exists to avoid.
 */
export type SubmittedInvitation = {
  entryId: string;
  entryName: string;
  notice: InvitationNotice;
};

export type InviteOutcomeResult =
  | { outcome: InvitationOutcome }
  | { outcome: null; reason: "malformed_submission" | "admission_closed" | "admission_unreadable" };

export const OUTCOME_ENTRY_FIELD = COMPOSER_FIELD_NAMES.entryId;

type InviteOutcomeBinding = {
  action: (formData: FormData) => void;
  submitted: SubmittedInvitation | null;
};

const InviteOutcomeContext = createContext<InviteOutcomeBinding | null>(null);

export function useInviteOutcomeAction(): ((formData: FormData) => void) | null {
  return useContext(InviteOutcomeContext)?.action ?? null;
}

export function useInviteOutcomeFor(entryId: string): SubmittedInvitation | null {
  const submitted = useContext(InviteOutcomeContext)?.submitted ?? null;
  return submitted !== null && submitted.entryId === entryId ? submitted : null;
}

/**
 * The result, rendered.
 *
 * PURE AND EXPORTED so every outcome is provable by static rendering. A status
 * that only appeared after a live submission could not be tested at all.
 *
 * `role="status"` + `aria-live="polite"`: the practitioner's attention is on the
 * row they just acted on, and the queue has just changed underneath them. A
 * committed invitation whose email was REFUSED is exactly the case that must not
 * pass unannounced.
 */
export function InvitationOutcomeNotice({
  submitted,
}: {
  submitted: SubmittedInvitation | null;
}) {
  if (!submitted) return null;
  const { notice, entryName, entryId } = submitted;
  if (notice.needsConfirmation === true) return null;
  const tone =
    notice.tone === "success"
      ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
      : notice.tone === "warning"
        ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
        : "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200";
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="invite-outcome"
      data-tone={notice.tone}
      data-entry-id={entryId}
      data-invitation-exists={notice.invitationExists ? "true" : "false"}
      className={cx("rounded-md border px-3 py-2 text-sm", tone)}
    >
      <span className="font-medium">{entryName}: </span>
      {notice.message}
    </div>
  );
}

export function InviteOutcomeBoundary({
  action,
  entryNames,
  children,
}: {
  action: (formData: FormData) => Promise<InviteOutcomeResult>;
  entryNames: Readonly<Record<string, string>>;
  children: React.ReactNode;
}) {
  const [submitted, boundAction, pending] = useActionState<
    SubmittedInvitation | null,
    FormData
  >(
    async (_prev, formData) => {
      const entryId = String(formData.get(OUTCOME_ENTRY_FIELD) ?? "");
      const entryName = entryNames[entryId] ?? "This prospect";
      const result = await action(formData);
      return {
        entryId,
        entryName,
        notice: invitationNoticeFor(
          result.outcome,
          result.outcome === null ? result.reason : undefined,
        ),
      };
    },
    null,
  );

  return (
    <InviteOutcomeContext.Provider value={{ action: boundAction, submitted }}>
      <InvitePendingContext.Provider value={pending}>
        <div className="flex flex-col gap-3">
          <InvitationOutcomeNotice submitted={submitted} />
          {children}
        </div>
      </InvitePendingContext.Provider>
    </InviteOutcomeContext.Provider>
  );
}
