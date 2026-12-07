"use client";

import { useEffect, useState, type MouseEvent } from "react";

import { ACK_PRESS, cx } from "@/components/ui/control-base";
import { spinnerClasses } from "@/components/ui/spinner";
import { useInviteOutcomePending } from "@/components/waitlist/invite-pending-context";

const NAV_PENDING_MAX_MS = 15_000;

function isSameDocumentFragment(href: string): boolean {
  try {
    const target = new URL(href, window.location.href);
    return target.origin === window.location.origin && target.pathname === window.location.pathname && target.search === window.location.search && target.href.includes("#");
  } catch {
    return false;
  }
}

export function WaitlistNavLink({
  href,
  className,
  children,
  ...rest
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLElement>) {
  const pending = useInviteOutcomePending();
  const [going, setGoing] = useState(false);
  useEffect(() => {
    const restored = (e: PageTransitionEvent) => { if (e.persisted) setGoing(false); };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);
  useEffect(() => {
    if (!going) return;
    const clear = () => setGoing(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") clear(); };
    const onVisible = () => { if (document.visibilityState === "visible") clear(); };
    const timer = window.setTimeout(clear, NAV_PENDING_MAX_MS);
    document.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearTimeout(timer); document.removeEventListener("keydown", onKey); document.removeEventListener("visibilitychange", onVisible); };
  }, [going]);
  const { onClick, ...anchorRest } = rest;
  const handleClick = (event: MouseEvent<HTMLElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (isSameDocumentFragment(href)) return;
    setGoing(true);
  };

  if (pending) {
    return (
      <span
        {...rest}
        aria-disabled="true"
        data-waitlist-nav="true"
        data-pending="true"
        title="Waiting for the invitation result"
        className={cx(className, "cursor-default opacity-50")}
      >
        {children}
        <span className="sr-only"> (unavailable while an invitation is sending)</span>
      </span>
    );
  }

  return (
    <a {...anchorRest} onClick={handleClick} href={href} data-waitlist-nav="true" data-pending="false" aria-busy={going || undefined} className={cx("relative", ACK_PRESS, className)}>
      {children}
      {going ? (
        <span data-link-pending="true" aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-[inherit] bg-white/60 dark:bg-neutral-950/60">
          <span className={spinnerClasses("sm")} />
        </span>
      ) : null}
      <span role="status" className="sr-only">{going ? "Opening…" : ""}</span>
    </a>
  );
}
