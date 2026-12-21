"use client";

import { useChartingView } from "@/components/charting-view-context";
import { SectionLabel } from "@/components/ui/section-label";

export function LastTreatmentWatch({ watchLines, plan, showCautionsIn }: {
  watchLines: readonly string[];
  plan?: string | null;
  showCautionsIn: ReturnType<typeof useChartingView>;
}) {
  const view = useChartingView();
  const cautions = view === showCautionsIn ? watchLines : [];
  if (cautions.length === 0 && !plan) return null;

  return (
    <div
      data-testid={cautions.length > 0 ? "previous-treatment-cautions" : undefined}
      className="rounded-md border border-blue-200 bg-blue-50 px-4 py-3 dark:border-blue-900 dark:bg-blue-950/40"
    >
      <SectionLabel as="h3" tone="inherit" className="text-blue-800 dark:text-blue-300">
        Watch today
      </SectionLabel>
      <div className="mt-1.5 flex flex-col gap-1 text-sm text-blue-950 dark:text-blue-100">
        {cautions.map((line) => (
          <p key={line} className="break-words">
            <span className="font-medium">Watch:</span> {line}
          </p>
        ))}
        {plan && (
          <p className="whitespace-pre-wrap break-words">
            <span className="font-medium">Plan:</span> {plan}
          </p>
        )}
      </div>
    </div>
  );
}
