"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { convertAreaToMultiplexAction } from "./convert-multiplex-actions";
import { MULTIPLEX_PENDING_ACTION, MULTIPLEX_PENDING_BODY, MULTIPLEX_PENDING_TITLE } from "@/lib/machines/multiplex-convert";

// HON-8: a switch that was interrupted after the new MultiPlex area was made. The action is the same one the switch uses: its key answers with the area
// already made, so pressing this makes no second area, and it finishes the retire (photos are never touched).
export function MultiplexPendingBanner({ clientId, sessionId, blockId, deviceId }: { clientId: string; sessionId: string; blockId: string; deviceId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function finish() {
    setPending(true);
    setError(null);
    try {
      const r = await convertAreaToMultiplexAction({ clientId, sessionId, blockId, multiplexDeviceId: deviceId });
      if (!r.ok) setError(r.error);
      else router.refresh();
    } catch {
      setError("Could not finish switching. Nothing was lost. Please try again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <div data-testid="multiplex-convert-pending" role="status" className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      <p className="font-medium">{MULTIPLEX_PENDING_TITLE}</p>
      <p>{MULTIPLEX_PENDING_BODY}</p>
      {error && <p data-testid="multiplex-convert-pending-error">{error}</p>}
      <button type="button" data-testid="multiplex-convert-pending-finish" disabled={pending} onClick={finish} className="min-h-[44px] self-start rounded-md border border-amber-700 px-4 text-sm font-medium">
        {pending ? "Finishing…" : MULTIPLEX_PENDING_ACTION}
      </button>
    </div>
  );
}
