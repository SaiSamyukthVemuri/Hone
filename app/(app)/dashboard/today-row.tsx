"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { isFinished } from "@/lib/dashboard/today-list";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { NAV_ROW_FOCUS, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { TodayRowContext, useTodayList, useTodayRow, type TodayRowState } from "./today-context";
import styles from "./visit-actions.module.css";
import { ROW_ID } from "./today-position";
import { CurrentPill, NextPill } from "./today-status-pills";

export function TodayRow({ id, children }: { id: string; children: ReactNode }) {
  const list = useTodayList();
  const detailsId = useId();
  const row = list.row(id);
  const open = list.isOpen(id);
  const isCurrent = row?.isCurrent ?? false;
  const isNext = row?.isNext ?? false;
  const started = row?.started ?? false;
  const { setRowOpen } = list;
  const state = useMemo<TodayRowState>(
    () => ({ open, isCurrent, isNext, started, detailsId, setOpen: (next) => setRowOpen(id, next) }),
    [open, isCurrent, isNext, started, detailsId, setRowOpen, id],
  );
  return (
    <TodayRowContext value={state}>
      <li data-mine-now={isCurrent && row?.isMine ? "true" : undefined}>
        <div
          id={`${ROW_ID}${id}`}
          tabIndex={-1}
          data-testid={isCurrent ? "today-current-row" : undefined}
          data-current={isCurrent ? "true" : undefined}
          data-open={open}
          data-finished={row && isFinished(row) ? "true" : undefined}
          className={cx(
            "group/visit @container/visit relative scroll-mt-20 min-w-0 max-w-full px-4 py-2.5 page:scroll-mt-40",
            styles.visit,
            NAV_ROW_FOCUS,
            UI_TRANSITION,
            isCurrent
              ? "bg-surface-sunken dark:bg-neutral-800"
              : "hover:bg-neutral-50 dark:hover:bg-neutral-900",
          )}
        >
          {children}
        </div>
      </li>
    </TodayRowContext>
  );
}

export function RowDisclosure({ controlled = false, testId, children }: { controlled?: boolean; testId?: string; children: ReactNode }) {
  const { open, detailsId, setOpen } = useTodayRow();
  return (
    <details
      id={controlled && detailsId ? detailsId : undefined}
      data-testid={testId}
      open={open}
      onKeyDown={(event) => {
        if (!controlled || !open || event.key !== "Escape" || event.defaultPrevented) return;
        if (!(event.target instanceof HTMLAnchorElement) || !event.currentTarget.contains(event.target)) return;
        const trigger = document.getElementById(`${detailsId}-toggle`);
        if (!trigger) return;
        event.preventDefault();
        event.stopPropagation();
        trigger.focus({ preventScroll: true });
        setOpen(false);
      }}
      onToggle={(event) => {
        if (event.target === event.currentTarget && event.currentTarget.open !== open) setOpen(event.currentTarget.open);
      }}
    >
      <summary hidden />
      {children}
    </details>
  );
}

export function RowToggle({ client, time }: { client: string; time: string }) {
  const { open, detailsId, setOpen } = useTodayRow();
  return (
    <button
      type="button"
      id={`${detailsId}-toggle`}
      data-testid="today-row-toggle"
      aria-expanded={open}
      aria-controls={detailsId}
      aria-label={`Details for ${client} at ${time}`}
      onClick={() => setOpen(!open)}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }}
      className={buttonClasses({
        variant: "quiet",
        size: "sm",
        className: "size-11 px-0! pointer-fine:size-8 @min-[34rem]/visit:absolute! @min-[34rem]/visit:left-3 @min-[34rem]/visit:top-2.5 aria-expanded:text-fg",
      })}
    >
      <span className="sr-only">Details</span>
      <svg aria-hidden="true" viewBox="0 0 16 16" className={cx("size-4 fill-none stroke-current stroke-2", UI_TRANSITION, !open && "-rotate-90")}>
        <path d="m4 6 4 4 4-4" />
      </svg>
    </button>
  );
}

export function ChartLink({ href }: { href: string }) {
  return (
    <PendingLink href={href} data-testid="today-chart" prefetch={false} pendingLabel="Opening chart…" className={buttonClasses({ variant: "secondary", size: "sm", className: styles.chart })}>
      Chart
    </PendingLink>
  );
}

export function LiveTimePill() {
  const { isCurrent, isNext } = useTodayRow();
  return isCurrent ? <CurrentPill /> : isNext ? <NextPill /> : null;
}

export function OnceStarted({ children, otherwise = null }: { children: ReactNode; otherwise?: ReactNode }) {
  return useTodayRow().started ? children : otherwise;
}

export function CheckoutWaits({ from, className }: { from: string; className: string }) {
  const { open } = useTodayRow();
  const [asked, setAsked] = useState(false);
  const reasonId = useId();
  return (
    <div data-testid="today-row-checkout" className="flex min-w-0 flex-col items-center gap-1">
      <button
        type="button"
        aria-disabled="true"
        aria-describedby={reasonId}
        title={`Checkout opens at ${from}`}
        onClick={() => setAsked(!asked)}
        className={cx(className, "cursor-default! bg-surface! opacity-50 active:scale-100")}
      >
        Checkout
      </button>
      <p id={reasonId} data-testid="mark-complete-not-started" hidden={!open && !asked} className="text-xs text-fg-muted">
        From {from}
      </p>
    </div>
  );
}

export function NoteForTodayMark() {
  const { open, setOpen } = useTodayRow();
  if (open) return null;
  return (
    <button
      type="button"
      data-testid="today-row-note-mark"
      onClick={(event) => {
        event.currentTarget.closest(`[id^="${ROW_ID}"]`)?.querySelector<HTMLElement>("[data-testid=today-row-toggle]")?.focus({ preventScroll: true });
        setOpen(true);
      }}
      className="relative z-10 inline-flex min-h-6 items-center rounded-full border border-blue-200 bg-blue-50 px-2 text-[11px] font-medium text-blue-950 after:absolute after:-inset-3 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-100"
    >
      Note for this visit
    </button>
  );
}
