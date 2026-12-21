"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CONTROL_COMPACT_FINE_POINTER, CONTROL_MIN_TOUCH, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import type { RecordActionResult } from "./actions";

export function SterileUsedUpControl({
  itemId,
  usedUpOn,
  action,
}: {
  itemId: string;
  usedUpOn: string | null;
  action: (itemId: string, usedUp: boolean) => Promise<RecordActionResult>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const usedUp = usedUpOn != null;

  function toggle() {
    setError(null);
    startTransition(async () => {
      const res = await action(itemId, !usedUp);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="sterile-used-up">
      {usedUp && <p>Used up: {usedUpOn}</p>}
      <button
        type="button"
        data-testid="sterile-used-up-toggle"
        onClick={toggle}
        disabled={pending}
        className={cx(CONTROL_MIN_TOUCH, CONTROL_COMPACT_FINE_POINTER, TEXT_LINK_FEEDBACK, "inline-flex items-center text-sm font-medium underline decoration-1 underline-offset-4 disabled:opacity-60")}
      >
        {usedUp ? "Undo used up" : "Mark used up"}
      </button>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}
