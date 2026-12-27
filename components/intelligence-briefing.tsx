"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatStudioDate } from "@/lib/clients/last-visit";
import { changedFacts, rankingInput, validateSelection, type Comparison } from "@/lib/treatment-review/intelligence-profile";

function Sources({ row, zone }: { row: Comparison; zone: string }) {
  return (
    <span className="flex flex-wrap gap-x-3 text-xs text-fg-muted">
      {[row.previous, row.latest].map((source, i) => source && (
        <a key={source.sessionId} href={source.href} className="inline-flex min-h-[44px] items-center underline underline-offset-2">
          {i === 0 ? "Earlier" : "Latest"} · {formatStudioDate(source.startedAt, zone)}
        </a>
      ))}
    </span>
  );
}

type Selection =
  | { status: "pending" | "unavailable"; rows: Comparison[] }
  | { status: "ready"; rows: Comparison[]; ids: number[] };

export function IntelligenceBriefing({ rows, zone }: { rows: Comparison[]; zone: string }) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const state = selection?.rows === rows ? selection : null;
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [rows]);
  const facts = changedFacts(rows);

  async function prepare() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSelection({ status: "pending", rows });
    try {
      const { localJson } = await import("@/lib/treatment-review/local-ai");
      if (controller.signal.aborted) return;
      const candidates = rankingInput(facts);
      const response = await localJson(
        'Select up to three distinct change IDs. Prioritize new caution flags, then reaction changes, then recent areas (lower areaIndex). Return only JSON {"ids":[0]} using valid integer IDs from the list. No advice.',
        JSON.stringify(candidates), controller.signal,
      );
      const ids = validateSelection(response, candidates.length);
      if (!controller.signal.aborted) setSelection(ids ? { status: "ready", rows, ids } : { status: "unavailable", rows });
    } catch {
      if (!controller.signal.aborted) setSelection({ status: "unavailable", rows });
    }
  }

  return (
    <details className="text-sm">
      <summary className="min-h-[44px] cursor-pointer py-3 font-medium">Compare recent visits by area</summary>
      <p className="text-xs text-fg-muted">The two latest recorded electrolysis visits for each area in the last 200 sessions. Check the source charts for context.</p>
      {facts.length > 0 && (
        <div className="my-3 space-y-2">
          <Button size="sm" onClick={prepare} pending={state?.status === "pending"} busyLabel="Preparing highlights…">Highlight changes with on-device AI</Button>
          <p className="text-xs text-fg-muted">AI selects up to three changes from the first 40. Review all areas below.</p>
          <div role="status">
            {state?.status === "unavailable" && <p>Highlights unavailable. The chart comparison is still here.</p>}
            {state?.status === "ready" && (
              <ul>{state.ids.map(id => {
                const { areaIndex, field } = facts[id];
                const row = rows[areaIndex];
                return (
                  <li key={id} className="break-words">
                    <strong>{row.area} · {field.label}</strong> {field.before} → {field.after}
                    <Sources row={row} zone={zone} />
                  </li>
                );
              })}</ul>
            )}
          </div>
        </div>
      )}
      {rows.map((row, index) => (
        <section key={index} className="border-t border-line py-3 [overflow-wrap:anywhere]">
          <h3 className="font-semibold">{row.area}</h3>
          <Sources row={row} zone={zone} />
          {row.warning && <p className="mb-2 text-xs text-fg-muted">{row.warning}</p>}
          {!row.previous && <p className="mb-2 text-xs text-fg-muted">One visit in this history.</p>}
          <dl className="space-y-2">{row.fields.map(field => (
            <div key={field.label} className="grid grid-cols-[1fr_2fr] gap-2">
              <dt className="text-fg-muted">{field.label}</dt>
              <dd className={field.changed ? "font-semibold" : undefined}>
                {row.previous && <>{field.before ?? "Not recorded"} → </>}{field.after ?? "Not recorded"}
              </dd>
            </div>
          ))}</dl>
        </section>
      ))}
    </details>
  );
}
