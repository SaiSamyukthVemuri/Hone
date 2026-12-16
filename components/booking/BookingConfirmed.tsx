"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Button, buttonClasses } from "@/components/ui/button";
import { requestPortalMagicLinkAction } from "@/app/portal/login/actions";

// Security: a booking session never opens the portal; a first visit gets the usual one-time email link.
export type ConfirmedPortalAccess = { kind: "session"; studioSlug: string } | { kind: "email"; email: string; studioSlug: string } | null;

export function BookingConfirmed({
  serviceName,
  when,
  detail,
  manageUrl,
  portal,
}: {
  serviceName: string;
  when: string | null;
  detail: string;
  manageUrl: string;
  portal: ConfirmedPortalAccess;
}) {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startPending] = useTransition();

  function sendPortalLink() {
    if (portal?.kind !== "email") return;
    setError(null);
    const fd = new FormData();
    fd.set("email", portal.email);
    fd.set("studio_slug", portal.studioSlug);
    startPending(async () => {
      const result = await requestPortalMagicLinkAction(fd).catch(() => ({ ok: false as const, error: "We couldn't send the link. Please try again." }));
      if (result.ok) setSent(true);
      else setError(result.error);
    });
  }

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-line bg-white p-6" aria-live="polite">
      <p className="text-[13px] font-semibold uppercase tracking-wide text-fg-muted">Confirmed</p>
      <h2 className="text-2xl font-semibold">You&apos;re booked.</h2>
      <div data-testid="booking-confirmed-visit">
        <p className="font-semibold">{serviceName}</p>
        {when ? <p className="text-sm text-fg-muted">{when}</p> : null}
      </div>
      <p className="text-sm">{detail}</p>
      {portal?.kind === "email" && sent ? (
        <p role="status" className="text-sm">
          We sent a secure link to {portal.email}. Open it on this device to see your visit and forms in your client portal.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {portal?.kind === "session" ? (
          <Link href={`/portal?studio=${encodeURIComponent(portal.studioSlug)}`} className={buttonClasses({ variant: "primary" })}>Go to client portal</Link>
        ) : portal?.kind === "email" && !sent ? (
          <Button type="button" variant="primary" pending={pending} onClick={sendPortalLink}>Go to client portal</Button>
        ) : null}
        <Link href={manageUrl} className={buttonClasses({ className: "inline-flex items-center" })}>Manage appointment</Link>
      </div>
      {error ? <p role="alert" className="text-sm text-danger-fg">{error}</p> : null}
    </section>
  );
}
