"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { workOut, type ContributionSet, type Visit } from "@/lib/commissions/engine";
import { parsePercent, percentText } from "@/lib/commissions/input";
import type { Currency } from "@/lib/commissions/money";
import type { Agreement } from "@/lib/commissions/rules";
import { money } from "@/lib/commissions/words";
import { saveContributionsAction, type ContributionInput } from "../actions";

export type ReviewVisit = { visit: Visit; client: string | null; day: string; reason: string | null; held: boolean };
type Person = { id: string; name: string };

function suggestion(v: Visit): ContributionInput | null {
  const people = v.chart.length > 0 ? v.chart : v.booked ? [{ who: v.booked, minutes: v.elapsed }] : [];
  if (people.length === 0 || (people.length > 1 && people.some((p) => !p.minutes))) return null;
  return { visit: v.id, expected_version: v.set?.version ?? 0, mode: "own_rates", pool_bps: null, split: "time", reason: null, people: people.map((p) => ({ who: p.who, minutes: p.minutes, share_bps: null })) };
}

export function PeopleReview({ rows, team, agreements, currency, single = false }: { rows: ReviewVisit[]; team: Person[]; agreements: Agreement[]; currency: Currency | null; single?: boolean }) {
  const router = useRouter();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(single ? rows[0]?.visit.id ?? null : null);
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, run] = useTransition();
  const nameOf = (id: string) => team.find((p) => p.id === id)?.name ?? "Former practitioner";
  const ready = rows.filter((r) => suggestion(r.visit));

  function save(items: ContributionInput[]) {
    run(async () => {
      const r = await saveContributionsAction(items, request);
      setMessage(r.ok ? { ok: true, text: items.length === 1 ? "Saved" : `${items.length} visits saved` } : { ok: false, text: r.error });
      if (!r.ok) return;
      setRequest(crypto.randomUUID());
      setChosen(new Set());
      if (!single) setEditing(null);
      router.refresh();
    });
  }
  const pick = ready.filter((r) => chosen.has(r.visit.id));

  return (
    <div className="flex flex-col gap-3">
      {!single && ready.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" onClick={() => setChosen(pick.length === ready.length ? new Set() : new Set(ready.map((r) => r.visit.id)))}>{pick.length === ready.length ? "Clear selection" : "Select all with a suggestion"}</Button>
          <Button size="sm" variant="primary" disabled={pick.length === 0} pending={pending} busyLabel="Saving…" onClick={() => save(pick.map((r) => suggestion(r.visit)!))}>
            {pick.length === 0 ? "Confirm selected" : `Confirm ${pick.length} ${pick.length === 1 ? "visit" : "visits"}`}
          </Button>
        </div>
      )}
      {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-sm text-fg-muted" : "text-sm text-danger-fg"}>{message.text}</p>}
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm" data-testid="review-people">
        {rows.map((r) => {
          const s = suggestion(r.visit);
          const title = `${r.day}${r.client ? `, ${r.client}` : ""}${r.visit.service ? `, ${r.visit.service}` : ""}`;
          const open = editing === r.visit.id;
          return (
            <li key={r.visit.id} className="flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-start gap-3">
                {!single && s && (
                  <input type="checkbox" aria-label={`Select ${title}`} className="mt-1 size-5" checked={chosen.has(r.visit.id)} onChange={(e) => { const n = new Set(chosen); if (e.target.checked) n.add(r.visit.id); else n.delete(r.visit.id); setChosen(n); }} />
                )}
                <div className="min-w-0 flex-1">
                  <p className="break-words font-medium text-fg">{title}</p>
                  {r.reason && <p className="text-fg-muted">{r.reason}</p>}
                  <p className="text-fg-muted">
                    Booked with {r.visit.booked ? nameOf(r.visit.booked) : "nobody"}. {r.visit.chart.length === 0 ? "No chart." : `Charted by ${r.visit.chart.map((p) => `${nameOf(p.who)}${p.minutes ? ` (${p.minutes} min)` : ""}`).join(" and ")}.`}
                  </p>
                  {!single && s && <p className="text-fg">Suggested: {s.people.map((p) => nameOf(p.who)).join(" and ")}</p>}
                  {r.held && <p className="text-warning-fg">This visit is in a final statement. Your answer adds a correction to the next one.</p>}
                </div>
                {!single && <Button size="sm" aria-expanded={open} onClick={() => { setMessage(null); setEditing(open ? null : r.visit.id); }}>{open ? "Close" : "Change"}</Button>}
              </div>
              {open && <PeopleEditor key={r.visit.set?.version ?? 0} visit={r.visit} team={team} agreements={agreements} currency={currency} pending={pending} onSave={(i) => save([i])} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type Row = { who: string; minutes: string; share: string };

function PeopleEditor({ visit, team, agreements, currency, pending, onSave }: { visit: Visit; team: Person[]; agreements: Agreement[]; currency: Currency | null; pending: boolean; onSave: (i: ContributionInput) => void }) {
  const set = visit.set;
  const from = set?.people ?? (visit.chart.length > 0 ? visit.chart : visit.booked ? [{ who: visit.booked, minutes: visit.elapsed }] : []);
  const [rows, setRows] = useState<Row[]>(() => (from.length ? from : [{ who: "", minutes: visit.elapsed }]).map((p) => ({ who: p.who, minutes: p.minutes ? String(p.minutes) : "", share: "share_bps" in p && p.share_bps != null ? percentText(p.share_bps) : "" })));
  const [split, setSplit] = useState<ContributionSet["split"]>(set?.split ?? "time");
  const [mode, setMode] = useState<ContributionSet["mode"]>(set?.mode ?? "own_rates");
  const [pool, setPool] = useState(set?.pool_bps != null ? percentText(set.pool_bps) : "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const edit = (i: number, x: Partial<Row>) => { setError(null); setRows(rows.map((r, j) => (j === i ? { ...r, ...x } : r))); };

  const people = rows.map((r) => ({ who: r.who, minutes: /^\d{1,4}$/.test(r.minutes.trim()) ? Number(r.minutes) : null, share_bps: split === "custom" ? parsePercent(r.share) : null }));
  const pool_bps = mode === "pool" ? parsePercent(pool) : null;
  const together = people.reduce((n, p) => n + (p.minutes ?? 0), 0);
  const several = rows.length > 1;
  const problem = people.some((p) => !p.who) ? "Choose who did the treatment."
    : new Set(people.map((p) => p.who)).size !== people.length ? "Each person can be listed once."
    : mode === "pool" && pool_bps === null ? "Enter the shared pool as a percentage between 0% and 100%."
    : several && split === "time" && people.some((p) => !p.minutes || p.minutes > 1440) ? "Enter each person's minutes."
    : split === "custom" && people.reduce((n, p) => n + (p.share_bps ?? 0), 0) !== 10000 ? "The shares must add up to exactly 100%."
    : null;
  const draft: ContributionSet = { version: (set?.version ?? 0) + 1, mode, pool_bps, split, people };
  const result = problem ? null : workOut({ visits: [{ ...visit, status: "completed", refund_unclear: false, set: draft }], agreements, currency });
  const lines = result?.lines.filter((l) => !l.pending) ?? [];
  const stepped = lines.some((l) => l.detail.month);
  const amount = (who: string) => { const ls = lines.filter((l) => l.practitioner === who); return ls.length ? `${stepped ? "About " : ""}${money(ls.reduce((n, l) => n + l.amount, 0), ls[0].currency)}` : null; };

  return (
    <form data-testid="people-editor" className="flex flex-col gap-4 rounded-lg bg-surface-sunken p-4" onSubmit={(e) => {
      e.preventDefault();
      const wrong = problem ?? (set && !reason.trim() ? "Say why this is changing." : null);
      if (wrong) { setError(wrong); return; }
      onSave({ visit: visit.id, expected_version: set?.version ?? 0, mode, pool_bps, split, reason: reason.trim() || null, people });
    }}>
      <div className="flex flex-col gap-3">
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap items-end gap-3">
            <FieldLabel label={i === 0 ? "Practitioner" : "Also worked"}>
              <select aria-label={`Practitioner ${i + 1}`} value={r.who} onChange={(e) => edit(i, { who: e.target.value })} className={fieldControlClass({ fullWidth: false })}>
                <option value="">Choose</option>
                {team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </FieldLabel>
            <FieldLabel label="Minutes"><input aria-label={`Minutes for practitioner ${i + 1}`} inputMode="numeric" autoComplete="off" value={r.minutes} onChange={(e) => edit(i, { minutes: e.target.value })} className={fieldControlClass({ fullWidth: false, className: "w-24" })} /></FieldLabel>
            {split === "custom" && <FieldLabel label="Share (%)"><input aria-label={`Share for practitioner ${i + 1}, in percent`} inputMode="decimal" autoComplete="off" value={r.share} onChange={(e) => edit(i, { share: e.target.value })} className={fieldControlClass({ fullWidth: false, className: "w-24" })} /></FieldLabel>}
            {several && amount(r.who) && <span className="pb-3 tabular-nums text-fg">{amount(r.who)}</span>}
            {several && <Button size="sm" variant="quiet" onClick={() => { setError(null); setRows(rows.filter((_, j) => j !== i)); if (rows.length === 2) { setSplit("time"); setMode("own_rates"); } }}>Remove</Button>}
          </div>
        ))}
        {rows.length < 10 && <div><Button size="sm" onClick={() => { setError(null); setRows([...rows, { who: "", minutes: "", share: "" }]); }}>Add another person</Button></div>}
      </div>
      {several && (
        <>
          <p className="text-fg-muted">The visit was booked for {visit.elapsed} minutes. The minutes you entered add up to {together}{together > visit.elapsed ? ", which is fine when people work at the same time" : ""}.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldLabel label="Split the payment by">
              <select value={split} onChange={(e) => { setError(null); setSplit(e.target.value as ContributionSet["split"]); }} className={fieldControlClass()}>
                <option value="time">Minutes worked</option>
                <option value="equal">Equal parts</option>
                <option value="custom">Shares you set</option>
              </select>
            </FieldLabel>
            <FieldLabel label="Commission rate">
              <select value={mode} onChange={(e) => { setError(null); setMode(e.target.value as ContributionSet["mode"]); }} className={fieldControlClass()}>
                <option value="own_rates">Each person&apos;s own rate, on their part</option>
                <option value="pool">One shared pool</option>
              </select>
            </FieldLabel>
            {mode === "pool" && <FieldLabel label="Shared pool (% of the payment)" required><input inputMode="decimal" autoComplete="off" value={pool} onChange={(e) => { setError(null); setPool(e.target.value); }} className={fieldControlClass()} /></FieldLabel>}
          </div>
        </>
      )}
      {!several && result && amount(rows[0].who) && <p className="text-fg">Commission on this visit: <span className="font-medium tabular-nums">{amount(rows[0].who)}</span></p>}
      {stepped && <p className="text-fg-muted">This rate has steps, so the exact amount depends on the rest of the month.</p>}
      {set && <FieldLabel label="Reason for the change" required hint="Kept in the history."><input maxLength={500} autoComplete="off" value={reason} onChange={(e) => { setError(null); setReason(e.target.value); }} className={fieldControlClass()} /></FieldLabel>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" pending={pending} busyLabel="Saving…">Save who did it</Button>
        {error && <p role="alert" className="text-danger-fg">{error}</p>}
      </div>
    </form>
  );
}
