import type { ReactNode } from "react";

import { FOCUS_RING, cx } from "./control-base";

export function Explain({ summary = "How is this calculated?", children }: { summary?: string; children: ReactNode }) {
  return (
    <details className="text-xs text-fg-muted">
      <summary className={cx("w-fit cursor-pointer select-none py-3.5 font-medium text-fg pointer-fine:py-1", FOCUS_RING)}>{summary}</summary>
      <div className="pt-1 leading-relaxed">{children}</div>
    </details>
  );
}
