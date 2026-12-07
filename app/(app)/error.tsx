"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import {
  errorDigest,
  safeErrorReference,
  shouldReportRouteErrorFromClient,
} from "@/lib/reliability/route-error-reference";

export default function AuthenticatedAreaError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const reference = safeErrorReference(errorDigest(error));

  useEffect(() => {
    if (!shouldReportRouteErrorFromClient(error)) return;
    try {
      Sentry.captureException(error);
    } catch {
      // Reporting must never be able to break the screen that is already
      // handling a failure. A hostile or exotic thrown value can make
      // serialization throw; losing that one report is strictly better than
      // losing the recovery UI.
    }
  }, [error]);

  function retry() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <div className="mx-auto max-w-xl py-6" data-testid="route-error-boundary">
      <h1 className="text-2xl font-semibold tracking-tight">
        Something went wrong
      </h1>
      <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">
        Hone could not finish loading this page.
      </p>
      <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
        Nothing was intentionally changed by this screen. If you were part-way
        through saving something, open the page again and check that it saved
        before you rely on it.
      </p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={retry}
          className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          Try again
        </button>
        <Link
          href="/dashboard"
          className="rounded-md border border-neutral-300 px-3 py-2 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          Go to Dashboard
        </Link>
      </div>

      {reference && (
        <div
          role="alert"
          tabIndex={-1}
          className="mt-5 rounded-md border-2 border-red-400 bg-red-50 p-3 text-sm text-red-900 outline-none dark:border-red-700 dark:bg-red-950/40 dark:text-red-200"
        >
          <p className="font-semibold">If you contact support</p>
          <p className="mt-0.5">
            Give them this reference so they can find the matching server log.
          </p>
          <p
            className="mt-1 text-xs tabular-nums text-red-800/80 dark:text-red-300/80"
            data-testid="route-error-reference"
          >
            Reference: {reference}
          </p>
        </div>
      )}
    </div>
  );
}
