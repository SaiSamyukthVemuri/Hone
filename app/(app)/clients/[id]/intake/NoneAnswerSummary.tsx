"use client";

import { useState } from "react";

export function NoneAnswerSummary({
  noneLabel,
  options,
}: {
  noneLabel: string;
  options: ReadonlyArray<string>;
}) {
  const [expanded, setExpanded] = useState(false);
  const total = options.length;
  const shouldTruncate = total > 5 && !expanded;
  const visible = shouldTruncate ? options.slice(0, 5) : options;
  const hiddenCount = total - visible.length;

  return (
    <span>
      <span className="font-medium">{noneLabel}</span>
      {total > 0 && (
        <span className="block text-xs text-neutral-500">
          out of: {visible.join(", ")}
          {hiddenCount > 0 && (
            <>
              {", "}
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-700 dark:decoration-neutral-700 dark:hover:decoration-neutral-300"
              >
                +{hiddenCount} more
              </button>
            </>
          )}
          {expanded && total > 5 && (
            <>
              {" · "}
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-700 dark:decoration-neutral-700 dark:hover:decoration-neutral-300"
              >
                Show less
              </button>
            </>
          )}
        </span>
      )}
    </span>
  );
}
