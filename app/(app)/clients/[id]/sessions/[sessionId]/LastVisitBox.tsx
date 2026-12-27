"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useChartingView } from "@/components/charting-view-context";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { FromLastVisitBand } from "@/components/from-last-visit-band";
import { Icon } from "./icons";
import styles from "./workspace.module.css";

export function LastVisitBox({ note, unavailable = false, session, clientId, details }: {
  note: string | null;
  unavailable?: boolean;
  session: { id: string; startedAt: string } | null;
  clientId: string;
  details: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (useChartingView() !== "new") return note ? <FromLastVisitBand note={note} session={session} clientId={clientId} /> : null;
  if (!note && !details) return null;
  return (
    <section className={`${styles.lastVisit} border-blue-200 bg-blue-50 text-blue-950 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-100`} data-testid="last-visit">
      <h2>From last visit</h2>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" data-testid="last-visit-open">
        {session ? <><span className="sr-only">Show the visit on </span><FormattedDateTime iso={session.startedAt} format="date" /></> : "Previous settings"}
        <Icon name="history" />
      </button>
      <p className="whitespace-pre-wrap">{note ?? (unavailable ? "The note could not be loaded. Reload to try again." : "No note was left for today.")}</p>
      <ConfirmDialog
        open={open}
        title="Last visit"
        description="What was recorded then. Looking at it changes nothing here."
        cancelLabel="Close"
        onCancel={() => setOpen(false)}
      >
        <div className="mt-3 flex flex-col gap-2">
          {details}
          {session && (
            <Link href={`/clients/${encodeURIComponent(clientId)}/sessions/${encodeURIComponent(session.id)}`} data-testid="from-last-visit-link" className="inline-flex min-h-11 items-center self-start text-sm font-medium underline underline-offset-4">
              Open that visit
            </Link>
          )}
        </div>
      </ConfirmDialog>
    </section>
  );
}
