"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { absorbUnconfirmedResponse } from "@/lib/reliability/server-action-transport";
import { Button } from "@/components/ui/button";
import { releasePortalHoldAction } from "@/app/portal/rebook-actions";

function remaining(expiresAt: string, now: number) {
  const ms = Math.max(0, Date.parse(expiresAt) - now);
  return Math.ceil(ms / 60_000);
}

export function HoldSummary({
  slug,
  holdId,
  title,
  when,
  expiresAt,
  releasing,
  startReleasing,
  scopedFirstVisit = false,
}: {
  releasing: boolean;
  startReleasing: (release: () => Promise<boolean>) => void;
  scopedFirstVisit?: boolean;
  slug: string;
  holdId: string;
  title: string;
  when: string;
  expiresAt: string;
}) {
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const minutes = remaining(expiresAt, now);

  function release() {
    startReleasing(async () => {
      setLeaving(false);
      if (scopedFirstVisit) {
        router.push(`/book/${slug}`);
        return true;
      }
      const fd = new FormData();
      fd.set("holdId", holdId);
      try {
        const released = await releasePortalHoldAction(fd);
        if (!released.ok) {
          setError("We couldn’t verify this reservation. Check your appointments before choosing another time.");
          return false;
        }
      } catch (error) {
        absorbUnconfirmedResponse(error);
        setError("We couldn’t confirm the time was released. Check your connection before trying again.");
        return false;
      }
      router.push(`/book/${slug}/visit`);
      return true;
    });
  }

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-line bg-success-surface p-5 text-success-fg" data-testid="booking-hold">
      <strong className="text-sm">{error ? "Reservation unconfirmed" : "Time reserved · Forms pending"}</strong>
      <div className="flex flex-wrap items-center justify-between gap-3 text-fg">
        <div>
          <p className="font-semibold">{title}</p>
          <p className="text-xs text-fg-muted">{when}</p>
        </div>
        <Button size="sm" pending={releasing} onClick={release}>
          Change time
        </Button>
      </div>
      {error ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-danger-fg">{error}</p>
          {leaving ? (
            <>
              <p className="text-sm">If you leave, you’ll lose any unsaved answers and notes. Leaving won’t cancel a confirmed visit.</p>
              <Button type="button" size="sm" onClick={() => setLeaving(false)}>Stay on this page</Button>
              <Button type="button" size="sm" onClick={() => startReleasing(async () => {
                router.push(`/book/${slug}/visit`);
                return true;
              })}>Discard unsaved answers and leave</Button>
            </>
          ) : (
            <Button type="button" size="sm" onClick={() => setLeaving(true)}>Return to available times</Button>
          )}
        </div>
      ) : (
        <p className="text-sm">
          {minutes > 0
            ? `We're holding this time for ${minutes} more minute${minutes === 1 ? "" : "s"}. Your visit is booked only when you confirm.`
            : "Your reserved time has ended. Choose a time again."}
        </p>
      )}
    </section>
  );
}
