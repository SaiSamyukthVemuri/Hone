"use client";

import { useEffect, useId, useRef, useState } from "react";
import { compactSummary } from "@/lib/dashboard/today-treatment-summary";
import { AppointmentPrepMemoryCard } from "@/components/appointment-prep-memory-card";
import type { DashboardTreatmentDisclosureSummary } from "@/lib/dashboard/dashboard-prep-summary";
import type { PrepMemoryResult } from "./prep-memory-read";

async function readPrepMemoryResponse(response: Response): Promise<PrepMemoryResult> {
  if (response.status === 404) return { status: "none" };
  if (!response.ok) return { status: "unavailable" };
  const body = (await response.json()) as { status?: unknown; memory?: unknown } | null;
  if (body?.status === "none") return { status: "none" };
  if (body?.status === "loaded" && body.memory && typeof body.memory === "object") {
    return { status: "loaded", memory: body.memory as Extract<PrepMemoryResult, { status: "loaded" }>["memory"] };
  }
  return { status: "unavailable" };
}

export function DashboardTreatmentMemory({
  appointmentId,
  clientId,
  clientName,
  summary,
  timeZone,
}: {
  appointmentId: string;
  clientId: string;
  clientName: string;
  summary: DashboardTreatmentDisclosureSummary;
  timeZone: string;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<PrepMemoryResult | null>(null);
  const inflight = useRef<AbortController | null>(null);
  const regionId = useId();

  async function load() {
    if ((result !== null && result.status !== "unavailable") || inflight.current) return;
    const controller = new AbortController();
    inflight.current = controller;
    try {
      const response = await fetch(`/dashboard/prep-memory?appointment_id=${encodeURIComponent(appointmentId)}`, {
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setResult(await readPrepMemoryResponse(response));
    } catch {
      if (!controller.signal.aborted) setResult({ status: "unavailable" });
    } finally {
      if (inflight.current === controller) inflight.current = null;
    }
  }

  useEffect(() => () => {
    inflight.current?.abort();
    inflight.current = null;
  }, []);

  if (summary.unavailable) {
    return (
      <p
        data-testid="dashboard-memory-unavailable"
        className="text-xs text-neutral-500"
      >
        Previous treatment could not be loaded.
      </p>
    );
  }
  if (!summary.hasTreatment) return null;

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) void load();
  }

  return (
    <div
      data-prior-visible={open && result?.status === "loaded" ? "true" : undefined}
      className="mt-1 flex flex-col gap-1"
    >
      <button
        type="button"
        onClick={toggle}
        aria-label={`Last visit details for ${clientName}`}
        aria-expanded={open}
        aria-controls={regionId}
        data-testid="dashboard-memory-toggle"
        className="inline-flex min-h-[44px] min-w-0 max-w-full items-center self-start py-2 text-left text-xs font-medium text-fg-muted [overflow-wrap:anywhere] hover:text-fg"
      >
        <span aria-hidden="true" className="mr-1.5">{open ? "▾" : "▸"}</span>
        {open
          ? "Hide last visit details"
          : "Last visit details"}
      </button>

      <div id={regionId} hidden={!open} className="mt-1">
        {open && (
          <div
            data-testid="dashboard-memory-full"
            className="rounded-md border border-neutral-200 p-3 dark:border-neutral-800"
          >
            {result === null ? (
              <p
                data-testid="dashboard-memory-loading"
                className="text-xs text-neutral-500"
              >
                Loading previous treatment…
              </p>
            ) : result.status === "loaded" ? (
              <>
                <p className="mb-2 text-xs text-fg-muted">
                  <span className="font-medium">Last treatment</span>{" · "}
                  {compactSummary({ ...result.memory, areaHeadline: null, totalMinutes: null }, timeZone)}
                </p>
                <AppointmentPrepMemoryCard
                  clientId={clientId}
                  memory={result.memory}
                  embedded
                  showFullChartLink={false}
                />
              </>
            ) : result.status === "none" ? (
              <p className="text-xs text-neutral-500">
                No previous treatment to show.
              </p>
            ) : (
              <p
                data-testid="dashboard-memory-unavailable"
                className="text-xs text-neutral-500"
              >
                Previous treatment could not be loaded.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
