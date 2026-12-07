"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { PRESS_TRANSITION, cx } from "./ui/control-base";
import { useAppHeaderHeight } from "./use-app-header-height";
import type { ProfileTab } from "./profile-tab";

/**
 * The in-flight mark, and why this is a COPY rather than an import (UI-01D).
 *
 * components/pending-link.tsx spells this same vocabulary for the <Link> forms
 * and says it should be spelled once. It cannot be shared from there: that file
 * is closed by tests/components/pending-link.test.ts, which pins its export
 * surface at exactly two forms and asserts it contains no `useState`,
 * `useEffect` or `useTransition`. Widening it to serve a control that is NOT a
 * link — and that owns navigation state — would weaken a guard with a real
 * stated purpose. The tab bar keeps its own copy instead, and the two stay in
 * step because both are pinned by their own tests.
 *
 * RESP-CLIENT-INTAKE-01 narrows that statement rather than contradicting it.
 * This file now DOES import `PendingLink` — but only for the Treatment Photos
 * control, which is a genuine `<Link>` and therefore exactly what the primitive
 * is for. The copy below still serves the seven tab `<button>`s, which are not
 * links, and nothing about the primitive was widened to reach them. The split
 * is now: links use the shipped leaf, buttons use the local copy.
 *
 * A ring drawn in `border`, not a box-shadow: forced-colors mode (Windows High
 * Contrast) forces `box-shadow: none` and would erase a shadow-drawn mark,
 * while a border is repainted in a system colour. Reduced motion keeps the mark
 * and drops only the rotation, so the state change survives as a shape rather
 * than as colour alone.
 */
const PENDING_MARK =
  "size-4 animate-spin rounded-full border-2 border-current border-t-transparent " +
  "motion-reduce:animate-none motion-reduce:border-t-current";

type Props = {
  active: ProfileTab;
  tabs: ReadonlyArray<{ value: ProfileTab; label: string }>;
};

export function ProfileTabBar({ active, tabs }: Props) {
  const TABS = tabs;
  const restRef = useRef<HTMLDivElement | null>(null);
  const firstRender = useRef(true);
  const headerHeight = useAppHeaderHeight();
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const top = restRef.current?.getBoundingClientRect().top ?? 0;
    if (top < headerHeight) window.scrollBy(0, top - headerHeight);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on a tab change only, never on a resize
  }, [active]);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [requested, setRequested] = useState<ProfileTab | null>(null);

  const pendingTab = pending ? requested : null;
  const pendingLabel =
    TABS.find((tab) => tab.value === pendingTab)?.label ?? null;

  function pick(next: ProfileTab) {
    if (next === active) return;
    const params = new URLSearchParams(searchParams.toString());
    if (next === "overview") {
      params.delete("tab");
    } else {
      params.set("tab", next);
    }
    const qs = params.toString();
    const url = qs ? `${pathname}?${qs}` : pathname;
    setRequested(next);
    startTransition(() => {
      router.push(url, { scroll: false });
    });
  }

  return (
    <>
    <div ref={restRef} aria-hidden className="h-0" />
    <nav
      aria-label="Client profile sections"
      style={headerHeight > 0 ? { top: headerHeight } : undefined}
      className="sticky top-14 z-20 -mx-1 bg-white px-1 pt-1 border-b border-neutral-200 pb-3 dark:border-neutral-800 dark:bg-neutral-950 md:pb-0"
    >
      <label className="flex flex-col gap-1 md:hidden">
        <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
          Section
        </span>
        <select
          value={active}
          aria-busy={pending || undefined}
          onChange={(e) => pick(e.target.value as ProfileTab)}
          className="min-h-[44px] w-full rounded-md border border-neutral-300 bg-transparent px-3 py-2 text-base font-medium outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
        >
          {TABS.map((tab) => (
            <option key={tab.value} value={tab.value}>
              {tab.label}
            </option>
          ))}
        </select>
      </label>
      <div className="hidden gap-x-5 overflow-x-auto whitespace-nowrap [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:flex md:gap-x-6">
        {TABS.map((tab) => {
          const isActive = tab.value === active;
          const isPendingTarget = tab.value === pendingTab;
          return (
            <button
              key={tab.value}
              type="button"
              onClick={() => pick(tab.value)}
              // NOT disabled while a navigation is in flight (UI-01D).
              //
              // It used to be `disabled={pending && !isActive}`, which painted
              // the tab the practitioner had just TAPPED — and the five they
              // had not — in the disabled vocabulary, while the tab they were
              // LEAVING stayed lit. The only thing that changed on screen was
              // that every destination went grey.
              //
              // Disabling a control mid-flight is a double-submit guard, and it
              // buys nothing here: a tab change writes no clinical, payment or
              // booking state, so a second tap is free. It also cost a real
              // keyboard defect — a browser blurs an element the moment it
              // becomes disabled, so pressing Enter on a tab dropped focus to
              // <body> and Tab restarted from the top of the page.
              aria-current={isActive ? "page" : undefined}
              aria-busy={isPendingTarget || undefined}
              className={`relative min-h-[44px] px-1 pb-3 pt-2 text-sm font-medium transition ${
                isActive
                  ? "text-neutral-900 dark:text-neutral-100"
                  : "text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
              }`}
            >
              <span
                className={cx(PRESS_TRANSITION, isPendingTarget && "opacity-0")}
              >
                {tab.label}
              </span>
              {isPendingTarget && (
                <span
                  aria-hidden="true"
                  className={cx(
                    "pointer-events-none absolute inset-0 m-auto",
                    PENDING_MARK,
                  )}
                />
              )}
              <span
                aria-hidden
                className={`absolute -bottom-px left-0 right-0 h-0.5 ${
                  isActive ? "bg-neutral-900 dark:bg-neutral-100" : "bg-transparent"
                }`}
              />
            </button>
          );
        })}
      </div>
      <span role="status" className="sr-only">
        {pendingLabel ? `Opening ${pendingLabel}…` : ""}
      </span>
    </nav>
    </>
  );
}
