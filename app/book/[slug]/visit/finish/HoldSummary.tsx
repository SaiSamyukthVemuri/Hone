"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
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
  scopedFirstVisit = false,
}: {
  scopedFirstVisit?: boolean;
  slug: string;
  holdId: string;
  title: string;
  when: string;
  expiresAt: string;
}) {
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  const [releasing, startReleasing] = useTransition();
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const minutes = remaining(expiresAt, now);

  function release() {
    if (scopedFirstVisit) {
      router.push(`/book/${slug}`);
      return;
    }
    const fd = new FormData();
    fd.set("holdId", holdId);
    startReleasing(async () => {
      await releasePortalHoldAction(fd);
      router.push(`/book/${slug}/visit`);
    });
  }

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-line bg-success-surface p-5 text-success-fg" data-testid="booking-hold">
      <strong className="text-sm">Time reserved · Forms pending</strong>
      <div className="flex flex-wrap items-center justify-between gap-3 text-fg">
        <div>
          <p className="font-semibold">{title}</p>
          <p className="text-xs text-fg-muted">{when}</p>
        </div>
        <Button size="sm" pending={releasing} onClick={release}>
          Change time
        </Button>
      </div>
      <p className="text-sm">
        {minutes > 0
          ? `We're holding this time for ${minutes} more minute${minutes === 1 ? "" : "s"}. Your visit is booked only when you confirm.`
          : "Your reserved time has ended. Choose a time again."}
      </p>
    </section>
  );
}
