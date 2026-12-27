"use client";

import Link from "next/link";
import type { MouseEvent, ReactNode, Ref } from "react";
import { useNotificationsLive } from "@/app/(app)/NotificationsProvider";
import { INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { notificationHref } from "@/lib/notifications/destination";
import { useMarkRead } from "./use-mark-read";

const opensElsewhere = (event: MouseEvent) => event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

export function OpenNotificationLink({
  id,
  unread,
  className,
  onOpenHere,
  ref,
  children,
}: {
  id: string;
  unread: boolean;
  className?: string;
  onOpenHere?: () => void;
  ref?: Ref<HTMLAnchorElement>;
  children: ReactNode;
}) {
  const markRead = useMarkRead();
  const live = useNotificationsLive();
  const open = () => {
    if (unread && !live?.isRead(id)) void markRead(id);
  };
  return (
    <Link
      ref={ref}
      href={notificationHref(id)}
      prefetch={false}
      className={cx("flex min-w-0 flex-1 items-center gap-3", INTERACTIVE_ROW, className)}
      onClick={(event) => {
        open();
        if (!opensElsewhere(event)) onOpenHere?.();
      }}
      onAuxClick={(event) => {
        if (event.button === 1) open();
      }}
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</span>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-4 shrink-0 text-fg-muted">
        <path d="m9 6 6 6-6 6" />
      </svg>
    </Link>
  );
}
