"use client";

import { useRef, useState } from "react";
import { useNotificationsLive } from "@/app/(app)/NotificationsProvider";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import type { PractitionerNotification } from "@/lib/types/database";
import { MarkReadButton } from "./MarkReadButton";
import { OpenNotificationLink } from "./OpenNotificationLink";
import { useMarkRead } from "./use-mark-read";

type HistoryItem = Pick<PractitionerNotification, "id" | "title" | "body" | "created_at" | "read_at">;

export function HistoryRow({ notification: n }: { notification: HistoryItem }) {
  const live = useNotificationsLive();
  const markRead = useMarkRead();
  const link = useRef<HTMLAnchorElement>(null);
  const [failed, setFailed] = useState(false);
  const unread = n.read_at === null && !live?.isRead(n.id);

  async function markOnly() {
    setFailed(false);
    link.current?.focus({ preventScroll: true });
    setFailed(!(await markRead(n.id)));
  }

  return (
    <li>
      <div className="flex">
        <OpenNotificationLink ref={link} id={n.id} unread={unread} className="px-4 py-3">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className={cx("min-w-0 break-words text-sm text-fg", unread && "font-semibold")}>
              {unread ? <><span className="sr-only">Unread. </span><DataDot tone="result" className="mr-2 align-middle" /></> : null}
              {n.title}
            </span>
            <FormattedDateTime iso={n.created_at} className="text-xs text-fg-muted" />
          </span>
          {n.body ? <span className="break-words text-sm text-fg-muted">{n.body}</span> : null}
        </OpenNotificationLink>
        {unread ? <MarkReadButton title={n.title} onPress={() => void markOnly()} /> : null}
      </div>
      {failed && unread ? <p role="alert" className="px-4 pb-2 text-xs text-danger-fg">Not marked as read. Try again.</p> : null}
    </li>
  );
}
