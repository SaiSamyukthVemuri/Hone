"use client";

import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { buttonClasses } from "@/components/ui/button";
import { UI_TRANSITION, cx } from "@/components/ui/control-base";
import { chooseOverviewAction } from "./choice-actions";

const PARTS = { tiles: "overview-tiles", day: "overview-day", more: "overview-more" } as const;

const OverviewContext = createContext({ shown: false, failed: false, toggle: () => {} });

export function Overview({ open, children }: { open: boolean; children: ReactNode }) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const [, startTransition] = useTransition();
  const shown = chosen ?? open;
  const toggle = () => {
    const next = !shown;
    setChosen(next);
    setFailed(false);
    startTransition(async () => {
      const saved = await chooseOverviewAction(next).then(() => true, () => false);
      if (saved || !next) return;
      setChosen(null);
      setFailed(true);
    });
  };
  return <OverviewContext value={{ shown, failed, toggle }}>{children}</OverviewContext>;
}

export function OverviewToggle() {
  const { shown, failed, toggle } = useContext(OverviewContext);
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-2">
      {failed && <p role="status" className="text-xs text-fg-muted">Could not open the overview just now. Try again.</p>}
      <button
        type="button"
        data-testid="overview-toggle"
        aria-expanded={shown}
        aria-controls={shown ? Object.values(PARTS).join(" ") : undefined}
        onClick={toggle}
        className={buttonClasses({ variant: "quiet", className: "gap-1.5 max-sm:px-0" })}
      >
        {shown ? "Hide overview" : "Show overview"}
        <svg aria-hidden="true" viewBox="0 0 16 16" className={cx("size-4 fill-none stroke-current stroke-2", UI_TRANSITION, shown && "rotate-180")}>
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
    </div>
  );
}

export function OverviewPart({ part, className, children }: { part: keyof typeof PARTS; className?: string; children: ReactNode }) {
  const { shown } = useContext(OverviewContext);
  return shown ? <div id={PARTS[part]} data-testid={PARTS[part]} className={className}>{children}</div> : null;
}
