"use client";

import { useContext, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useMountedByClient } from "@/components/motion/mounted-by-client";
import { OpeningContext } from "./CalendarOpeningPreview";
import { HOUR_START, ROW_HEIGHT_PX, ROW_MINUTES } from "./calendar-constants";

type Props = ComponentPropsWithoutRef<"div"> & {
  period: string;
  firstHour: number;
  desktopOnly?: boolean;
};

function DesktopWeekGrid({ children }: { children: ReactNode }) {
  const mountedByClient = useMountedByClient();
  const opening = useContext(OpeningContext)?.opening;
  const [narrow, setNarrow] = useState(() => {
    if (!mountedByClient || typeof window.matchMedia !== "function") return null;
    const query = window.matchMedia("screen and (width < 48rem)");
    if (typeof query.addEventListener !== "function" || typeof query.removeEventListener !== "function") return null;
    return query.matches ? query : null;
  });

  useLayoutEffect(() => {
    if (!narrow) return;
    if (!narrow.matches) {
      setNarrow(null);
      return;
    }
    const reveal = () => flushSync(() => setNarrow(null));
    narrow.addEventListener("change", reveal);
    window.addEventListener("beforeprint", reveal);
    return () => {
      narrow.removeEventListener("change", reveal);
      window.removeEventListener("beforeprint", reveal);
    };
  }, [narrow]);

  return narrow && !opening ? null : children;
}

export function CalendarScrollArea({ period, firstHour, desktopOnly, children, ...props }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const positioned = useRef<string | null>(null);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || positioned.current === period) return;
    positioned.current = period;
    el.scrollTop = (firstHour - HOUR_START) * 60 * ROW_HEIGHT_PX / ROW_MINUTES;
  }, [period, firstHour]);

  return (
    <div {...props} data-calendar-scroll-area ref={scroller}>
      {desktopOnly ? <DesktopWeekGrid>{children}</DesktopWeekGrid> : children}
    </div>
  );
}
