"use client";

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
}: {
  clientId: string;
  clientName: string;
}) {
  const [arming, setArming] = useState(false);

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
