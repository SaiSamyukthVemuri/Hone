"use client";

import { useEffect } from "react";
import { track } from "@vercel/analytics";

export function MarketingAnalytics() {
  useEffect(() => {
    function onClick(e: MouseEvent) {
      const target = e.target as HTMLElement | null;
      const el = target?.closest?.("[data-event]");
      const name = el?.getAttribute("data-event");
      if (name) track(name);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
