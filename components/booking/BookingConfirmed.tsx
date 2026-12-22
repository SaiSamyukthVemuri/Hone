"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Button, buttonClasses } from "@/components/ui/button";
import { DoneMark } from "@/components/booking/client-visit";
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
      <p className="flex items-center gap-3 text-[15px] font-medium text-success-fg"><DoneMark />Confirmed</p>
      <h2 className="text-2xl font-semibold">You&apos;re booked.</h2>
      <div data-testid="booking-confirmed-visit">
        {when ? <p className="text-lg font-medium tracking-tight tabular-nums">{when}</p> : null}
        <p className={when ? "text-sm text-fg-muted" : "text-lg font-medium"}>{serviceName}</p>
      </div>
      <p className="text-sm">{detail}</p>
      {portal?.kind === "email" && sent ? (
        <div className="flex flex-col gap-2 text-sm">
          <p role="status">
            We&apos;ve asked for a secure link to be sent to {portal.email}. Open it on this device to see your visit and forms in your client portal.
          </p>
          <p className="text-fg-muted">
            No email after a few minutes? Check your spam folder, then{" "}
            <button type="button" className="rounded-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2" disabled={pending} onClick={sendPortalLink}>Send the link again</button>
            {" "}or{" "}
            <Link href={`/portal/login?studio=${encodeURIComponent(portal.studioSlug)}`} className="rounded-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2">Sign in to the client portal</Link>.
          </p>
        </div>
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
