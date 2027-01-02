"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { UI_TRANSITION, cx } from "@/components/ui/control-base";
import { Skeleton } from "@/components/ui/skeleton";
import type { SnapshotAmount, SnapshotView } from "@/lib/finance/practice-snapshot-view";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

type Failure = "unavailable" | "studio_switched" | "forbidden";
type Shown = { view: SnapshotView | null; failure: Failure | null; loading: boolean };

const FAILURES: Record<Failure, string> = {
  unavailable: "The figures did not load.",
  studio_switched: "You switched studio in another tab. Reload this page.",
  forbidden: "Only the studio owner can see these figures.",
};

async function loadSnapshot(studioId: string, back: number, signal: AbortSignal): Promise<SnapshotView | Failure> {
  const query = new URLSearchParams({ back: String(back), [PAGE_STUDIO_PARAM]: studioId });
  const res = await fetch(`/financials/overview/snapshot?${query}`, { cache: "no-store", credentials: "same-origin", redirect: "manual", signal });
  if (res.status === 409) return "studio_switched";
  if (res.status === 401 || res.status === 403 || res.type === "opaqueredirect") return "forbidden";
  return res.ok ? ((await res.json()) as SnapshotView) : "unavailable";
}

// Security: it asks for the figures after it is on screen, so no page carries them.
export function SnapshotFigures({ studioId }: { studioId: string }) {
  const [asked, setAsked] = useState({ back: 0, attempt: 0 });
  const [{ view, failure, loading }, setShown] = useState<Shown>({ view: null, failure: null, loading: true });

  useEffect(() => {
    const request = new AbortController();
    setShown((now) => ({ ...now, failure: null, loading: true }));
    loadSnapshot(studioId, asked.back, request.signal)
      .catch((): Failure => "unavailable")
      .then((answer) => {
        if (request.signal.aborted) return;
        setShown(typeof answer === "string" ? { view: null, failure: answer, loading: false } : { view: answer, failure: null, loading: false });
      });
    return () => request.abort();
  }, [studioId, asked]);

  const go = (back: number) => setAsked({ back, attempt: 0 });
  return (
    <section aria-labelledby="snapshot-title" data-testid="snapshot-figures" className="flex flex-col gap-1 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id="snapshot-title" className="flex items-baseline gap-2 font-medium">
          Practice snapshot
          {view?.currency && <span className="text-xs font-normal text-fg-muted">{view.currency}</span>}
        </h2>
        <div role="group" aria-label="Period" className="-mr-2 flex items-center">
          <Step label="Earlier" path="m10 4-4 4 4 4" disabled={view?.back === asked.back && !view.olderAllowed} onClick={() => go(asked.back + 1)} />
          <Step label="Later" path="m6 4 4 4-4 4" disabled={asked.back === 0} onClick={() => go(asked.back - 1)} />
        </div>
      </div>
      <p role="status" className="sr-only">{loading ? "Loading the figures" : view ? `Showing ${view.periods.map((p) => `${p.label}, ${p.dates}`).join("; ")}` : ""}</p>
      {failure ? (
        <div role="alert" className="flex min-h-36 flex-col items-start gap-2 py-2">
          <p>{FAILURES[failure]}</p>
          {failure === "unavailable" && <Button type="button" size="sm" onClick={() => setAsked({ back: asked.back, attempt: asked.attempt + 1 })}>Try again</Button>}
        </div>
      ) : (
        <Figures view={view} loading={loading} />
      )}
      <div className="relative">
        {asked.back > 0 && <div className="absolute -right-2 top-0"><Button type="button" variant="quiet" size="sm" onClick={() => go(0)}>Back to today</Button></div>}
        <details className="text-xs text-fg-muted">
          <summary className="flex min-h-11 w-fit cursor-pointer items-center underline-offset-4 hover:underline">How these are counted</summary>
          <div className="flex max-w-prose flex-col gap-1.5 pb-1">
            <p>Booked value is the price of confirmed and finished visits. Cancelled visits and no-shows are left out.</p>
            <p>Net collected is gross collected less refunds: the money received for the visits of those days, with tax and fees, minus what was returned. It counts on the day of the visit, not the day it was paid.</p>
            <p>Analytics lists part refunds beside its collected figure, so it can show more.</p>
          </div>
        </details>
      </div>
    </section>
  );
}

const PENDING_ROWS = ["Today", "This week", "This month"];

function Figures({ view, loading }: { view: SnapshotView | null; loading: boolean }) {
  return (
    <table aria-busy={loading} className={cx("w-full table-fixed border-collapse", UI_TRANSITION, loading && view && "opacity-50")}>
      <thead>
        <tr className="text-xs text-fg-muted">
          <th scope="col" className="w-[42%] pb-1 text-left font-normal"><span className="sr-only">Period</span></th>
          <th scope="col" className="pb-1 text-right font-normal">Booked value</th>
          <th scope="col" className="pb-1 text-right font-normal">Net collected</th>
        </tr>
      </thead>
      <tbody>
        {view
          ? view.periods.map((p) => (
              <tr key={p.key} className="border-t border-line align-top">
                <th scope="row" className="py-2 pr-1 text-left font-normal">{p.label}<span className="block text-xs text-fg-muted">{p.dates}</span></th>
                <Amount of={p.booked} />
                <Amount of={p.collected} />
              </tr>
            ))
          : PENDING_ROWS.map((label) => (
              <tr key={label} className="border-t border-line align-top">
                <th scope="row" className="py-2 pr-1 text-left font-normal">{label}<Skeleton className="my-0.5 h-3 w-24 max-w-full" /></th>
                <td className="py-2 pl-2"><Skeleton className="ml-auto h-5 w-16" /></td>
                <td className="py-2 pl-2"><Skeleton className="ml-auto h-5 w-16" /></td>
              </tr>
            ))}
      </tbody>
    </table>
  );
}

function Amount({ of: { amount, notes } }: { of: SnapshotAmount }) {
  return (
    <td className="py-2 pl-2 text-right">
      {amount !== null && <span className="text-base/5 tabular-nums [overflow-wrap:anywhere]">{amount}</span>}
      {notes.map((note) => <span key={note} className="block text-xs text-fg-muted">{note}</span>)}
    </td>
  );
}

function Step({ label, path, disabled, onClick }: { label: string; path: string; disabled: boolean; onClick: () => void }) {
  return (
    <Button type="button" variant="quiet" size="sm" aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 fill-none stroke-current stroke-2"><path d={path} /></svg>
    </Button>
  );
}
