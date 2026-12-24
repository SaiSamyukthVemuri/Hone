"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { UI_TRANSITION, cx } from "@/components/ui/control-base";

const EDGE = cx("pointer-events-none absolute inset-x-0 z-20 h-2.5 from-fg/12 to-transparent page:hidden", UI_TRANSITION);

export function PanelScroller({ testId, box, placing = false, className, children }: {
  testId: string;
  box?: RefObject<HTMLDivElement | null>;
  placing?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const own = useRef<HTMLDivElement>(null);
  const area = box ?? own;
  const [more, setMore] = useState({ above: false, below: false });

  useEffect(() => {
    const scroller = area.current;
    if (!scroller) return;
    const read = () => {
      const above = scroller.scrollTop > 1;
      const below = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
      setMore((shown) => (shown.above === above && shown.below === below ? shown : { above, below }));
    };
    read();
    scroller.addEventListener("scroll", read, { passive: true });
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    resized?.observe(scroller);
    if (scroller.firstElementChild) resized?.observe(scroller.firstElementChild);
    return () => {
      scroller.removeEventListener("scroll", read);
      resized?.disconnect();
    };
  }, [area]);

  return (
    <div className="relative min-w-0 panel:flex panel:min-h-0 panel:flex-1 panel:flex-col">
      <div ref={area} data-testid={testId} data-placing={placing ? "" : undefined} suppressHydrationWarning={placing} className="panel-scroll min-w-0 panel:min-h-0 panel:flex-1">
        <div className={className}>{children}</div>
      </div>
      <span aria-hidden="true" className={cx(EDGE, "top-0 bg-linear-to-b", more.above ? "opacity-100" : "opacity-0")} />
      <span aria-hidden="true" className={cx(EDGE, "bottom-0 rounded-b-xl bg-linear-to-t", more.below ? "opacity-100" : "opacity-0")} />
    </div>
  );
}
