"use client";

import { useEffect, useState, type MouseEvent } from "react";

import { ACK_PRESS, cx } from "@/components/ui/control-base";
import { spinnerClasses } from "@/components/ui/spinner";
import { useInviteOutcomePending } from "@/components/waitlist/invite-pending-context";

const NAV_PENDING_MAX_MS = 15_000;

/**
 * True for a link that only moves within THIS document: same origin, path and query, with a fragment delimiter present (an EMPTY one, as in href="#", counts: it
 * scrolls to the top and completes at once). It completes in place and fires no pageshow, so it is not a navigation to acknowledge. Compared on the resolved URL, so
 * "#x", "/waitlist#x" and a full URL all count. An href that cannot be resolved is NOT same-document: the press is acknowledged and the timeout recovers it.
 */
function isSameDocumentFragment(href: string): boolean {
  try {
    const target = new URL(href, window.location.href);
    return target.origin === window.location.origin && target.pathname === window.location.pathname && target.search === window.location.search && target.href.includes("#");
  } catch {
    return false;
  }
}

/**
 * A queue-navigation control that cannot strand an in-flight invitation.
 *
 * WHY THIS EXISTS. The submission result has exactly ONE observer — the
 * boundary's `useActionState` — and by design nothing persists it. A full
 * navigation mid-flight therefore destroys the answer before the practitioner
 * reads it, and an invitation that already committed has already consumed the
 * round's allowance. So while a send is pending, every control that would
 * leave or recreate this page stops being a link.
 *
 * IT STOPS BEING A LINK, RATHER THAN LOOKING DISABLED. There is no `href` at
 * all while pending, so neither a click nor a keyboard activation can follow
 * it, and it leaves the tab order. An `aria-disabled` label over a live `href`
 * would still navigate for a keyboard user, and `pointer-events: none` would
 * still navigate for everyone not using a mouse — both are the same bug wearing
 * different clothes.
 *
 * The reason is announced, not merely implied: assistive tech gets the disabled
 * state and the explanation, not a control that silently does nothing.
 *
 * CALLER ATTRIBUTES ARE FORWARDED. Each control already carries its own
 * `data-testid`; an earlier version of this primitive hardcoded one and silently
 * clobbered them, which broke the queue's existing navigation assertions. This
 * adds `data-waitlist-nav` alongside rather than replacing anything.
 *
 * ACKNOWLEDGES THE PRESS (HON-109). The link stays a plain anchor (a full document navigation, as before: the queue page is rebuilt from the
 * server and nothing here may soft-navigate over an in-flight send). A plain anchor gives no sign of life until the NEW page paints, 0.5 s on the
 * measured baseline, so a plain left click also sets a local flag that paints the app's one spinner over the control and says so to a screen
 * reader. It starts nothing, delays nothing and changes no request; it is cleared if the page is restored from the back/forward cache.
 */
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
  // A navigation the person cancels (Stop, Escape) or that fails before the document is replaced fires no event of its own, so the mark would stay until reload.
  // Same recovery as PendingGetForm (HON-109): Escape, coming back to the tab, and this long. The link is a plain GET, so pressing it again is harmless.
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
