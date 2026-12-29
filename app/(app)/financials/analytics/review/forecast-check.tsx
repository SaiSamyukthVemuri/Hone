"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { formatExact } from "@/lib/business-analytics/money-format";
import { validSnapshot, type Comparison } from "@/lib/business-analytics/review/forecast";
import { compareFiles } from "./actions";

function Result({ label, comparison, format }: { label: string; comparison: Comparison | null; format: (n: number) => string }) {
  if (!comparison) return <p>{label} unavailable</p>;
  const { actual, delta, errorPercent, inRange, low, high, typical } = comparison;
  return <div className="space-y-1 tabular-nums">
    <h4 className="font-medium">{label}</h4>
    <p>{format(actual)} actual · {format(typical)} forecast</p>
    <p>{delta > 0 ? "+" : ""}{format(delta)} difference{errorPercent !== null && " · " + errorPercent.toFixed(1) + "% error"}</p>
    <p className="text-fg-muted">{inRange ? "Inside" : "Outside"} range of {format(low)} to {format(high)}</p>
  </div>;
}

export function ForecastCheck() {
  const [result, setResult] = useState<Awaited<ReturnType<typeof compareFiles>>>();
  const [pending, setPending] = useState(false);
  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const files = new FormData(event.currentTarget).getAll("forecasts");
    setResult(undefined);
    setPending(true);
    try {
      if (files.length > 36 || files.reduce((n, file) => n + (file instanceof File ? file.size : Infinity), 0) > 480_000) {
        setResult(null);
        return;
      }
      const data = await Promise.all(files.map(async file => file instanceof File ? JSON.parse(await file.text()) : null));
      const snapshots: unknown[] = data.flat();
      setResult(snapshots.length && snapshots.length <= 36 && snapshots.every(validSnapshot) ? await compareFiles(JSON.stringify(snapshots)) : null);
    } catch {
      setResult(null);
    } finally {
      setPending(false);
    }
  }

  return <section className="space-y-3 border-t border-line pt-6 text-sm">
    <h2 className="text-xl font-semibold tracking-tight">Forecast accuracy</h2>
    <p className="max-w-3xl text-fg-muted">Choose saved 30 and 90 day forecasts for this studio. Hone compares completed visits with the original list prices and scheduled minutes. Files supply the estimates and prices. Hone does not verify or store them.</p>
    <form className="flex flex-wrap items-end gap-3" onSubmit={check}>
      <FieldLabel className="min-w-0 max-w-full" label="Forecast files">
        <input className={fieldControlClass({className:"min-w-0 max-w-full"})} name="forecasts" type="file" multiple accept=".json" required disabled={pending} onChange={() => setResult(undefined)} />
      </FieldLabel>
      <Button type="submit" pending={pending} busyLabel="Comparing…">Compare forecasts</Button>
    </form>
    {result === null && <p role="alert">Could not compare. Check the appointment history and choose up to 36 distinct forecast dates for this studio and currency, under 480 KB total.</p>}
    {result && <div aria-live="polite">{result.scores.map(score =>
      <article key={score.issuedOn + score.days} className="space-y-3 border-t border-line py-4">
        <h3 className="font-semibold">{score.issuedOn} · {score.days} days through {score.through}</h3>
        {score.state === "pending" ? <p>Waiting for the period to close.</p> :
          score.state === "unresolved" ? <p>Review the outstanding appointment outcomes.</p> :
          <div className="grid gap-3 md:grid-cols-2">
            <Result label={"Service value in " + result.currency.toUpperCase()} comparison={score.value} format={formatExact} />
            <Result label="Scheduled minutes completed" comparison={score.minutes} format={String} />
          </div>}
      </article>)}</div>}
  </section>;
}
