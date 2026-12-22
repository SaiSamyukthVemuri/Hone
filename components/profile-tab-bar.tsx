"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { PRESS_TRANSITION, cx } from "./ui/control-base";
import { useAppHeaderHeight } from "./use-app-header-height";
import type { ProfileTab } from "./profile-tab";
import { leaveOrAsk } from "@/lib/sessions/use-unsaved-guard";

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
  const rowRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const row = rowRef.current;
    const tab = row?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!row || !tab) return;
    const left = tab.offsetLeft - row.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left < row.scrollLeft) row.scrollLeft = left;
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
  }, [active]);
  function moveFocus(e: KeyboardEvent<HTMLDivElement>) {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const buttons = Array.from(rowRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : (at + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
    buttons[next]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [requested, setRequested] = useState<ProfileTab | null>(null);

  const pendingTab = pending ? requested : null;
  const pendingLabel =
    TABS.find((tab) => tab.value === pendingTab)?.label ?? null;

  function pick(next: ProfileTab) {
    if (next === (pending && requested ? requested : active)) return;
    const params = new URLSearchParams(searchParams.toString());
    if (next === "overview") {
      params.delete("tab");
    } else {
      params.set("tab", next);
    }
    const qs = params.toString();
    const url = qs ? `${pathname}?${qs}` : pathname;
    leaveOrAsk(() => {
      setRequested(next);
      startTransition(() => {
        router.push(url, { scroll: false });
      });
    });
  }

  return (
    <>
    <div ref={restRef} aria-hidden className="h-0" />
    <nav
      aria-label="Client profile sections"
      style={headerHeight > 0 ? { top: headerHeight } : undefined}
      className="sticky top-14 z-20 -mx-1 border-b border-line bg-surface px-1 dark:bg-neutral-950"
    >
      <div
        ref={rowRef}
        role="tablist"
        aria-label="Client profile sections"
        onKeyDown={moveFocus}
        data-testid="profile-tab-row"
        className="flex gap-x-5 overflow-x-auto whitespace-nowrap [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:gap-x-[25px]">
        {TABS.map((tab) => {
          const isActive = tab.value === active;
          const isPendingTarget = tab.value === pendingTab;
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => pick(tab.value)}
              aria-current={isActive ? "page" : undefined}
              aria-busy={isPendingTarget || undefined}
              className={`relative min-h-[44px] flex-none pb-2 pt-2 text-[13px] transition ${
                isActive
                  ? "font-semibold text-neutral-900 dark:text-neutral-100"
                  : "font-medium text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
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
