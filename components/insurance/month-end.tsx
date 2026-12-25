"use client";

import Link from "next/link";
import { useState } from "react";

import { listSentAction, makeListAction } from "@/app/(app)/insurance/claim-actions";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { SUBMIT_BY, type SubmitBy } from "@/lib/insurance/words";
import { SaveForm } from "./save-form";

export type ReadyRow = { id: string; client: string; detail: string; amount: string };
export function ReadyClaims({ rows, from, to, payer }: { rows: ReadyRow[]; from: string; to: string; payer: string }) {
  const [left, setLeft] = useState<string[]>([]);
  const [id, setId] = useState(() => crypto.randomUUID());
  const picked = rows.filter((r) => !left.includes(r.id));
  return (
    <SaveForm testId="make-list" label={picked.length === 1 ? "Make a list of 1 claim" : `Make a list of ${picked.length} claims`} saved="The list is below." onDone={() => setId(crypto.randomUUID())}
      onSave={() => (picked.length === 0 ? Promise.resolve({ ok: false as const, error: "Pick at least one claim." }) : makeListAction({ id, claims: picked.map((r) => r.id), from, to, payer }))}>
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4">
            <label className="flex min-h-[44px] min-w-0 flex-1 basis-56 items-center gap-3 py-2">
              <input type="checkbox" className="size-5" checked={!left.includes(r.id)} onChange={(e) => setLeft(e.target.checked ? left.filter((x) => x !== r.id) : [...left, r.id])} aria-label={`Include ${r.client}, ${r.detail}`} />
              <span className="min-w-0"><span className="block font-medium break-words text-fg">{r.client}</span><span className="block text-fg-muted">{r.detail}</span></span>
            </label>
            <Link href={`/insurance/claims/${r.id}`} className="inline-flex min-h-[44px] items-center underline underline-offset-2">Open</Link>
            <span className="tabular-nums">{r.amount}</span>
          </li>
        ))}
      </ul>
    </SaveForm>
  );
}

export function SentForm({ list, today, submitBy }: { list: string; today: string; submitBy: SubmitBy }) {
  const [f, setF] = useState({ on: today, by: submitBy as string, reference: "" });
  const [request] = useState(() => crypto.randomUUID());
  return (
    <SaveForm testId="list-sent" label="Record as sent" onSave={() => listSentAction({ id: list, request, ...f })}>
      <div className="grid gap-4 sm:grid-cols-3">
        <FieldLabel label="Sent on"><input type="date" max={today} value={f.on} onChange={(e) => setF({ ...f, on: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label="Sent through"><select value={f.by} onChange={(e) => setF({ ...f, by: e.target.value })} className={fieldControlClass()}>{Object.entries(SUBMIT_BY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></FieldLabel>
        <FieldLabel label="Confirmation number" hint="Optional"><input value={f.reference} maxLength={120} onChange={(e) => setF({ ...f, reference: e.target.value })} className={fieldControlClass()} /></FieldLabel>
      </div>
    </SaveForm>
  );
}
