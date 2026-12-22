"use client";

import { useState } from "react";

import { PendingContainerLink } from "@/components/pending-link";
import { Button } from "@/components/ui/button";
import { INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import type { CollectedRow } from "@/lib/practice-finance/collections";
import { money, shortDate } from "@/lib/practice-finance/format";
import { centsIn, visitsInGroup, type ServiceVisit, type ValueGroup } from "@/lib/practice-finance/service-book";

export type VisitLine = { readonly key: string; readonly appointmentId: string | null; readonly date: string | null; readonly title: string; readonly detail: string; readonly cents: number | null };
export type VisitDrill = { readonly title: string; readonly why?: string; readonly lines: readonly VisitLine[]; readonly totalCents: number };
export type OpenDrill = (drill: VisitDrill) => void;

const PAGE = 100;
const ROW = "flex w-full min-h-11 items-center gap-3 px-4 py-2.5 text-left";

export const visitDetail = (v: ServiceVisit) => `${v.service ?? "No service"} · ${v.practitioner}`;

export function serviceLines(visits: readonly ServiceVisit[], group: ValueGroup): VisitLine[] {
  const lines = visitsInGroup(visits, group).map((v) => ({ key: v.id, appointmentId: v.id, date: v.date, title: v.client, detail: visitDetail(v), cents: v.value.cents === null ? null : centsIn(v, group) }));
  return group === "upcoming" ? lines : lines.reverse();
}

export function collectedLines(rows: readonly CollectedRow[]): VisitLine[] {
  return rows.map((r, i) => ({ key: r.appointmentId ?? `row-${i}`, appointmentId: r.appointmentId, date: r.date, title: r.feeOnly ? "Cancellation or no-show fee" : "Visit", detail: r.practitioner, cents: r.cents }));
}

export function VisitLines({ drill, currency }: { drill: VisitDrill; currency: string }) {
  const [shown, setShown] = useState(PAGE);
  const { lines, totalCents, why } = drill;
  const sum = lines.reduce((n, l) => n + (l.cents ?? 0), 0);
  const unpriced = lines.filter((l) => l.cents === null).length;
  return (
    <div className="flex flex-col gap-3">
      {why ? <p className="text-sm">{why}</p> : null}
      <p className="text-sm text-fg-muted">
        {lines.length} visit{lines.length === 1 ? "" : "s"} adding up to {money(sum, currency)}{sum !== totalCents ? ` (the figure shown is ${money(totalCents, currency)})` : ""}.
        {unpriced > 0 ? ` ${unpriced} ${unpriced === 1 ? "has" : "have"} no price and ${unpriced === 1 ? "counts" : "count"} as ${money(0, currency)}.` : ""}
      </p>
      {lines.length === 0 ? <p className="rounded-lg bg-surface-sunken px-4 py-6 text-center text-sm text-fg-muted">No visits here.</p> : (
        <ul className="flex flex-col overflow-hidden rounded-lg border border-line">
          {lines.slice(0, shown).map((l) => {
            const body = (
              <>
                <span className="w-[92px] shrink-0 text-xs tabular-nums text-fg-muted">{l.date ? shortDate(l.date) : ""}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{l.title}</span><span className="block text-xs text-fg-muted sm:truncate">{l.detail}</span></span>
                <span className={cx("text-sm tabular-nums", l.cents === null && "text-fg-muted")}>{l.cents === null ? "No price" : money(l.cents, currency)}</span>
              </>
            );
            return (
              <li key={l.key} className="border-t border-line first:border-t-0">
                {l.appointmentId ? <PendingContainerLink href={`/calendar/${l.appointmentId}`} prefetch={false} className={cx(ROW, INTERACTIVE_ROW)}>{body}</PendingContainerLink> : <div className={ROW}>{body}</div>}
              </li>
            );
          })}
        </ul>
      )}
      {lines.length > shown ? <Button className="self-center" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, lines.length - shown)} more of {lines.length - shown}</Button> : null}
    </div>
  );
}
