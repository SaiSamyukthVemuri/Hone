"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import { AheadCard } from "@/components/projected-revenue/ahead-card";
import type { AheadView } from "@/lib/finance/booked-ahead-view";

export function AheadInAddress({ view, controls, foot }: { view: AheadView; controls: ReactNode; foot?: ReactNode }) {
  const params = useSearchParams();
  const onDay = (date: string | null) => {
    const next = new URLSearchParams(params);
    if (date === null) next.delete("day");
    else next.set("day", date);
    const query = next.toString();
    window.history.replaceState(null, "", window.location.pathname + (query ? "?" + query : ""));
  };
  return <AheadCard view={view} controls={controls} foot={foot} openDay={params.get("day")} onDay={onDay} visitHref={(id, date) => `/calendar/${id}?from=overview&ahead=${view.week}&day=${date}`} />;
}
