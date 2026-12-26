"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { SuccessCheck } from "@/components/ui/success-check";
import { formatInZone } from "@/lib/booking/tz";
import { completeSessionChartAction, reopenSessionChartAction } from "./chart-completion-actions";

type Props = {
  sessionId: string;
  clientId: string;
  timezone: string;
  completedAt: string | null;
  editedAfterCompletion: boolean;
  tracked?: boolean;
  finishInWorkspace?: boolean;
};

function formatCompleted(iso: string, timezone: string): string {
  return formatInZone(new Date(iso), timezone, "en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export function ChartCompletionControl({ sessionId, clientId, timezone, completedAt, editedAfterCompletion, tracked = true, finishInWorkspace = false }: Props) {
  const router = useRouter();
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!tracked) return null;

  function run(action: (fd: FormData) => Promise<{ ok: true } | { ok: false; error: string }>, extra: Record<string, string> = {}) {
    const fd = new FormData();
    fd.set("session_id", sessionId);
    fd.set("client_id", clientId);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    setError(null);
    startTransition(async () => {
      const r = await action(fd);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setReopening(false);
      setReason("");
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4 text-sm" data-testid="chart-completion" data-chart-open={!completedAt && finishInWorkspace && !error ? "" : undefined}>
      {completedAt ? (
        <div className="flex flex-wrap items-center gap-2">
          <SuccessCheck still />
          <span className="font-medium text-fg">Chart complete</span>
          <span className="text-fg-muted">{formatCompleted(completedAt, timezone)}</span>
          {editedAfterCompletion && (
            <StatusPill tone="warning">Edited after completion</StatusPill>
          )}
          {!reopening && (
            <Button type="button" variant="secondary" size="sm" className="ml-auto" onClick={() => setReopening(true)} disabled={pending}>
              Reopen
            </Button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-fg">Chart open</span>
          <span className="text-fg-muted">Finish it when the record is complete. Payment is separate.</span>
          {!finishInWorkspace && (
            <Button type="button" variant="primary" size="sm" className="ml-auto" onClick={() => run(completeSessionChartAction)} disabled={pending}>
              Finish chart
            </Button>
          )}
        </div>
      )}
      {completedAt && reopening && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(reopenSessionChartAction, { reason });
          }}
        >
          <label className="text-fg" htmlFor={`reopen-reason-${sessionId}`}>
            Why are you reopening this chart?
          </label>
          <input
            id={`reopen-reason-${sessionId}`}
            className="min-h-[44px] rounded-md border border-line-strong bg-surface px-3"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" size="sm" disabled={pending}>
              Reopen chart
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => setReopening(false)} disabled={pending}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="text-danger-fg">
          {error}
        </p>
      )}
    </div>
  );
}
