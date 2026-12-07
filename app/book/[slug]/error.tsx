"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import * as Sentry from "@sentry/nextjs";
import { MarketingFooter } from "@/app/_components/MarketingFooter";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { EyebrowCaption } from "@/app/_components/MarketingAtoms";
import { FOCUS_RING } from "@/components/ui/control-base";
import {
  errorDigest,
  safeErrorReference,
  shouldReportRouteErrorFromClient,
} from "@/lib/reliability/route-error-reference";

export default function PublicBookingError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const [retrying, startRetry] = useTransition();
  const reference = safeErrorReference(errorDigest(error));

  useEffect(() => {
    if (!shouldReportRouteErrorFromClient(error)) return;
    try {
      Sentry.captureException(error);
    } catch {
      // Reporting must never be able to break the screen that is already
      // handling a failure. See app/(app)/error.tsx.
    }
  }, [error]);

  function retry() {
    startRetry(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="min-h-screen font-[var(--font-inter)]"
      data-testid="public-booking-error-boundary"
    >
      <section className="px-6 py-20 md:px-12 lg:px-16">
        <div className="mx-auto max-w-[760px] flex flex-col gap-10">
          <div>
            <EyebrowCaption>Book an appointment</EyebrowCaption>
            <h1
              className="font-[var(--font-fraunces)] mt-8 text-[36px] font-bold leading-[1.05] md:text-[48px]"
              style={{ letterSpacing: "-0.03em" }}
            >
              Booking is unavailable right now
            </h1>
            <p className="mt-6 max-w-[560px] text-[17px] leading-[1.6]">
              This booking page could not finish loading. This is a problem on
              our side, not something you did. Please try again in a moment.
            </p>
            <p
              className="mt-4 max-w-[560px] text-[15px] leading-[1.6]"
              style={{ color: PALETTE.muted }}
            >
              If you had just pressed Book, your appointment may already be
              booked. Check your email for a confirmation, or contact the
              studio, before you book again.
            </p>
          </div>

          <div>
            <button
              type="button"
              onClick={retry}
              disabled={retrying}
              aria-busy={retrying}
              className={`min-h-[44px] px-8 py-4 text-[14px] font-medium uppercase disabled:opacity-50 ${FOCUS_RING}`}
              style={{
                backgroundColor: PALETTE.ink,
                color: PALETTE.bg,
                letterSpacing: "0.1em",
              }}
            >
              {retrying ? "Trying again…" : "Try again"}
            </button>
          </div>

          {reference && (
            <p
              className="text-[12px] tabular-nums"
              style={{ color: PALETTE.muted }}
              data-testid="public-booking-error-reference"
            >
              Reference: {reference}
            </p>
          )}
        </div>
      </section>
      <MarketingFooter />
    </main>
  );
}
