"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { claimHighlight, claimPrompt, type claimAssistantInput } from "@/lib/treatment-review/claim-assistant";

type Input = ReturnType<typeof claimAssistantInput>;

export function ClaimAssistant({ review }: { review: Input }) {
  const { report, issue, gaps } = review;
  const request = useRef<AbortController | null>(null);
  const [selection, setSelection] = useState<"loading" | "failed" | ReturnType<typeof claimHighlight>>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function prioritize() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSelection("loading");
    try {
      const { localJson } = await import("@/lib/treatment-review/local-ai");
      const result = await localJson(claimPrompt, JSON.stringify({ gaps, issue }), controller.signal);
      if (!controller.signal.aborted) setSelection(claimHighlight(result, gaps, !!issue) ?? "failed");
    } catch {
      if (!controller.signal.aborted) setSelection("failed");
    }
  }

  if (!gaps.length && !review.draft) return null;
  const selected = selection && typeof selection !== "string" ? selection : null;
  return (
    <details className="rounded-xl border p-4 text-sm">
      <summary className="min-h-[44px] cursor-pointer py-3 font-medium">Review claim · {report.summary}</summary>
      <p>{report.heading}</p>
      <ul className="my-3 space-y-2">
        {report.findings.map((item, index) => (
          <li key={index}>
            <strong>{item.source}</strong> · {item.action}
          </li>
        ))}
      </ul>
      {gaps.length > 0 && <>
        <Button type="button" size="sm" pending={selection === "loading"} busyLabel="Reviewing…" onClick={prioritize}>
          Highlight with on-device AI
        </Button>
        <p className="mt-2 text-xs text-fg-muted">Check the original documents. No codes or claims are changed or sent.</p>
        <div role="status" className="mt-2">
          {selection === "failed" && <p>AI review unavailable. Check the items above.</p>}
          {selected && <p>AI suggests reviewing {report.findings[selected.focus].source.toLowerCase()} first. {selected.followUp}</p>}
        </div>
      </>}
      {review.draft && <label className="mt-4 block font-medium">
        Supporting statement for review
        <textarea className="mt-2 block w-full rounded-lg border p-3 font-normal" rows={7}
          autoComplete="off" spellCheck={false} defaultValue={review.draft}/>
        <span className="text-xs font-normal text-fg-muted">From the chart snapshot. Check details against the original chart and payer requirements. Edits stay here until you leave.</span>
      </label>}
    </details>
  );
}
