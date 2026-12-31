"use client";

import { useRef, useState } from "react";
import { useStarted } from "@/lib/forms/early-answers";
import { PendingLink } from "@/components/pending-link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { readOwnerSmsRenewals, type RenewalPage } from "./renewal-actions";

const labels = {
  needed: "Renewal needed",
  current: "Current",
  renewed: "Renewed",
  unavailable: "Unavailable",
};

type View = "closed" | "loading" | "failed" | { page: RenewalPage; cursors: string[] };

export function OwnerSmsRenewals({ studioId }: { studioId: string }) {
  const started = useStarted();
  const [view, setView] = useState<View>("closed");
  const latest = useRef(0);

  async function load(cursors: string[]) {
    const request = ++latest.current;
    setView("loading");
    const page = await readOwnerSmsRenewals(studioId, cursors.at(-1) ?? null).catch(() => null);
    if (request === latest.current) setView(page ? { page, cursors } : "failed");
  }

  const next = typeof view === "object" ? view.page.next : null;
  return (
    <Card as="section" aria-label="Client text agreements" className="text-sm">
      <h2 className="font-medium">Appointment text agreements</h2>
      <details inert={!started} data-testid="owner-sms-renewals" onToggle={(event) => {
        if (event.currentTarget.open) {
          void load([]);
        } else {
          latest.current++;
          setView("closed");
        }
      }}>
        <summary className={cx("min-h-11 cursor-pointer rounded py-3 underline underline-offset-4", FOCUS_RING)}>
          View agreements
        </summary>
        <p className="text-fg-muted">Clients who previously agreed to appointment texts. An agreement doesn’t guarantee delivery.</p>
        {view === "loading" && <p className="mt-3" role="status">Loading agreements…</p>}
        {view === "failed" && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p role="alert">We couldn’t load the agreements. Check your selected studio and try again.</p>
            <Button onClick={() => void load([])}>Try again</Button>
          </div>
        )}
        {typeof view === "object" && (
          <>
            {view.page.clients.length > 0 && (
              <p className="mt-1 text-fg-muted">Select a client to check whether you can request a renewal in Messages.</p>
            )}
            <p className="mt-3 text-fg-muted" role="status">
              {view.page.clients.length ? `Page ${view.cursors.length + 1}` : "No agreements to show."}
            </p>
            <ul className="divide-y divide-line">
              {view.page.clients.map((client) => (
                <li key={client.id} data-renewal-status={client.status} className="flex flex-wrap items-center justify-between gap-x-4 py-1">
                  <PendingLink href={`/clients/${client.id}?tab=messages#text-consent`} prefetch={false}
                    className={cx("inline-flex min-h-11 min-w-0 items-center rounded font-medium underline underline-offset-4 [overflow-wrap:anywhere]", FOCUS_RING)}>
                    {client.displayName}
                  </PendingLink>
                  <span className="text-fg-muted">
                    {labels[client.status]}
                    {client.status === "needed" && !client.hasEmail && " · No email on file"}
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap gap-3">
              {view.cursors.length > 0 && <Button onClick={() => void load(view.cursors.slice(0, -1))}>Previous page</Button>}
              {next && <Button onClick={() => void load([...view.cursors, next])}>Next page</Button>}
            </div>
          </>
        )}
      </details>
    </Card>
  );
}
