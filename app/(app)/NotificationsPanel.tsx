"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingLink } from "@/components/pending-link";
import { QuickMute } from "@/components/sounds/quick-mute";
import { Button, buttonClasses } from "@/components/ui/button";
import { INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import { Skeleton } from "@/components/ui/skeleton";
import { parseRecent, type RecentNotification } from "@/lib/notifications/recent";
import { markAllNotificationsAsReadAction } from "./notifications/actions";
import { OpenNotificationLink } from "./notifications/OpenNotificationLink";
import type { NotificationsLive } from "./NotificationsProvider";

type Recent = { state: "loading" } | { state: "failed" } | { state: "ready"; items: RecentNotification[] };

async function loadRecent(signal: AbortSignal): Promise<Recent> {
  try {
    const res = await fetch("/api/notifications/recent", { cache: "no-store", credentials: "same-origin", redirect: "manual", signal });
    const items = res.ok ? parseRecent(await res.json()) : null;
    return items ? { state: "ready", items } : { state: "failed" };
  } catch {
    return { state: "failed" };
  }
}

export function NotificationsPanel({ live }: { live: NotificationsLive | null }) {
  const [recent, setRecent] = useState<Recent>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [markFailed, setMarkFailed] = useState(false);
  const [marking, startMarking] = useTransition();
  const panel = useRef<HTMLDivElement>(null);
  const persisted = live?.persistedUnread ?? 0;
  const overdue = (live?.unread ?? 0) - persisted;

  useEffect(() => panel.current?.focus({ preventScroll: true }), []);

  useEffect(() => {
    const request = new AbortController();
    void loadRecent(request.signal).then((next) => {
      if (request.signal.aborted) return;
      setRecent((shown) => (next.state === "failed" && shown.state === "ready" ? shown : next));
    });
    return () => request.abort();
  }, [persisted, attempt]);

  const retry = useCallback(() => {
    setRecent({ state: "loading" });
    setAttempt((n) => n + 1);
    panel.current?.focus({ preventScroll: true });
  }, []);

  const markAll = () =>
    startMarking(async () => {
      setMarkFailed(false);
      const result = await markAllNotificationsAsReadAction().catch(() => ({ ok: false as const }));
      startMarking(() => {
        if (!result.ok) return setMarkFailed(true);
        setAttempt((n) => n + 1);
        panel.current?.focus({ preventScroll: true });
      });
    });

  const canMark = persisted > 0 || (recent.state === "ready" && recent.items.some((n) => n.unread));

  return (
    <div
      ref={panel}
      id="notifications-panel"
      role="dialog"
      aria-label="Notifications"
      tabIndex={-1}
      data-testid="notifications-panel"
      data-motion="menu"
      data-motion-from="top-right"
      className="absolute inset-x-3 top-full z-40 mt-1 flex max-h-[min(32rem,calc(100dvh-6rem))] flex-col overflow-hidden rounded-lg border border-line-strong bg-surface text-sm text-fg shadow-lg outline-hidden sm:left-auto sm:right-0 sm:w-96"
    >
      <div className="flex flex-wrap items-center gap-x-1 border-b border-line py-1 pl-4 pr-1">
        <h2 className="mr-auto font-semibold">Notifications</h2>
        {canMark ? <Button type="button" variant="quiet" size="sm" pending={marking} onClick={markAll}>Mark all as read</Button> : null}
        <QuickMute />
        {markFailed ? <p role="alert" className="order-last basis-full pb-1 text-xs text-danger-fg">Not marked as read. Try again.</p> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" aria-busy={recent.state === "loading"}>
        {overdue > 0 ? (
          <PendingLink href="/notifications" pendingLabel="Opening Notifications…" className={cx("flex min-h-11 items-center border-b border-line px-4 py-2 font-medium", INTERACTIVE_ROW)}>
            {overdue === 1 ? "1 disinfectant date is overdue" : `${overdue} disinfectant dates are overdue`}
          </PendingLink>
        ) : null}
        {recent.state === "loading" ? (
          <div role="status" className="flex flex-col gap-5 px-4 py-4">
            <span className="sr-only">Loading notifications</span>
            {[0, 1, 2, 3].map((n) => <div key={n} className="flex flex-col gap-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/3" /></div>)}
          </div>
        ) : recent.state === "failed" ? (
          <div role="alert" className="flex flex-col items-start gap-2 px-4 py-4">
            <p>Notifications did not load.</p>
            <button type="button" onClick={retry} className={buttonClasses({ variant: "secondary", size: "sm" })}>Try again</button>
          </div>
        ) : recent.items.length === 0 ? (
          <p className="px-4 py-6 text-fg-muted">No notifications yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {recent.items.map((n) => <Row key={n.id} notification={n} />)}
          </ul>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line p-1">
        <PendingLink href="/notifications" pendingLabel="Opening Notifications…" className={buttonClasses({ variant: "quiet", size: "sm" })}>View all notifications</PendingLink>
        <PendingLink href="/settings/sounds" pendingLabel="Opening Sounds…" className={buttonClasses({ variant: "quiet", size: "sm" })}>Sound settings</PendingLink>
      </div>
    </div>
  );
}

function Row({ notification: n }: { notification: RecentNotification }) {
  const inner = (
    <>
      <span className={cx("flex items-baseline gap-2", n.unread && "font-semibold")}>
        {n.unread ? <><span className="sr-only">Unread. </span><DataDot tone="result" className="shrink-0" /></> : null}
        <span className="min-w-0 break-words">{n.title}</span>
      </span>
      {n.body ? <span className="line-clamp-2 break-words text-fg-muted">{n.body}</span> : null}
      <FormattedDateTime iso={n.created_at} className="text-xs text-fg-muted" />
    </>
  );
  const row = "flex min-h-11 flex-col gap-0.5 px-4 py-2.5";
  return (
    <li>
      {n.href ? <OpenNotificationLink id={n.id} href={n.href} unread={n.unread} className={cx(row, INTERACTIVE_ROW)}>{inner}</OpenNotificationLink> : <div className={row}>{inner}</div>}
    </li>
  );
}
