"use client";

import { useEffect } from "react";
import { trackPublicEvent } from "@/lib/analytics/public-event";

export function MarketingAnalytics() {
  useEffect(() => {
    function onClick(e: MouseEvent) {
      const target = e.target as HTMLElement | null;
      const el = target?.closest?.("[data-event]");
      const name = el?.getAttribute("data-event");
      if (name) trackPublicEvent(name);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
