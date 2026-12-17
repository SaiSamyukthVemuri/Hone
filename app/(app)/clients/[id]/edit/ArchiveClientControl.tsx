"use client";

import Link from "next/link";
import { useState } from "react";

import { PendingButton } from "@/components/pending-button";
import { Button } from "@/components/ui/button";
import {
  CONTROL_MIN_TOUCH,
  FOCUS_RING,
  LEAF_CONTROL_PRESS,
  cx,
} from "@/components/ui/control-base";
import { archiveClientAction } from "../actions";

export function ArchiveClientControl({
  clientId,
  clientName,
  upcomingAppointments = [],
  upcomingCheckFailed = false,
  blockedNotice = false,
  upcomingMore = false,
}: {
  clientId: string;
  clientName: string;
  upcomingAppointments?: ReadonlyArray<{ id: string; label: string }>;
  upcomingCheckFailed?: boolean;
  blockedNotice?: boolean;
  upcomingMore?: boolean;
}) {
  const [arming, setArming] = useState(false);

  if (upcomingCheckFailed) {
    return (
      <p role="status" data-testid="archive-upcoming-unavailable" className="text-sm text-amber-900 dark:text-amber-100">
        Couldn’t check {clientName}’s upcoming appointments, so archiving is unavailable. Reload to try again.
      </p>
    );
  }

  if (upcomingAppointments.length > 0) {
    const one = upcomingAppointments.length === 1;
    return (
      <div
        data-testid="archive-blocked-upcoming"
        role="status"
        className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/20 dark:text-amber-100"
      >
        <p className="min-w-0 [overflow-wrap:anywhere] font-medium">
          {blockedNotice ? "Nothing was archived. " : ""}
          {clientName} has {upcomingMore
            ? `more than ${upcomingAppointments.length} upcoming appointments`
            : one ? "an upcoming appointment" : `${upcomingAppointments.length} upcoming appointments`}.
        </p>
        <p className="text-xs text-amber-900/80 dark:text-amber-100/80">
          Cancel {one && !upcomingMore ? "it" : "them"} or let {one && !upcomingMore ? "it" : "them"} pass before archiving. Reminders still go out until then.
        </p>
        {upcomingMore && (
          <p className="text-xs text-amber-900/80 dark:text-amber-100/80">The next {upcomingAppointments.length} are listed.</p>
        )}
        <ul className="flex flex-col gap-1">
          {upcomingAppointments.map((a) => (
            <li key={a.id}>
              <Link
                href={`/calendar/${a.id}`}
                className={cx(FOCUS_RING, "rounded-sm font-medium underline underline-offset-2 hover:text-amber-700 dark:hover:text-amber-300")}
              >
                {a.label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (!arming) {
    return (
      <button
        type="button"
        onClick={() => setArming(true)}
        className={cx(
          CONTROL_MIN_TOUCH,
          FOCUS_RING,
          LEAF_CONTROL_PRESS,
          "rounded-md border border-red-300 px-3 text-sm font-medium text-red-700",
          "hover:bg-red-50 active:bg-red-100",
          "dark:border-red-700/60 dark:text-red-300 dark:hover:bg-red-950/30 dark:active:bg-red-900/40",
        )}
      >
        Archive client
      </button>
    );
  }

  return (
    <form
      action={archiveClientAction}
      className="flex flex-col gap-3 rounded-md border border-red-300 bg-red-50 p-4 dark:border-red-700/60 dark:bg-red-950/20"
    >
      <input type="hidden" name="client_id" value={clientId} />
      <p className="min-w-0 [overflow-wrap:anywhere] text-sm font-medium text-red-900 dark:text-red-100">
        Archive {clientName}?
      </p>
      <p className="text-xs text-red-900/80 dark:text-red-100/80">
        This hides the client from active lists. Historical records
        may remain (past appointments, sessions, intake, audit). You
        can unarchive later from this page.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <PendingButton variant="danger" busyLabel="Archiving…">
          Archive client
        </PendingButton>
        <Button type="button" variant="secondary" onClick={() => setArming(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
