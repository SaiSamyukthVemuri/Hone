"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { PendingButton } from "@/components/pending-button";
import { Button } from "@/components/ui/button";
import {
  CONTROL_MIN_TOUCH,
  FOCUS_RING,
  LEAF_CONTROL_PRESS,
  cx,
} from "@/components/ui/control-base";
import { archiveBlockedMessage } from "@/lib/clients/archive-guard";
import type { ActionResult } from "@/lib/actions/action-result";
import { archiveClientAction } from "../actions";

export function ArchiveClientControl({
  clientId,
  clientName,
  upcoming,
}: {
  clientId: string;
  clientName: string;
  upcoming: { count: number; next: Array<{ id: string; label: string }> } | null;
}) {
  const [arming, setArming] = useState(false);
  const [result, submit] = useActionState(
    (_previous: ActionResult | null, formData: FormData) => archiveClientAction(formData),
    null,
  );

  if (!upcoming) {
    return (
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        Could not check this client’s upcoming appointments, so archiving is not available right now. Reload the page to try again.
      </p>
    );
  }

  if (upcoming.count > 0) {
    return (
      <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/20 dark:text-amber-100">
        <p className="font-medium">{archiveBlockedMessage(upcoming.count)}</p>
        {upcoming.count > upcoming.next.length && <p className="text-xs">The next {upcoming.next.length} are listed.</p>}
        <ul className="flex flex-col">
          {upcoming.next.map((visit) => (
            <li key={visit.id}>
              <Link href={`/calendar/${visit.id}`} className={cx(CONTROL_MIN_TOUCH, FOCUS_RING, "rounded-sm font-medium underline underline-offset-2")}>
                {visit.label}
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
      action={submit}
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
      {result && !result.ok && <p role="alert" className="text-sm text-danger-solid">{result.error}</p>}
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
