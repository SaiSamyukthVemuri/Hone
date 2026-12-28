"use client";

import type { ReactNode, RefObject } from "react";

export function PanelScroller({ testId, box, placing = false, className, children }: {
  testId: string;
  box?: RefObject<HTMLDivElement | null>;
  placing?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className="relative min-w-0 panel:flex panel:min-h-0 panel:flex-1 panel:flex-col">
      <div ref={box} data-testid={testId} data-placing={placing ? "" : undefined} suppressHydrationWarning={placing} className="panel-scroll min-w-0 panel:min-h-0 panel:flex-1">
        <div className={className}>{children}</div>
      </div>
    </div>
  );
}
