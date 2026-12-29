"use client";

import { useSubmissionId } from "@/components/use-submission-id";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startAssistedIntakeAction } from "./actions";

const UNEXPECTED_FAILURE =
  "Could not start an intake for this client. Please try again.";

export function StartAssistedIntakeButton({ clientId }: { clientId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const begin = useSubmissionId();
  const [isPending, startTransition] = useTransition();
  const inFlight = useRef(false);

  function start() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    const fd = new FormData();
    fd.set("client_id", clientId);
    const confirmed = begin(fd);
    startTransition(async () => {
      let navigating = false;
      try {
        const res = await startAssistedIntakeAction(fd);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        confirmed();
        navigating = true;
        router.push(`/clients/${clientId}/intake/assist?intake=${res.intakeId}`);
      } catch {
        setError(UNEXPECTED_FAILURE);
      } finally {
        if (!navigating) inFlight.current = false;
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div>
        <button
          type="button"
          onClick={start}
          disabled={isPending}
          data-testid="start-intake-with-client"
          className="inline-flex min-h-[44px] items-center rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-60 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white"
        >
          {isPending ? "Starting..." : "Start intake with client"}
        </button>
      </div>
      {error && (
        <p className="text-xs text-red-700" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
