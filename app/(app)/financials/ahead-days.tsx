"use client";

import { useSearchParams } from "next/navigation";

import { PendingContainerLink } from "@/components/pending-link";
import { FOCUS_RING, cx } from "@/components/ui/control-base";

export type AheadRow = { date: string; label: string; count: string; amount: string | null; visits: { id: string; time: string; client: string; detail: string; amount: string }[] };

const LINE = "flex min-h-[44px] w-full items-center justify-between gap-4 py-2 text-left text-sm";

export function AheadDays({ week, days }: { week: string; days: AheadRow[] }) {
  const params = useSearchParams();
  const open = params.get("day");
  const toggle = (date: string) => {
    const next = new URLSearchParams(params);
    if (open === date) next.delete("day");
    else next.set("day", date);
    const query = next.toString();
    window.history.replaceState(null, "", window.location.pathname + (query ? "?" + query : ""));
  };
  return (
    <ul className="flex flex-col border-y border-line">
      {days.map((d) => (
        <li key={d.date} className="border-t border-line first:border-t-0">
          {d.amount === null ? (
            <p className={cx(LINE, "text-fg-muted")}>
              <span>{d.label}</span>
              <span>{d.count}</span>
            </p>
          ) : (
            <button type="button" aria-expanded={open === d.date} aria-controls={open === d.date ? "ahead-" + d.date : undefined} onClick={() => toggle(d.date)} className={cx(LINE, FOCUS_RING, "cursor-pointer hover:bg-surface-sunken")}>
              <span className="flex min-w-0 items-center gap-2">
                <svg aria-hidden="true" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" className={cx("shrink-0", open === d.date && "rotate-90")}>
                  <path d="M4 2.5 7.5 6 4 9.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span className="flex flex-col sm:flex-row sm:gap-3">
                  <span className="font-medium">{d.label}</span>
                  <span className="text-fg-muted">{d.count}</span>
                </span>
              </span>
              <span className="shrink-0 tabular-nums font-medium">{d.amount}</span>
            </button>
          )}
          {d.amount !== null && open === d.date && (
            <div id={"ahead-" + d.date} className="pb-3 pl-5">
              <ul>
                {d.visits.map((v) => (
                  <li key={v.id} className="border-t border-line first:border-t-0">
                    <PendingContainerLink href={`/calendar/${v.id}?from=financials&ahead=${week}&day=${d.date}`} pendingLabel="Opening appointment…" className={cx(LINE, FOCUS_RING, "relative hover:bg-surface-sunken")}>
                      <span className="flex min-w-0 flex-col sm:flex-row sm:gap-3">
                        <span className="shrink-0 tabular-nums sm:w-20">{v.time}</span>
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          <span className="font-medium underline underline-offset-2">{v.client}</span> <span className="text-fg-muted">{v.detail}</span>
                        </span>
                      </span>
                      <span className="shrink-0 tabular-nums">{v.amount}</span>
                    </PendingContainerLink>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
