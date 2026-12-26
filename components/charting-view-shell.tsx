"use client";

import { displayArea } from "@/lib/sessions/display-area";
import { useContext, type ReactNode } from "react";
import { setChartingViewAction } from "@/app/(app)/charting-view-actions";
import { useChartingViewPreference } from "@/components/use-charting-view-preference";
import { ChartingViewContext } from "@/components/charting-view-context";
import { ChartingVisitDraftProvider, useVisitDraftSummary } from "@/components/charting-visit-draft";
import { ChartingVisitSaveProvider, VisitSaveControl } from "@/components/charting-visit-save";
import { StatusPill } from "@/components/ui/status-pill";
import type { ChartingView } from "@/lib/charting/view-preference";

export function ChartingViewShell({
  initialView,
  summary,
  children,
}: {
  initialView: ChartingView;
  summary: ReactNode;
  children: ReactNode;
}) {
  const state = useChartingViewPreference(initialView, setChartingViewAction);
  const isNew = state.view === "new";
  const withSummary = isNew && summary != null;
  return (
    <ChartingViewContext.Provider value={state}>
      <ChartingVisitDraftProvider>
      <ChartingVisitSaveProvider>
      <div
        data-testid="charting-view-root"
        data-charting-view={state.view}
        className={withSummary ? "lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-8" : undefined}
      >
        <div data-testid="charting-view-content" className="min-w-0">
          {children}
        </div>
        {withSummary ? (
          <aside
            data-testid="charting-view-summary"
            aria-label="This visit"
            className="mt-8 lg:sticky lg:top-4 lg:mt-0"
          >
            {summary}
          </aside>
        ) : null}
      </div>
      </ChartingVisitSaveProvider>
      </ChartingVisitDraftProvider>
    </ChartingViewContext.Provider>
  );
}

export function ChartingViewToggle() {
  const ctx = useContext(ChartingViewContext);
  if (ctx === null) return null;
  const on = ctx.view === "new";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        data-testid="charting-view-toggle"
        title={on ? "Switch to Classic view" : "Switch to New view"}
        onClick={() => ctx.setView(on ? "current" : "new")}
        className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-neutral-300 bg-surface px-3 text-sm font-medium text-neutral-800 hover:bg-neutral-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 dark:border-neutral-700 dark:text-neutral-100 dark:hover:bg-neutral-800 dark:focus-visible:outline-neutral-100"
      >
        <span
          aria-hidden="true"
          className={`relative inline-block h-5 w-9 rounded-full transition-colors ${on ? "bg-neutral-900 dark:bg-neutral-100" : "bg-neutral-300 dark:bg-neutral-600"}`}
        >
          <span
            className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform duration-(--hone-duration-press) motion-reduce:transition-none dark:bg-neutral-900 ${on ? "translate-x-4" : "translate-x-0"}`}
          />
        </span>
        New view
      </button>
      {ctx.notice ? (
        <p role="status" data-testid="charting-view-notice" className="text-xs text-neutral-600 dark:text-neutral-400">
          {ctx.notice}
        </p>
      ) : null}
    </div>
  );
}

export const VISIT_STEPS: ReadonlyArray<{ label: string; optional?: boolean }> = [
  { label: "Choose areas" },
  { label: "Enter settings" },
  { label: "Record response", optional: true },
  { label: "Visit documentation" },
  { label: "Session payment" },
];

export function visitSaveStatus(o: { attention: boolean; unsaved: boolean; savedCount: number }): "Needs attention" | "Not saved yet" | "Saved" {
  if (o.attention) return "Needs attention";
  if (o.unsaved || o.savedCount === 0) return "Not saved yet";
  return "Saved";
}

export function ChartingVisitSummary({
  clientName,
  kind,
  areas,
  count,
  nextVisitNoteRecorded,
  paymentStep = true,
}: {
  clientName: string;
  kind: "electrolysis" | "laser";
  areas: string[];
  count: number;
  nextVisitNoteRecorded: boolean;
  paymentStep?: boolean;
}) {
  const laser = kind === "laser";
  const draft = useVisitDraftSummary();
  const label = "text-xs text-fg-muted";
  const status = visitSaveStatus({ attention: draft.attention, unsaved: draft.unsaved, savedCount: count });
  return (
    <section className="rounded-xl border border-line bg-surface p-4 text-sm">
      <h2 className="text-base font-semibold">This visit</h2>
      <ol data-testid="visit-steps" className="mt-3 flex flex-col gap-1">
        {VISIT_STEPS.filter((st) => paymentStep || st.label !== "Session payment").map((st, i) => (
          <li key={st.label} className="flex items-baseline gap-2">
            <span aria-hidden="true" className="w-4 text-xs text-neutral-500">
              {i + 1}
            </span>
            <span>{st.label}</span>
            {st.optional ? <span className="text-xs text-neutral-500">Optional</span> : null}
          </li>
        ))}
      </ol>
      <dl className="mt-4 flex flex-col gap-2">
        <div>
          <dt className={label}>Client</dt>
          <dd>{clientName}</dd>
        </div>
        {!laser ? (
          <div>
            <dt className={label}>Machine</dt>
            <dd data-testid="visit-summary-machine">{draft.machine ?? "None selected"}</dd>
          </div>
        ) : null}
        {!laser ? (
          <div>
            <dt className={label}>Areas in draft</dt>
            <dd data-testid="visit-summary-draft-areas">{draft.draftAreas.length > 0 ? draft.draftAreas.map(displayArea).join(", ") : "None selected"}</dd>
          </div>
        ) : null}
        <div>
          <dt className={label}>{laser ? "Zones treated" : "Areas treated"}</dt>
          <dd>{areas.length > 0 ? areas.map(displayArea).join(", ") : "None saved yet"}</dd>
        </div>
        <div>
          <dt className={label}>{laser ? "Passes saved" : "Saved blocks"}</dt>
          <dd>{count}</dd>
        </div>
        {!laser ? (
          <div>
            <dt className={label}>Save status</dt>
            <dd data-testid="visit-summary-status">
              <StatusPill tone={status === "Saved" ? "success" : status === "Needs attention" ? "warning" : "neutral"} className="px-2.5! text-sm!">{status}</StatusPill>
            </dd>
          </div>
        ) : null}
        <div>
          <dt className={label}>Next-visit note</dt>
          <dd>{nextVisitNoteRecorded ? "Recorded" : "Not recorded"}</dd>
        </div>
      </dl>
      <VisitSaveControl />
    </section>
  );
}
