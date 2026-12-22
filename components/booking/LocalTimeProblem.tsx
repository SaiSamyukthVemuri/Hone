"use client";

import { buttonClasses } from "@/components/ui/button";
import type { LocalTimeOption } from "@/lib/booking/local-time-policy";

export function LocalTimeProblem({
  problem,
  disabled,
  onPick,
}: {
  problem: { reason: "skipped" | "ambiguous"; error: string; options: LocalTimeOption[] };
  disabled?: boolean;
  onPick: (option: LocalTimeOption) => void;
}) {
  return (
    <div role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
      <p>{problem.error}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {problem.options.map((option) => (
          <button
            key={option.instant}
            type="button"
            disabled={disabled}
            onClick={() => onPick(option)}
            className={buttonClasses({ size: "sm" })}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
