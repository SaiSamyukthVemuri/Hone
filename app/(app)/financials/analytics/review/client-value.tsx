"use client";

import { useState } from "react";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { formatExact } from "@/lib/business-analytics/money-format";
import { channelEconomics, HORIZONS, type Channel, type Horizon } from "@/lib/business-analytics/review/cohorts";

const dollars = (cents: number | null) => cents === null ? "Unavailable" : formatExact(cents);

function ChannelRow({ row, days, showSpend }: { row: Channel; days: Horizon; showSpend: boolean }) {
  const [spend, setSpend] = useState("");
  const result = channelEconomics(row, days, spend);
  const returns = result.observed ? Math.round(100 * result.returned / result.observed) + "%" : "Pending";
  return <li className="grid items-start gap-4 border-t border-line py-4 text-sm md:grid-cols-[1fr_1fr_1fr_1.25fr]">
    <div>
      <h3 className="font-semibold">{row.label}</h3>
      <p className="mt-1 text-fg-muted">{row.clients} new {row.clients === 1 ? "client" : "clients"}</p>
    </div>
    <div className="grid grid-cols-2 gap-3 tabular-nums md:contents">
      <div>
        <p className="text-fg-muted">Per client</p>
        <p className="text-lg font-semibold">{result.observed ? dollars(result.perClient) : row.clients ? "Pending" : "—"}</p>
        <p className="text-xs text-fg-muted">{result.observed} of {row.clients} observed</p>
      </div>
      <div>
        <p className="text-fg-muted">Returned</p>
        <p className="text-lg font-semibold">{row.clients ? returns : "—"}</p>
        {!!result.observed && <p className="text-xs text-fg-muted">{result.returned} of {result.observed}</p>}
      </div>
    </div>
    {showSpend && <div className="space-y-2">
      <FieldLabel label="Channel spend">
        <input className={fieldControlClass()} aria-label={row.label + " spend"} inputMode="decimal" autoComplete="off"
          maxLength={12} placeholder="Optional" value={spend} aria-invalid={result.invalid} onChange={e => setSpend(e.target.value)} />
      </FieldLabel>
      <div aria-live="polite" className="space-y-1 tabular-nums">
        {result.invalid ? <p>Use a positive amount or zero, with up to two decimal places.</p> : spend.trim() && <>
          {result.acquisitionCost !== null && <p>Cost per client {dollars(result.acquisitionCost)}</p>}
          {result.observed < row.clients ? <p>Return pending full follow-up</p> : <>
            <p className="font-medium">After spend {dollars(result.afterSpend)}</p>
            {result.returnPercent !== null && <p>Net return {result.returnPercent}%</p>}
          </>}
        </>}
      </div>
    </div>}
  </li>;
}

export function ClientValue({ channels, month, showSpend }: { channels: Channel[]; month: string; showSpend: boolean }) {
  const [days, setDays] = useState<Horizon>(90);
  const active = channels.filter(row => row.clients);
  const other = channels.filter(row => !row.clients && row.source !== "not_recorded" && row.source !== "prefer_not_to_say" && row.source !== "existing_client");
  return <section className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">Client value by source</h2>
        <p className="text-sm text-fg-muted">First completed visit in Hone during {month}</p>
      </div>
      <FieldLabel label="Days since first visit">
        <select className={fieldControlClass()} value={days} onChange={e => setDays(Number(e.target.value) as Horizon)}>
          {HORIZONS.map(d => <option key={d} value={d}>{d} days</option>)}
        </select>
      </FieldLabel>
    </div>
    <p className="max-w-3xl text-sm text-fg-muted">Each window starts on the first visit. Only clients with the full window count. A return needs a visit on a later day. Value includes completed visit payments after refunds, including any tax and tips.</p>
    {showSpend && <p className="max-w-3xl text-sm text-fg-muted">Enter {month} acquisition costs to see what remains before other expenses. Spend stays on this page. Returns use the whole group once everyone has the full window.</p>}
    {!active.length && <p>No new clients recorded this month.</p>}
    <ul>{active.map(row => <ChannelRow key={row.source} row={row} days={days} showSpend={showSpend} />)}</ul>
    {showSpend && !!other.length && <details>
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4">Include spend on sources with no new clients</summary>
      <ul>{other.map(row => <ChannelRow key={row.source} row={row} days={days} showSpend={showSpend} />)}</ul>
    </details>}
  </section>;
}
