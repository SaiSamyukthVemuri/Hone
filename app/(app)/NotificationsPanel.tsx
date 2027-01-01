"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingLink } from "@/components/pending-link";
import { QuickMute } from "@/components/sounds/quick-mute";
import { Button, buttonClasses } from "@/components/ui/button";
import { NAV_ROW_FOCUS, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import { SectionLabel } from "@/components/ui/section-label";
import { Skeleton } from "@/components/ui/skeleton";
import { classifyProbeStatus } from "@/lib/notifications/live-poller";
import { UNREAD_MAX, parseBellFeed, type BellFeed, type UnreadNotification } from "@/lib/notifications/recent";
import { markAllNotificationsAsReadAction } from "./notifications/actions";
import { MarkReadButton } from "./notifications/MarkReadButton";
import { OpenNotificationLink } from "./notifications/OpenNotificationLink";
import { useMarkRead } from "./notifications/use-mark-read";
import type { NotificationsLive } from "./NotificationsProvider";

type Feed = { state: "loading" } | { state: "failed"; refused?: boolean } | ({ state: "ready" } & BellFeed);

const ALERTS_SHOWN = 3;

const RETRY_MS = 10_000;

async function loadFeed(signal: AbortSignal): Promise<Feed> {
  try {
    const res = await fetch("/api/notifications/recent", { cache: "no-store", credentials: "same-origin", redirect: "manual", signal });
    const answer = classifyProbeStatus(res.status, res.type);
    if (answer !== "ok") return { state: "failed", refused: answer !== "transient" };
    const feed = parseBellFeed(await res.json());
    return feed ? { state: "ready", ...feed } : { state: "failed" };
  } catch {
    return { state: "failed" };
  }
}

export function NotificationsPanel({ live, onOpenHere }: { live: NotificationsLive | null; onOpenHere: () => void }) {
  const [feed, setFeed] = useState<Feed>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [markFailed, setMarkFailed] = useState(false);
  const [marking, startMarking] = useTransition();
  const panel = useRef<HTMLDivElement>(null);
  const persisted = live?.persistedUnread ?? 0;
  const newest = live?.newest;
  const overdue = (live?.unread ?? 0) - persisted;
  const markRead = useMarkRead();
  const unread = feed.state === "ready" ? feed.items.filter((n) => !live?.isRead(n.id)) : [];
  const latest = useRef(live);
  latest.current = live;

  useEffect(() => panel.current?.focus({ preventScroll: true }), []);

  useEffect(() => {
    const request = new AbortController();
    let again: ReturnType<typeof setTimeout> | undefined;
    void loadFeed(request.signal).then((next) => {
      if (request.signal.aborted) return;
      const isRead = (id: string) => latest.current?.isRead(id) ?? false;
      setFeed((shown) => (next.state === "failed" && shown.state === "ready" && shown.items.some((n) => !isRead(n.id)) ? shown : next));
      if (next.state === "failed" && !next.refused) again = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      if (next.state !== "ready" || next.items.length >= UNREAD_MAX) return;
      if (next.items.filter((n) => !isRead(n.id)).length !== (latest.current?.persistedUnread ?? 0)) latest.current?.sync();
    });
    return () => {
      clearTimeout(again);
      request.abort();
    };
  }, [persisted, newest, attempt]);

  const retry = useCallback(() => {
    setFeed({ state: "loading" });
    setAttempt((n) => n + 1);
    panel.current?.focus({ preventScroll: true });
  }, []);

  const settled = (ok: boolean) => {
    setMarkFailed(!ok);
    setAttempt((n) => n + 1);
  };

  const markOne = async (id: string) => {
    setMarkFailed(false);
    panel.current?.focus({ preventScroll: true });
    settled(await markRead(id));
  };

  const markAll = () =>
    startMarking(async () => {
      setMarkFailed(false);
      panel.current?.focus({ preventScroll: true });
      const save = () => markAllNotificationsAsReadAction(unread[0].created_at);
      const saving = live ? live.saveRead({ ids: unread.map((n) => n.id), all: true, save }) : save();
      const ok = await saving.then((result) => result.ok, () => false);
      startMarking(() => settled(ok));
    });

  const alerts = feed.state === "ready" ? feed.alerts : null;
  const alertsShown = alerts?.slice(0, ALERTS_SHOWN) ?? [];
  const alertsLeft = (alerts?.length ?? overdue) - alertsShown.length;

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
        {unread.length > 0 ? <Button type="button" variant="quiet" size="sm" pending={marking} onClick={markAll}>Mark all as read</Button> : null}
        <QuickMute />
        {markFailed ? <p role="alert" className="order-last basis-full pb-1 text-xs text-danger-fg">Not marked as read. Try again.</p> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" aria-busy={feed.state === "loading"}>
        {alertsShown.length > 0 || alertsLeft > 0 ? (
          <section aria-label="Safety alerts" className="border-b border-line bg-warning-surface pt-2 text-warning-fg">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-4">
              <SectionLabel as="h3" tone="inherit">Safety alerts</SectionLabel>
              <span className="text-xs">Shown until resolved</span>
            </div>
            <ul>
              {alertsShown.map((a) => <li key={a.id}><PendingLink href={a.href} pendingLabel="Opening the record…" className={ALERT_ROW}>{a.text}</PendingLink></li>)}
              {alertsLeft > 0 ? (
                <li>
                  <PendingLink href="/notifications" pendingLabel="Opening Notifications…" className={ALERT_ROW}>
                    {`${alertsLeft} ${alertsShown.length > 0 ? "more " : ""}disinfectant ${alertsLeft === 1 ? "date needs" : "dates need"} attention`}
                  </PendingLink>
                </li>
              ) : null}
            </ul>
          </section>
        ) : null}
        {feed.state === "loading" ? (
          <div role="status" className="flex flex-col gap-5 px-4 py-4">
            <span className="sr-only">Loading notifications</span>
            {[0, 1, 2, 3].map((n) => <div key={n} className="flex flex-col gap-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-1/3" /></div>)}
          </div>
        ) : feed.state === "failed" ? (
          <div role="alert" className="flex flex-col items-start gap-2 px-4 py-4">
            <p>Notifications did not load.</p>
            <button type="button" onClick={retry} className={buttonClasses({ variant: "secondary", size: "sm" })}>Try again</button>
          </div>
        ) : unread.length === 0 ? (
          <p role="status" className="px-4 py-6 text-fg-muted">You&apos;re all caught up.</p>
        ) : (
          <ul className="divide-y divide-line">
            {unread.map((n) => <Row key={n.id} notification={n} onOpenHere={onOpenHere} onMarkRead={() => void markOne(n.id)} />)}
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

const ALERT_ROW = cx("flex min-h-11 items-center px-4 py-2 font-medium underline-offset-4 hover:underline", NAV_ROW_FOCUS);

function Row({ notification: n, onOpenHere, onMarkRead }: { notification: UnreadNotification; onOpenHere: () => void; onMarkRead: () => void }) {
  return (
    <li className="flex">
      <OpenNotificationLink id={n.id} unread onOpenHere={onOpenHere} className="min-h-11 py-2.5 pl-4 pr-2">
        <span className="flex items-baseline gap-2 font-semibold">
          <span className="sr-only">Unread. </span>
          <DataDot tone="result" className="shrink-0" />
          <span className="min-w-0 break-words">{n.title}</span>
        </span>
        {n.body ? <span className="line-clamp-2 break-words text-fg-muted">{n.body}</span> : null}
        <FormattedDateTime iso={n.created_at} className="text-xs text-fg-muted" />
      </OpenNotificationLink>
      <MarkReadButton title={n.title} onPress={onMarkRead} />
    </li>
  );
}
