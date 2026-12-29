"use client";

export function SelectedObservations({ chips }: { chips: readonly string[] }) {
  const has = chips.length > 0;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        Selected observations
      </span>
      <p
        data-testid="selected-observations"
        aria-live="polite"
        className={
          has
            ? "text-sm [overflow-wrap:anywhere] text-neutral-800 dark:text-neutral-200"
            : "text-sm italic text-neutral-400"
        }
      >
        {has ? chips.join(" · ") : "No observations selected"}
      </p>
    </div>
  );
}
