"use client";

import { useEffect, useRef, useState } from "react";
import { localJson } from "@/lib/treatment-review/local-ai";

type Metric = { id: string; label: string; value: string };

export function Highlights({ metrics }: { metrics: Metric[] }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [status, setStatus] = useState<"idle" | "busy" | "failed">("idle");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function highlight() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus("busy");
    setSelected([]);
    try {
      const ids = await localJson(
        "Select one or two noteworthy metrics about studio adoption. Return an array of existing metric ID strings only.",
        JSON.stringify(metrics), controller.signal,
      );
      if (!Array.isArray(ids) || !ids.length || ids.length > 2 ||
        !ids.every(id => metrics.some(metric => metric.id === id))) throw new Error("Unknown metric");
      if (!controller.signal.aborted) {
        setSelected(ids);
        setStatus("idle");
      }
    } catch {
      if (!controller.signal.aborted) setStatus("failed");
    } finally {
      active.current = null;
    }
  }

  return (
    <>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {metrics.map(({ id, label, value }) => (
          <div key={id} className="rounded-lg border p-4">
            <dt className="text-sm">{label}</dt>
            <dd className="mt-2 text-xl font-semibold tabular-nums">{value}
              {selected.includes(id) && <span className="block text-sm font-medium">AI highlight</span>}
            </dd>
          </div>
        ))}
      </dl>
      <button type="button" className="min-h-11 rounded-md border px-4" onClick={highlight} disabled={status === "busy"}>
        {status === "busy" ? "Selecting metrics…" : "Highlight metrics with on-device AI"}
      </button>
      <p role="status" className="text-sm">
        {status === "failed" ? "Highlights are unavailable. All metrics remain visible." :
          selected.length ? "Highlights appear under the selected metrics." : "First use may download a model."}
      </p>
    </>
  );
}
