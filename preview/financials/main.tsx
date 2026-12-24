import { StrictMode, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { PracticeFinanceApp } from "@/components/practice-finance/practice-finance-app";
import type { PracticeExpense } from "@/lib/practice-finance/expense";

import { memoryApi } from "./memory-api";
import { NOTION_SAMPLE_CSV } from "./notion-sample";
import { emptyStudio, syntheticStudio } from "./synthetic";
import { syntheticReads, type ReadMode } from "./synthetic-overview";
import { syntheticFees } from "./synthetic-fees";
import "./preview.css";

const WIDTHS = { Desktop: "100%", iPad: "820px", Phone: "390px" } as const;

function Toggle<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-1">
      <span className="mr-1 text-xs text-fg-muted">{label}</span>
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={value === o} onClick={() => onChange(o)} className={`rounded-md border px-3 py-1.5 text-xs ${value === o ? "border-accent bg-accent text-on-accent" : "border-line-strong bg-surface text-fg"}`}>{o}</button>
      ))}
    </div>
  );
}

function Preview() {
  const [studio, setStudio] = useState<"Solo" | "Two practitioners" | "New studio">("Solo");
  const [reads, setReads] = useState<ReadMode>("Working");
  const [tax, setTax] = useState<"Not separated yet" | "Separated">("Not separated yet");
  const [fees, setFees] = useState<"Off" | "Not started" | "On" | "With Hone transaction fee">("On");
  const [width, setWidth] = useState<keyof typeof WIDTHS>("Desktop");
  const [log, setLog] = useState<string[]>([]);
  const expensesRef = useRef<readonly PracticeExpense[]>([]);
  const { data, visits } = useMemo(() => {
    const made = studio === "New studio" ? emptyStudio() : syntheticStudio({ multi: studio !== "Solo", taxKnown: tax === "Separated" });
    const activity = made.data.activity.status === "available" ? made.data.activity.appointments : [];
    return { visits: made.visits, data: { ...made.data, stripeFees: fees === "Off" ? null : syntheticFees(made.visits, activity, fees === "Not started" ? null : "2026-10-01", fees === "With Hone transaction fee") } };
  }, [studio, tax, fees]);
  const overview = useMemo(() => syntheticReads(data, visits, studio === "Two practitioners", reads), [data, visits, studio, reads]);
  expensesRef.current = data.expenses;
  const api = useMemo(() => memoryApi(data, visits, { expenses: () => expensesRef.current, categories: () => data.categories, income: () => data.income }, (s) => setLog((l) => [s, ...l].slice(0, 4)), overview), [data, visits, overview]);
  return (
    <div className="min-h-screen bg-surface-sunken">
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-4 border-b border-line bg-surface px-4 py-2">
        <strong className="text-sm">Hone Books preview</strong>
        <span className="rounded-full bg-warning-surface px-2 py-0.5 text-xs text-warning-fg">Synthetic data · nothing is saved or sent</span>
        <Toggle label="Studio" value={studio} options={["Solo", "Two practitioners", "New studio"] as const} onChange={setStudio} />
        <Toggle label="Screen" value={width} options={["Desktop", "iPad", "Phone"] as const} onChange={setWidth} />
        <Toggle label="HST" value={tax} options={["Not separated yet", "Separated"] as const} onChange={setTax} />
        <Toggle label="Reads" value={reads} options={["Working", "Failed", "Loading", "Long history"] as const} onChange={setReads} />
        <Toggle label="Stripe fees" value={fees} options={["Off", "Not started", "On", "With Hone transaction fee"] as const} onChange={setFees} />
        <a className="text-xs underline underline-offset-4" download="willow-bookkeeping-synthetic.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(NOTION_SAMPLE_CSV)}`}>Sample Notion export (synthetic)</a>
      </header>
      {log.length > 0 ? <div role="status" aria-live="polite" className="px-4 pt-2 text-xs text-fg-muted">{log[0]}</div> : null}
      <main className="mx-auto my-4 rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-6" style={{ maxWidth: WIDTHS[width] }}>
        <PracticeFinanceApp key={`${studio}-${tax}-${reads}-${fees}`} data={data} api={api} reads={overview.reads} />
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Preview /></StrictMode>);
