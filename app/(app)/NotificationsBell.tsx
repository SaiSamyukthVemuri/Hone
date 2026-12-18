"use client";

import { PendingContainerLink } from "@/components/pending-link";
import { useNotificationsLive } from "./NotificationsProvider";

export function NotificationsBell({ unread: serverUnread }: { unread: number }) {
  const live = useNotificationsLive();
  const unread = live ? live.unread : serverUnread;
  const label =
    unread > 0 ? `Notifications, ${unread} unread` : "Notifications";
  return (
    <PendingContainerLink
      href="/notifications"
      aria-label={label}
      data-testid="nav-notifications"
      pendingLabel="Opening Notifications…"
      className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-900"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-5 w-5"
      >
        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      {unread > 0 && (
        <span
          aria-hidden="true"
          className="absolute -right-0.5 -top-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[11px] font-semibold leading-[18px] text-white"
        >
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </PendingContainerLink>
  );
}
