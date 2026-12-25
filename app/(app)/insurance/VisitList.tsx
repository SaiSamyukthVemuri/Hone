"use client";

import Link from "next/link";
import { useState } from "react";

import { CheckForm } from "@/components/insurance/client-forms";
import { StatusPill } from "@/components/ui/status-pill";
import type { VisitStatus } from "@/lib/insurance/status";

export type VisitRow = { id: string; caseId: string | null; client: string; when: string; payer: string | null; state: VisitStatus; href: string; step: string };
export function VisitList({ rows }: { rows: VisitRow[] }) {
  const [picked, setPicked] = useState<string[]>([]);
  const cases = [...new Set(rows.filter((r) => picked.includes(r.id) && r.caseId).map((r) => r.caseId as string))];
  return (
    <div className="flex flex-col gap-4">
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm" data-testid="insurance-visits">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2">
            <label className="flex min-h-[44px] min-w-0 flex-1 basis-64 items-center gap-3">
              <input type="checkbox" className="size-5" disabled={!r.caseId} checked={picked.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} aria-label={`Select ${r.client}, ${r.when}`} />
              <span className="min-w-0"><span className="block font-medium break-words text-fg">{r.client}</span><span className="block text-fg-muted">{[r.when, r.payer].filter(Boolean).join(", ")}</span></span>
            </label>
            <span className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-2"><StatusPill tone={r.state.tone}>{r.state.word}</StatusPill><span className="text-fg-muted">{r.state.why}</span></span>
            {r.state.step !== "none" && <Link href={r.href} className="inline-flex min-h-[44px] items-center underline underline-offset-2">{r.step}</Link>}
          </li>
        ))}
      </ul>
      {cases.length > 0 && (
        <section aria-label="Record a check" className="rounded-lg border border-line bg-surface p-4">
          <h2 className="mb-3 text-base font-medium text-fg">{cases.length === 1 ? "Record a check for 1 client" : `Record the same answer for ${cases.length} clients`}</h2>
          <CheckForm cases={cases} onDone={() => setPicked([])} />
        </section>
      )}
    </div>
  );
}
