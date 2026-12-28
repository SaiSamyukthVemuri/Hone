"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { ChartingView } from "@/lib/charting/view-preference";

export type ChartingViewValue = { view: ChartingView; setView: (v: ChartingView) => void; notice: string | null };

export const ChartingViewContext = createContext<ChartingViewValue | null>(null);

export function useChartingView(): ChartingView {
  return useContext(ChartingViewContext)?.view ?? "current";
}

export function NewViewStep({ n, title, optional = false }: { n: number; title: string; optional?: boolean }) {
  return (
    <h3
      data-testid={`new-view-step-${n}`}
      className="flex items-center gap-2 text-base font-semibold"
    >
      <span
        aria-hidden="true"
        className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-neutral-900 text-xs font-semibold text-white dark:bg-neutral-100 dark:text-neutral-900"
      >
        {n}
      </span>
      {title}
      {optional ? <span className="text-xs font-normal text-neutral-500">Optional</span> : null}
    </h3>
  );
}

export function NewViewOnlyStep({ n, title }: { n: number; title: string }) {
  return useChartingView() === "new" ? <NewViewStep n={n} title={title} /> : null;
}

export function ClassicViewOnly({ children }: { children: ReactNode }) {
  return useChartingView() === "new" ? null : <>{children}</>;
}

export function ChartingViewProvider({ value, children }: { value: ChartingViewValue; children: ReactNode }) {
  return <ChartingViewContext.Provider value={value}>{children}</ChartingViewContext.Provider>;
}

export function NewViewHint({ testId, children }: { testId: string; children: ReactNode }) {
  if (useChartingView() !== "new") return null;
  return (
    <p data-testid={testId} className="text-sm text-neutral-600 dark:text-neutral-400">
      {children}
    </p>
  );
}
